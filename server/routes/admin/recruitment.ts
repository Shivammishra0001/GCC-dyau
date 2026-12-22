import { Router } from 'express'
import { lightModelConfigured } from '../../services/classify.js'
import { embeddingsConfigured } from '../../services/embeddings.js'
import { queueResumeBackfill, semanticCandidateSearch, similarCandidatesForJob } from '../../services/semantic.js'
import { z } from 'zod'
import type { AppContext } from '../../context.js'
import { badRequest, notFound } from '../../lib/errors.js'
import { validate, wrap } from '../../lib/http.js'
import { logActivity } from '../../services/activity.js'
import { applicationStatuses } from '../../services/applications.js'
import { listDeliveries, listTemplates, saveTemplate } from '../../services/email.js'
import { getExtraction } from '../../services/extraction.js'
import { authUrl, disconnect, getConnection, googleConfigured, handleCallback, updateConnectionPrefs } from '../../services/google.js'
import { listJobs, queueStats, retryJob } from '../../services/queue.js'
import { assertCanViewApplication, can, requirePermission, roles } from '../../services/rbac.js'
import { pipelineBoard, recruitmentReport, recruitmentStats } from '../../services/reports.js'
import { aiConfigured, listEvaluations, resolveAiProvider } from '../../services/screening.js'
import { createMember, listMembers, memberInput, resetMemberPassword, updateMember } from '../../services/team.js'
import { availability, cancelInterview, decide, getAutomation, kanbanStages, moveStage, requestRescreen, rescheduleInterview, saveAutomation, scheduleInterview, sideStages } from '../../services/workflow.js'

const uuid = z.object({ id: z.string().uuid() })
const page = z.object({ page: z.coerce.number().int().min(1).default(1), limit: z.coerce.number().int().min(1).max(100).default(25) })

