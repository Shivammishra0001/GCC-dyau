import { Router } from 'express'
import { z } from 'zod'
import type { AppContext } from '../../context.js'
import { validate, wrap } from '../../lib/http.js'
import { requirePermission } from '../../services/rbac.js'
import { criteriaSchema, generateCriteria } from '../../services/sourcing/criteria.js'
import { cancelRun, completeRun, createRun, deleteSchedule, getMatch, getRun, listMatches, listRuns, listSchedules, MATCH_STATUSES, overview, reviewMatch, saveSchedule, setSourceEnabled, sourceStatuses, syncAppliedMatches } from '../../services/sourcing/engine.js'
import { SOURCES } from '../../services/sourcing/connectors.js'

const uuid = z.object({ id: z.string().uuid() })
const page = z.object({ page: z.coerce.number().int().min(1).default(1), limit: z.coerce.number().int().min(1).max(100).default(25) })
const sourceIds = z.array(z.enum(SOURCES.map((s) => s.id) as [string, ...string[]])).min(1).max(10)
const runStatuses = ['queued', 'searching', 'normalizing', 'matching', 'ready_for_review', 'completed', 'partially_completed', 'failed', 'cancelled'] as const

/** /api/admin/scraping/* — candidate sourcing. Reads need sourcing.view; starting runs and reviewing need sourcing.manage; sources/schedules need sourcing.configure. */
export function sourcingRoutes(ctx: AppContext) {
  const r = Router()
  const me = (req: { session: { adminId?: string } }) => req.session.adminId!

  r.get('/scraping/overview', requirePermission('sourcing.view'), wrap(async (_req, res) => res.json({ ...(await overview(ctx.db)), sources: (await sourceStatuses(ctx.db, ctx.config)).map((s) => ({ id: s.id, name: s.name, status: s.status, operational: s.operational })) })))

  r.get('/scraping/sources', requirePermission('sourcing.view'), validate(z.object({ fresh: z.enum(['true', 'false']).optional() }), 'query'), wrap(async (req, res) => res.json(await sourceStatuses(ctx.db, ctx.config, { fresh: (req.query as { fresh?: string }).fresh === 'true' }))))
  r.patch('/scraping/sources/:id', requirePermission('sourcing.configure'), validate(z.object({ id: z.string().regex(/^[a-z_]+$/) }), 'params'), validate(z.object({ enabled: z.boolean() })), wrap(async (req, res) => { await setSourceEnabled(ctx.db, req.params.id as string, (req.body as { enabled: boolean }).enabled); res.json(await sourceStatuses(ctx.db, ctx.config)) }))

  r.post('/scraping/criteria', requirePermission('sourcing.manage'), validate(z.object({ jobId: z.string().uuid() })), wrap(async (req, res) => {
    const job = await ctx.db.query('SELECT * FROM jobs WHERE id = $1', [(req.body as { jobId: string }).jobId])
    if (!job.rows[0]) return res.status(404).json({ error: 'Job not found' })
    res.json(await generateCriteria(ctx.config, job.rows[0]))
  }))

  r.post('/scraping/search', requirePermission('sourcing.manage'), validate(z.object({ jobId: z.string().uuid(), sources: sourceIds, criteria: criteriaSchema, maxResults: z.number().int().min(1).max(500).default(50) })), wrap(async (req, res) => {
    const b = req.body as { jobId: string; sources: string[]; criteria: z.infer<typeof criteriaSchema>; maxResults: number }
    res.status(202).json(await createRun(ctx.db, { jobId: b.jobId, sources: b.sources, criteria: b.criteria, maxResults: b.maxResults, requestedBy: me(req) }))
  }))

  r.get('/scraping/runs', requirePermission('sourcing.view'), validate(page.extend({ status: z.enum(runStatuses).optional(), jobId: z.string().uuid().optional() }), 'query'), wrap(async (req, res) => {
    const q = req.query as unknown as { page: number; limit: number; status?: string; jobId?: string }
    res.json(await listRuns(ctx.db, { status: q.status, jobId: q.jobId, limit: q.limit, offset: (q.page - 1) * q.limit }))
  }))
  r.get('/scraping/runs/:id', requirePermission('sourcing.view'), validate(uuid, 'params'), wrap(async (req, res) => res.json(await getRun(ctx.db, req.params.id as string))))
  r.get('/scraping/runs/:id/results', requirePermission('sourcing.view'), validate(uuid, 'params'), validate(page.extend({ status: z.enum(MATCH_STATUSES).optional(), source: z.string().max(40).optional(), minScore: z.coerce.number().min(0).max(100).optional(), q: z.string().max(100).optional(), duplicates: z.enum(['true', 'false']).optional() }), 'query'), wrap(async (req, res) => {
    const q = req.query as unknown as { page: number; limit: number; status?: string; source?: string; minScore?: number; q?: string; duplicates?: string }
    await syncAppliedMatches(ctx.db)
    res.json(await listMatches(ctx.db, { runId: req.params.id as string, status: q.status, source: q.source, minScore: q.minScore, q: q.q, includeDuplicates: q.duplicates === 'true', limit: q.limit, offset: (q.page - 1) * q.limit }))
  }))
  r.post('/scraping/runs/:id/cancel', requirePermission('sourcing.manage'), validate(uuid, 'params'), wrap(async (req, res) => res.json(await cancelRun(ctx.db, req.params.id as string, me(req)))))
  r.post('/scraping/runs/:id/complete', requirePermission('sourcing.manage'), validate(uuid, 'params'), wrap(async (req, res) => res.json(await completeRun(ctx.db, req.params.id as string, me(req)))))

  r.get('/scraping/matches/:id', requirePermission('sourcing.view'), validate(uuid, 'params'), wrap(async (req, res) => res.json(await getMatch(ctx.db, req.params.id as string))))
  r.post('/scraping/matches/:id/shortlist', requirePermission('sourcing.manage'), validate(uuid, 'params'), validate(z.object({ note: z.string().max(2000).optional().nullable() })), wrap(async (req, res) => res.json(await reviewMatch(ctx.db, req.params.id as string, me(req), { action: 'shortlisted', note: (req.body as { note?: string | null }).note ?? null }))))
  r.post('/scraping/matches/:id/review', requirePermission('sourcing.manage'), validate(uuid, 'params'), validate(z.object({ action: z.enum(['reviewed', 'shortlisted', 'contact_approved', 'contacted', 'interested', 'not_interested', 'archived', 'note', 'assign', 'identity_confirmed']), note: z.string().max(2000).optional().nullable(), recruiterId: z.string().uuid().optional().nullable() })), wrap(async (req, res) => {
    const b = req.body as { action: Parameters<typeof reviewMatch>[3]['action']; note?: string | null; recruiterId?: string | null }
    res.json(await reviewMatch(ctx.db, req.params.id as string, me(req), b))
  }))

  r.get('/scraping/shortlist', requirePermission('sourcing.view'), validate(page.extend({ jobId: z.string().uuid().optional(), status: z.enum(MATCH_STATUSES).optional(), q: z.string().max(100).optional() }), 'query'), wrap(async (req, res) => {
    const q = req.query as unknown as { page: number; limit: number; jobId?: string; status?: string; q?: string }
    await syncAppliedMatches(ctx.db)
    res.json(await listMatches(ctx.db, { jobId: q.jobId, status: q.status ?? ['shortlisted', 'contact_approved', 'contacted', 'interested', 'applied'], q: q.q, limit: q.limit, offset: (q.page - 1) * q.limit }))
  }))

  const scheduleBody = z.object({ jobId: z.string().uuid(), frequency: z.enum(['manual', 'daily', 'weekly', 'on_new']), sources: sourceIds, criteria: criteriaSchema, maxResults: z.number().int().min(1).max(500).default(50), enabled: z.boolean().default(true) })
  r.get('/scraping/schedules', requirePermission('sourcing.view'), wrap(async (_req, res) => res.json(await listSchedules(ctx.db))))
  r.post('/scraping/schedules', requirePermission('sourcing.configure'), validate(scheduleBody), wrap(async (req, res) => res.status(201).json(await saveSchedule(ctx.db, req.body as z.infer<typeof scheduleBody>, me(req)))))
  r.put('/scraping/schedules/:id', requirePermission('sourcing.configure'), validate(uuid, 'params'), validate(scheduleBody), wrap(async (req, res) => res.json(await saveSchedule(ctx.db, { id: req.params.id as string, ...(req.body as z.infer<typeof scheduleBody>) }, me(req)))))
  r.delete('/scraping/schedules/:id', requirePermission('sourcing.configure'), validate(uuid, 'params'), wrap(async (req, res) => { await deleteSchedule(ctx.db, req.params.id as string, me(req)); res.status(204).end() }))
  return r
}
