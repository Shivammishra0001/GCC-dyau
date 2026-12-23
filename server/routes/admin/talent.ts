import { Router } from 'express'
import multer from 'multer'
import { z } from 'zod'
import type { AppContext } from '../../context.js'
import { validate, wrap } from '../../lib/http.js'
import { logActivity } from '../../services/activity.js'
import { requirePermission } from '../../services/rbac.js'
import { addNote, addTag, CANDIDATE_STATUSES, candidateFilters, candidateManualUpdate, createPool, filterOptions, getProfile, getResumeText, listCandidates, listPools, listSubmissions, overview, removeTag, setCandidateStatus, setPoolMembership, unverifyField, updateCandidateManual } from '../../services/talent/candidates.js'
import { dismissDuplicate, listDuplicates, listMerges, mergeCandidates, undoMerge } from '../../services/talent/duplicates.js'
import { cancelImport, createDriveImport, createLocalImport, getImport, importOptions, listImports } from '../../services/talent/imports.js'
import { requestCandidateDeletion } from '../../services/talent/lifecycle.js'
import { matchCandidatesForJob, matchJobsForCandidate } from '../../services/talent/matching.js'
import { semanticRank, translateQuery } from '../../services/talent/nlSearch.js'
import { reprocessCandidate } from '../../services/talent/processing.js'

const uuid = z.object({ id: z.string().uuid() })
const page = z.object({ page: z.coerce.number().int().min(1).default(1), limit: z.coerce.number().int().min(1).max(100).default(25) })