/** Recruitment automation endpoints: pipeline, decisions, screening, interviews, team, integrations, automation, communications, reports. */
export function recruitmentRoutes(ctx: AppContext) {
  const r = Router()
  const me = (req: { session: { adminId?: string } }) => req.session.adminId!
  const role = (req: { session: { role?: (typeof roles)[number] } }) => req.session.role

  // ---- overview / pipeline ----
  r.get('/overview', requirePermission('applications.view'), wrap(async (req, res) => {
    const [stats, automation] = await Promise.all([recruitmentStats(ctx.db), getAutomation(ctx.db)])
    res.json({ stats, automation: { autoScreening: automation.autoScreening }, ai: { configured: aiConfigured(ctx.config), model: resolveAiProvider(ctx.config).model, provider: resolveAiProvider(ctx.config).label }, google: { configured: googleConfigured(ctx.config) }, email: { provider: ctx.config.EMAIL_PROVIDER }, role: role(req) })
  }))
  const boardQuery = z.object({ jobId: z.string().uuid().optional(), recruiterId: z.string().uuid().optional(), q: z.string().max(100).optional(), minScore: z.coerce.number().min(0).max(100).optional(), maxScore: z.coerce.number().min(0).max(100).optional(), skill: z.string().max(60).optional(), minExperience: z.coerce.number().min(0).max(50).optional(), from: z.string().optional(), to: z.string().optional(), stage: z.enum(applicationStatuses).optional() })
  r.get('/pipeline', requirePermission('applications.view'), validate(boardQuery, 'query'), wrap(async (req, res) => {
    const f = req.query as unknown as z.infer<typeof boardQuery>
    const cards = await pipelineBoard(ctx.db, f)
    let items = cards
    if (role(req) === 'interviewer') {
      const mine = await ctx.db.query<{ application_id: string }>('SELECT DISTINCT application_id FROM interviews WHERE interviewer_id = $1', [me(req)])
      const set = new Set(mine.rows.map((x) => x.application_id))
      items = cards.filter((c: { id: string }) => set.has(c.id))
    }
    res.json({ stages: kanbanStages, sideStages, items })
  }))
  r.post('/pipeline/:id/move', requirePermission('applications.review'), validate(uuid, 'params'), validate(z.object({ status: z.enum(applicationStatuses), note: z.string().max(2000).optional() })), wrap(async (req, res) => {
    const b = req.body as { status: (typeof applicationStatuses)[number]; note?: string }
    res.json(await moveStage(ctx.db, req.params.id as string, b.status, me(req), b.note))
  }))
  r.post('/pipeline/:id/assign', requirePermission('applications.assign'), validate(uuid, 'params'), validate(z.object({ recruiterId: z.string().uuid().nullable().optional(), priority: z.enum(['low', 'normal', 'high']).optional(), followUpAt: z.string().datetime().nullable().optional() })), wrap(async (req, res) => {
    const b = req.body as { recruiterId?: string | null; priority?: string; followUpAt?: string | null }
    const upd = await ctx.db.query('UPDATE applications SET assigned_recruiter_id = CASE WHEN $2::boolean THEN $3::uuid ELSE assigned_recruiter_id END, priority = COALESCE($4, priority), follow_up_at = CASE WHEN $5::boolean THEN $6::timestamptz ELSE follow_up_at END WHERE id = $1 RETURNING id, assigned_recruiter_id, priority, follow_up_at', [req.params.id, b.recruiterId !== undefined, b.recruiterId ?? null, b.priority ?? null, b.followUpAt !== undefined, b.followUpAt ?? null])
    if (!upd.rows[0]) throw notFound('Application not found')
    await logActivity(ctx.db, { actorType: 'admin', actorId: me(req), action: 'application.assigned', entityType: 'application', entityId: req.params.id as string, details: b })
    res.json(upd.rows[0])
  }))

  // ---- screening & decisions ----
  r.get('/applications/:id/screening', requirePermission('applications.view'), validate(uuid, 'params'), wrap(async (req, res) => {
    await assertCanViewApplication(ctx.db, role(req), me(req), req.params.id as string)
    const evaluations = await listEvaluations(ctx.db, req.params.id as string)
    const resume = await ctx.db.query<{ id: string }>('SELECT id FROM resumes WHERE application_id = $1 ORDER BY uploaded_at DESC LIMIT 1', [req.params.id])
    const extraction = resume.rows[0] ? await getExtraction(ctx.db, resume.rows[0].id) : undefined
    const app = await ctx.db.query('SELECT ai_status, ai_score, ai_evaluation_id, screening_decision, screened_at FROM applications WHERE id = $1', [req.params.id])
    res.json({ ...app.rows[0], evaluations, extraction: extraction ? { status: extraction.status, extractor: extraction.extractor, structured: extraction.structured, textLength: extraction.raw_text?.length ?? 0 } : null, aiConfigured: aiConfigured(ctx.config), aiProvider: resolveAiProvider(ctx.config).label })
  }))
  r.post('/applications/:id/screening/rerun', requirePermission('screening.rerun'), validate(uuid, 'params'), wrap(async (req, res) => res.status(202).json(await requestRescreen(ctx.db, req.params.id as string, me(req)))))
  r.post('/applications/:id/decision', requirePermission('applications.decide'), validate(uuid, 'params'), validate(z.object({ decision: z.enum(['approved', 'hold', 'rejected']), reason: z.string().max(2000).optional() })), wrap(async (req, res) => {
    const b = req.body as { decision: 'approved' | 'hold' | 'rejected'; reason?: string }
    res.json(await decide(ctx.db, ctx.config, req.params.id as string, b.decision, me(req), role(req), b.reason))
  }))

  // ---- interviews (scheduling with calendar + email automation) ----
  r.get('/interviews/availability', requirePermission('interviews.schedule'), validate(z.object({ interviewerId: z.string().uuid(), from: z.string().optional(), days: z.coerce.number().int().min(1).max(30).default(7), durationMin: z.coerce.number().int().min(5).max(480).default(45) }), 'query'), wrap(async (req, res) => {
    const q = req.query as unknown as { interviewerId: string; from?: string; days: number; durationMin: number }
    res.json(await availability(ctx.db, ctx.config, q.interviewerId, q.from ? new Date(q.from) : new Date(), q.days, q.durationMin))
  }))
  r.post('/interviews/schedule', requirePermission('interviews.schedule'), validate(z.object({ applicationId: z.string().uuid(), interviewerId: z.string().uuid().nullable().optional(), scheduledAt: z.string().datetime(), durationMin: z.number().int().min(5).max(480).default(45), mode: z.enum(['video', 'phone', 'in_person']).default('video'), round: z.enum(['initial_screening', 'technical', 'managerial', 'hr', 'final']).default('initial_screening'), location: z.string().max(200).optional().nullable(), notes: z.string().max(4000).optional().nullable(), timezone: z.string().max(60).optional() })), wrap(async (req, res) => {
    const b = req.body as { applicationId: string; interviewerId?: string | null; scheduledAt: string; durationMin: number; mode: 'video' | 'phone' | 'in_person'; round: string; location?: string | null; notes?: string | null; timezone?: string }
    const id = await scheduleInterview(ctx.db, ctx.config, { ...b, interviewerId: b.interviewerId ?? null, scheduledAt: new Date(b.scheduledAt) }, me(req), role(req))
    const row = await ctx.db.query('SELECT * FROM interviews WHERE id = $1', [id])
    res.status(201).json(row.rows[0])
  }))
  r.post('/interviews/:id/reschedule', requirePermission('interviews.schedule'), validate(uuid, 'params'), validate(z.object({ scheduledAt: z.string().datetime() })), wrap(async (req, res) => {
    await rescheduleInterview(ctx.db, ctx.config, req.params.id as string, new Date((req.body as { scheduledAt: string }).scheduledAt), me(req))
    res.json((await ctx.db.query('SELECT * FROM interviews WHERE id = $1', [req.params.id])).rows[0])
  }))
  r.post('/interviews/:id/close', requirePermission('interviews.feedback'), validate(uuid, 'params'), validate(z.object({ status: z.enum(['cancelled', 'no_show', 'completed']) })), wrap(async (req, res) => {
    const status = (req.body as { status: 'cancelled' | 'no_show' | 'completed' }).status
    if (status === 'cancelled' && !can(role(req), 'interviews.schedule')) throw badRequest('Only recruiters and administrators can cancel interviews.')
    await cancelInterview(ctx.db, ctx.config, req.params.id as string, me(req), status)
    res.json((await ctx.db.query('SELECT * FROM interviews WHERE id = $1', [req.params.id])).rows[0])
  }))
  r.get('/interviewers', requirePermission('applications.view'), wrap(async (_req, res) => {
    const u = await ctx.db.query(`SELECT u.id, u.name, u.email, u.role, u.timezone, (c.status = 'connected') AS calendar_connected FROM admin_users u LEFT JOIN calendar_connections c ON c.admin_user_id = u.id WHERE u.is_active AND u.role IN ('super_admin','admin','recruiter','interviewer') ORDER BY u.name`)
    res.json(u.rows)
  }))

  // ---- team ----
  r.get('/team', requirePermission('team.manage'), wrap(async (_req, res) => res.json(await listMembers(ctx.db))))
  r.post('/team', requirePermission('team.manage'), validate(memberInput), wrap(async (req, res) => res.status(201).json(await createMember(ctx.db, req.body, me(req)))))
  r.patch('/team/:id', requirePermission('team.manage'), validate(uuid, 'params'), validate(z.object({ name: z.string().trim().min(2).max(120).optional(), role: z.enum(roles).optional(), is_active: z.boolean().optional(), timezone: z.string().max(60).optional() })), wrap(async (req, res) => {
    if (req.params.id === me(req) && (req.body as { is_active?: boolean }).is_active === false) throw badRequest('You cannot deactivate your own account.')
    res.json(await updateMember(ctx.db, req.params.id as string, req.body, me(req)))
  }))
  r.post('/team/:id/reset-password', requirePermission('team.manage'), validate(uuid, 'params'), wrap(async (req, res) => res.json(await resetMemberPassword(ctx.db, req.params.id as string, me(req)))))

  // ---- semantic matching (bge-m3): discovery and search; results are ranked suggestions, never decisions ----
  r.get('/jobs/:id/semantic-candidates', requirePermission('applications.view'), validate(uuid, 'params'), validate(z.object({ limit: z.coerce.number().int().min(1).max(50).default(20) }), 'query'), wrap(async (req, res) => {
    if (!embeddingsConfigured(ctx.config)) return res.status(409).json({ error: 'No embedding model configured (AI_EMBED_MODEL / OLLAMA_EMBED_MODEL, e.g. bge-m3).' })
    res.json(await similarCandidatesForJob(ctx.db, ctx.config, req.params.id as string, Number((req.query as unknown as { limit: number }).limit)))
  }))
  r.get('/candidates/semantic', requirePermission('applications.view'), validate(z.object({ q: z.string().trim().min(2).max(500), limit: z.coerce.number().int().min(1).max(50).default(20) }), 'query'), wrap(async (req, res) => {
    if (!embeddingsConfigured(ctx.config)) return res.status(409).json({ error: 'No embedding model configured (AI_EMBED_MODEL / OLLAMA_EMBED_MODEL, e.g. bge-m3).' })
    const q = req.query as unknown as { q: string; limit: number }
    res.json(await semanticCandidateSearch(ctx.db, ctx.config, q.q, q.limit))
  }))
  r.post('/candidates/semantic/index', requirePermission('automation.manage'), wrap(async (req, res) => {
    if (!embeddingsConfigured(ctx.config)) return res.status(409).json({ error: 'No embedding model configured.' })
    const out = await queueResumeBackfill(ctx.db)
    await logActivity(ctx.db, { actorType: 'admin', actorId: me(req), action: 'semantic.index_requested', details: out })
    res.status(202).json(out)
  }))

  // ---- integrations: Google Calendar / Meet (OAuth stays server-side) ----
  r.get('/integrations', requirePermission('applications.view'), wrap(async (req, res) => {
    const conn = await getConnection(ctx.db, me(req))
    res.json({
      google: { configured: googleConfigured(ctx.config), redirectUri: ctx.config.GOOGLE_REDIRECT_URI ?? `${ctx.config.PUBLIC_ORIGIN ?? ''}/api/admin/integrations/google/callback`, connection: conn ?? null },
      ai: (() => { const p = resolveAiProvider(ctx.config); return { configured: aiConfigured(ctx.config), provider: p.kind, label: p.label, model: p.model || null, baseUrl: p.baseUrl ?? null, mode: ctx.config.AI_SCREENING, setting: ctx.config.AI_PROVIDER, embedModel: ctx.config.AI_EMBED_MODEL ?? null, embeddings: embeddingsConfigured(ctx.config), lightModel: ctx.config.AI_LIGHT_MODEL ?? null, lightModelEnabled: lightModelConfigured(ctx.config) } })(),
      email: { provider: ctx.config.EMAIL_PROVIDER, from: ctx.config.EMAIL_FROM ?? null },
      storage: { provider: ctx.config.RESUME_STORAGE_PROVIDER },
      // dashboard-managed settings (registry, effective sources, last check per integration; secrets never included)
      settings: ctx.settings ? await ctx.settings.describe() : { mode: 'env', dedicatedKey: Boolean(ctx.config.TOKEN_ENCRYPTION_KEY), integrations: [] },
    })
  }))
  r.get('/integrations/google/connect', requirePermission('interviews.feedback'), wrap(async (req, res) => {
    if (!googleConfigured(ctx.config)) throw badRequest('Google OAuth is not configured. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET on the server.')
    res.json({ url: await authUrl(ctx.db, ctx.config, me(req)) })
  }))
  r.get('/integrations/google/callback', wrap(async (req, res) => {
    const q = req.query as { code?: string; state?: string; error?: string }
    if (q.error || !q.code || !q.state) return res.redirect('/admin/integrations?google=error')
    try {
      const out = await handleCallback(ctx.db, ctx.config, q.code, q.state)
      await logActivity(ctx.db, { actorType: 'admin', actorId: out.adminId, action: 'integrations.google_connected', details: { email: out.email } })
      res.redirect('/admin/integrations?google=connected')
    } catch (e) {
      console.error('[google] callback failed', (e as Error).message)
      res.redirect('/admin/integrations?google=error')
    }
  }))
  r.post('/integrations/google/disconnect', requirePermission('interviews.feedback'), wrap(async (req, res) => { await disconnect(ctx.db, me(req)); await logActivity(ctx.db, { actorType: 'admin', actorId: me(req), action: 'integrations.google_disconnected' }); res.status(204).end() }))
  r.put('/integrations/google/prefs', requirePermission('interviews.feedback'), validate(z.object({ timezone: z.string().max(60).optional(), working_hours: z.object({ days: z.array(z.number().int().min(0).max(6)), start: z.string().regex(/^\d\d:\d\d$/), end: z.string().regex(/^\d\d:\d\d$/) }).optional() })), wrap(async (req, res) => { await updateConnectionPrefs(ctx.db, me(req), req.body); res.json(await getConnection(ctx.db, me(req))) }))

  // ---- automation: settings + queue monitor ----
  r.get('/automation', requirePermission('applications.view'), wrap(async (_req, res) => res.json({ settings: await getAutomation(ctx.db), queue: await queueStats(ctx.db), workerEnabled: ctx.config.QUEUE_WORKER === 'true' })))
  r.put('/automation', requirePermission('automation.manage'), validate(z.object({ autoScreening: z.boolean(), autoMoveToReview: z.boolean(), notifyRecruiterOnReview: z.boolean(), emailCandidateOnReceipt: z.boolean(), emailCandidateOnDecision: z.boolean(), reminderHours: z.array(z.number().min(0.25).max(168)).max(5), weights: z.object({ mandatorySkills: z.number().min(0).max(1), experience: z.number().min(0).max(1), preferredSkills: z.number().min(0).max(1), projects: z.number().min(0).max(1), certifications: z.number().min(0).max(1) }) })), wrap(async (req, res) => {
    const w = (req.body as { weights: Record<string, number> }).weights
    const sum = Object.values(w).reduce((a, b) => a + b, 0)
    if (Math.abs(sum - 1) > 0.01) throw badRequest(`Scoring weights must add up to 100% (currently ${Math.round(sum * 100)}%).`)
    res.json(await saveAutomation(ctx.db, req.body, me(req)))
  }))
  r.get('/automation/jobs', requirePermission('applications.view'), validate(page.extend({ status: z.string().optional(), type: z.string().optional() }), 'query'), wrap(async (req, res) => {
    const q = req.query as unknown as { page: number; limit: number; status?: string; type?: string }
    res.json(await listJobs(ctx.db, { status: q.status, type: q.type, limit: q.limit, offset: (q.page - 1) * q.limit }))
  }))
  r.post('/automation/jobs/:id/retry', requirePermission('automation.manage'), validate(z.object({ id: z.coerce.number().int() }), 'params'), wrap(async (req, res) => { await retryJob(ctx.db, Number(req.params.id)); res.status(204).end() }))

  // ---- communications ----
  r.get('/communications/deliveries', requirePermission('communications.view'), validate(page.extend({ status: z.string().optional(), relatedId: z.string().uuid().optional() }), 'query'), wrap(async (req, res) => {
    const q = req.query as unknown as { page: number; limit: number; status?: string; relatedId?: string }
    res.json(await listDeliveries(ctx.db, { status: q.status, relatedId: q.relatedId, limit: q.limit, offset: (q.page - 1) * q.limit }))
  }))
  r.get('/communications/templates', requirePermission('communications.view'), wrap(async (_req, res) => res.json(await listTemplates(ctx.db))))
  r.put('/communications/templates/:key', requirePermission('communications.templates'), validate(z.object({ key: z.string().regex(/^[a-z_]+$/) }), 'params'), validate(z.object({ subject: z.string().trim().min(1).max(200), body_text: z.string().min(1).max(20000), enabled: z.boolean() })), wrap(async (req, res) => res.json(await saveTemplate(ctx.db, req.params.key as string, req.body, me(req)))))

  // ---- reports ----
  r.get('/reports', requirePermission('analytics.view'), validate(z.object({ days: z.coerce.number().int().min(1).max(365).default(30) }), 'query'), wrap(async (req, res) => res.json(await recruitmentReport(ctx.db, Number((req.query as unknown as { days: number }).days)))))

  return r
}