/** /api/admin/talent/* — Talent Data Bank. Reads need talent.view; edits talent.manage; configuration talent.configure; deletion talent.delete. */
export function talentRoutes(ctx: AppContext) {
  const r = Router()
  const me = (req: { session: { adminId?: string } }) => req.session.adminId!

  r.get('/talent/overview', requirePermission('talent.view'), wrap(async (_req, res) => res.json(await overview(ctx.db, ctx.config))))
  r.get('/talent/filters', requirePermission('talent.view'), wrap(async (_req, res) => res.json(await filterOptions(ctx.db))))
  r.get('/talent/submissions', requirePermission('talent.view'), validate(page.extend({ status: z.enum(['accepted', 'processing', 'processed', 'needs_review', 'failed', 'archived']).optional(), kind: z.enum(['application', 'resume', 'interest', 'update', 'import']).optional() }), 'query'), wrap(async (req, res) => {
    const q = req.query as unknown as { page: number; limit: number; status?: string; kind?: string }
    res.json(await listSubmissions(ctx.db, { status: q.status, kind: q.kind, limit: q.limit, offset: (q.page - 1) * q.limit }))
  }))
  // filters travel as JSON so arrays and numbers keep their types; the same schema is the target of natural-language search
  r.post('/talent/candidates/query', requirePermission('talent.view'), validate(candidateFilters), wrap(async (req, res) => res.json(await listCandidates(ctx.db, req.body as z.infer<typeof candidateFilters>))))
  r.get('/talent/candidates/:id', requirePermission('talent.view'), validate(uuid, 'params'), wrap(async (req, res) => res.json(await getProfile(ctx.db, req.params.id as string))))
  r.get('/talent/candidates/:id/text', requirePermission('resumes.view'), validate(uuid, 'params'), validate(z.object({ resumeId: z.string().uuid().optional() }), 'query'), wrap(async (req, res) => res.json(await getResumeText(ctx.db, req.params.id as string, (req.query as { resumeId?: string }).resumeId))))

  r.put('/talent/candidates/:id', requirePermission('talent.manage'), validate(uuid, 'params'), validate(candidateManualUpdate), wrap(async (req, res) => {
    const fields = await updateCandidateManual(ctx.db, req.params.id as string, req.body as z.infer<typeof candidateManualUpdate>, me(req))
    res.json({ updated: fields, profile: await getProfile(ctx.db, req.params.id as string) })
  }))
  r.post('/talent/candidates/:id/unverify', requirePermission('talent.manage'), validate(uuid, 'params'), validate(z.object({ field: z.string().regex(/^[a-z_]+$/) })), wrap(async (req, res) => {
    await unverifyField(ctx.db, req.params.id as string, (req.body as { field: string }).field, me(req))
    res.status(204).end()
  }))
  r.post('/talent/candidates/:id/status', requirePermission('talent.manage'), validate(uuid, 'params'), validate(z.object({ status: z.enum(CANDIDATE_STATUSES), note: z.string().trim().max(1000).optional() })), wrap(async (req, res) => {
    const b = req.body as { status: (typeof CANDIDATE_STATUSES)[number]; note?: string }
    res.json(await setCandidateStatus(ctx.db, req.params.id as string, b.status, me(req), b.note || undefined))
  }))
  r.post('/talent/candidates/:id/notes', requirePermission('talent.manage'), validate(uuid, 'params'), validate(z.object({ body: z.string().trim().min(1).max(4000) })), wrap(async (req, res) => res.status(201).json(await addNote(ctx.db, req.params.id as string, me(req), (req.body as { body: string }).body))))
  r.post('/talent/candidates/:id/tags', requirePermission('talent.manage'), validate(uuid, 'params'), validate(z.object({ tag: z.string().trim().min(2).max(40), remove: z.boolean().optional() })), wrap(async (req, res) => {
    const b = req.body as { tag: string; remove?: boolean }
    if (b.remove) { await removeTag(ctx.db, req.params.id as string, b.tag); return res.status(204).end() }
    res.status(201).json({ tag: await addTag(ctx.db, req.params.id as string, me(req), b.tag) })
  }))
  r.post('/talent/candidates/:id/reprocess', requirePermission('talent.manage'), validate(uuid, 'params'), wrap(async (req, res) => {
    const out = await reprocessCandidate(ctx.db, req.params.id as string, me(req))
    await logActivity(ctx.db, { actorType: 'admin', actorId: me(req), action: 'talent.reprocess_requested', entityType: 'candidate', entityId: req.params.id as string, details: out })
    res.status(202).json(out)
  }))

  // ---- natural-language search: sentence → validated filters (shown back to the user) + optional semantic ranking ----
  r.post('/talent/search/translate', requirePermission('talent.view'), validate(z.object({ text: z.string().trim().min(2).max(500), semantic: z.boolean().optional() })), wrap(async (req, res) => {
    const b = req.body as { text: string; semantic?: boolean }
    const t = await translateQuery(ctx.config, b.text)
    const semantic = b.semantic === false ? [] : await semanticRank(ctx.db, ctx.config, b.text).catch(() => [])
    res.json({ ...t, semantic })
  }))

  // ---- JD matching (explainable dimensions; nothing is decided automatically) ----
  r.post('/talent/jobs/:id/matches', requirePermission('talent.view'), validate(uuid, 'params'), validate(z.object({ filters: candidateFilters.partial().optional(), limit: z.number().int().min(1).max(100).optional() })), wrap(async (req, res) => {
    const b = req.body as { filters?: Partial<z.infer<typeof candidateFilters>>; limit?: number }
    res.json(await matchCandidatesForJob(ctx.db, ctx.config, req.params.id as string, b.filters ?? {}, { limit: b.limit }))
  }))
  r.get('/talent/candidates/:id/job-matches', requirePermission('talent.view'), validate(uuid, 'params'), wrap(async (req, res) => res.json(await matchJobsForCandidate(ctx.db, ctx.config, req.params.id as string))))

  // ---- duplicates: list / dismiss / merge / undo (talent.configure for merges, which rewrite records) ----
  r.get('/talent/duplicates', requirePermission('talent.view'), validate(page.extend({ status: z.enum(['pending', 'merged', 'dismissed']).optional() }), 'query'), wrap(async (req, res) => {
    const q = req.query as unknown as { page: number; limit: number; status?: string }
    res.json({ ...(await listDuplicates(ctx.db, { status: q.status, limit: q.limit, offset: (q.page - 1) * q.limit })), merges: await listMerges(ctx.db) })
  }))
  r.post('/talent/duplicates/:id/dismiss', requirePermission('talent.manage'), validate(uuid, 'params'), wrap(async (req, res) => { await dismissDuplicate(ctx.db, req.params.id as string, me(req)); res.status(204).end() }))
  r.post('/talent/merge', requirePermission('talent.configure'), validate(z.object({ primaryId: z.string().uuid(), duplicateId: z.string().uuid() })), wrap(async (req, res) => {
    const b = req.body as { primaryId: string; duplicateId: string }
    res.json({ mergeId: await mergeCandidates(ctx.db, b.primaryId, b.duplicateId, me(req)) })
  }))
  r.post('/talent/merges/:id/undo', requirePermission('talent.configure'), validate(uuid, 'params'), wrap(async (req, res) => res.json(await undoMerge(ctx.db, req.params.id as string, me(req)))))

  // ---- bulk import: local files (+ CSV) or an authorised Drive folder; progress per item ----
  const importUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: ctx.config.RESUME_MAX_MB * 1024 * 1024, files: 200 } })
  r.get('/talent/imports', requirePermission('talent.view'), wrap(async (_req, res) => res.json({ items: await listImports(ctx.db) })))
  r.get('/talent/imports/:id', requirePermission('talent.view'), validate(uuid, 'params'), wrap(async (req, res) => res.json(await getImport(ctx.db, req.params.id as string))))
  r.post('/talent/imports/local', requirePermission('talent.manage'), importUpload.fields([{ name: 'files', maxCount: 200 }, { name: 'csv', maxCount: 1 }]), wrap(async (req, res) => {
    const raw = { ...(req.body as Record<string, unknown>) }
    if (typeof raw.tags === 'string') raw.tags = (raw.tags as string).split(',').map((t) => t.trim()).filter(Boolean)
    if (raw.poolId === '') delete raw.poolId
    const options = importOptions.parse(raw)
    const files = (req.files as Record<string, Express.Multer.File[]> | undefined) ?? {}
    const id = await createLocalImport(ctx.db, me(req), (files.files ?? []).map((f) => ({ originalname: f.originalname, buffer: f.buffer, mimetype: f.mimetype })), files.csv?.[0]?.buffer ?? null, options)
    res.status(202).json({ id })
  }))
  r.post('/talent/imports/drive', requirePermission('talent.manage'), validate(importOptions.extend({ folderId: z.string().trim().min(5).max(200) })), wrap(async (req, res) => {
    const { folderId, ...options } = req.body as z.infer<typeof importOptions> & { folderId: string }
    res.status(202).json({ id: await createDriveImport(ctx.db, ctx.config, me(req), folderId, options) })
  }))
  r.post('/talent/imports/:id/cancel', requirePermission('talent.manage'), validate(uuid, 'params'), wrap(async (req, res) => { await cancelImport(ctx.db, req.params.id as string, me(req)); res.status(204).end() }))

  // ---- authorised permanent deletion (queued; removes storage, embeddings and rows; audited without storing PII) ----
  r.post('/talent/candidates/:id/delete', requirePermission('talent.delete'), validate(uuid, 'params'), validate(z.object({ reason: z.string().trim().min(5).max(500) })), wrap(async (req, res) => res.status(202).json(await requestCandidateDeletion(ctx.db, req.params.id as string, me(req), (req.body as { reason: string }).reason))))

  r.get('/talent/pools', requirePermission('talent.view'), wrap(async (_req, res) => res.json(await listPools(ctx.db))))
  r.post('/talent/pools', requirePermission('talent.manage'), validate(z.object({ name: z.string().trim().min(2).max(80), description: z.string().trim().max(400).optional() })), wrap(async (req, res) => {
    const b = req.body as { name: string; description?: string }
    const id = await createPool(ctx.db, me(req), b.name, b.description)
    await logActivity(ctx.db, { actorType: 'admin', actorId: me(req), action: 'talent.pool_saved', entityType: 'talent_pool', entityId: id, details: { name: b.name } })
    res.status(201).json({ id })
  }))
  r.post('/talent/pools/:id/members', requirePermission('talent.manage'), validate(uuid, 'params'), validate(z.object({ candidateId: z.string().uuid(), member: z.boolean() })), wrap(async (req, res) => {
    const b = req.body as { candidateId: string; member: boolean }
    await setPoolMembership(ctx.db, req.params.id as string, b.candidateId, me(req), b.member)
    res.status(204).end()
  }))
  return r
}
