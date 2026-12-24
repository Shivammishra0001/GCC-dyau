import { Router } from 'express'
import multer from 'multer'
import { z } from 'zod'
import type { AppContext } from '../../context.js'
import { badRequest } from '../../lib/errors.js'
import { validate, wrap } from '../../lib/http.js'
import { requireAdmin } from '../../middleware/auth.js'
import { listActivity } from '../../services/activity.js'
import { analyticsSummary, dashboardStats } from '../../services/analytics.js'
import { addNote, applicationStatuses, candidateUpdate, getApplication, getCandidate, listApplications, listCandidates, updateApplicationStatus, updateCandidate } from '../../services/applications.js'
import { articleInput, caseStudyInput, deleteFromCollection, getSettings, listCollection, saveArticle, saveCaseStudy, saveSettings, saveTestimonial, siteSettings, testimonialInput } from '../../services/content.js'
import { listEnquiries, listSubscribers, setEnquiryStatus } from '../../services/enquiries.js'
import { addFeedback, createInterview, interviewInput, interviewStatuses, listFeedback, listInterviews, updateInterview } from '../../services/interviews.js'
import { applyExtractionToJob, getJobDocument, listJobDocuments, readJobDocument, retryExtraction, uploadJobDocument } from '../../services/jobDocuments.js'
import { createJob, deleteJob, duplicateJob, getJob, jobInput, jobStatuses, listJobsAdmin, setJobStatus, updateJob } from '../../services/jobs.js'
import { listNotifications, markAllRead } from '../../services/notifications.js'
import { getResumeMeta, readResume } from '../../services/resumes.js'
import { logActivity } from '../../services/activity.js'
import { assertCanViewApplication, heldRoles, requirePermission } from '../../services/rbac.js'
import { attributionRoutes } from './attribution.js'
import { clientRoutes } from './clients.js'
import { adminAuthRoutes } from './auth.js'
import { integrationRoutes } from './integrations.js'
import { recruitmentRoutes } from './recruitment.js'
import { sourcingRoutes } from './sourcing.js'
import { talentRoutes } from './talent.js'
import { talentStorageRoutes } from './talentStorage.js'
import { workforceRoutes } from './workforce.js'

const page = z.object({ page: z.coerce.number().int().min(1).default(1), limit: z.coerce.number().int().min(1).max(100).default(25) })
const uuid = z.object({ id: z.string().uuid() })

export function adminRoutes(ctx: AppContext) {
  const r = Router()
  r.use('/auth', adminAuthRoutes(ctx))
  r.use(requireAdmin)
  const me = (req: { session: { adminId?: string } }) => req.session.adminId!
  r.use(recruitmentRoutes(ctx))
  r.use(sourcingRoutes(ctx))
  r.use(integrationRoutes(ctx))
  r.use(talentStorageRoutes(ctx))
  r.use(talentRoutes(ctx))
  r.use(workforceRoutes(ctx))
  r.use(attributionRoutes(ctx))
  r.use(clientRoutes(ctx))

  // ---- dashboard / analytics / activity / notifications ----
  r.get('/dashboard', wrap(async (_req, res) => res.json(await dashboardStats(ctx.db))))
  r.get('/analytics', validate(z.object({ days: z.coerce.number().int().min(1).max(365).default(30) }), 'query'), wrap(async (req, res) => res.json(await analyticsSummary(ctx.db, Number((req.query as unknown as { days: number }).days)))))
  r.get('/activity', requirePermission('activity.view'), validate(page.extend({ entityType: z.string().optional() }), 'query'), wrap(async (req, res) => {
    const q = req.query as unknown as { page: number; limit: number; entityType?: string }
    res.json(await listActivity(ctx.db, { limit: q.limit, offset: (q.page - 1) * q.limit, entityType: q.entityType }))
  }))
  r.get('/notifications', wrap(async (_req, res) => res.json(await listNotifications(ctx.db))))
  r.post('/notifications/read-all', wrap(async (_req, res) => { await markAllRead(ctx.db); res.status(204).end() }))

  // ---- jobs ----
  const jobFilter = page.extend({ status: z.enum(jobStatuses).optional(), q: z.string().trim().max(100).optional(), extraction: z.enum(['failed', 'completed', 'processing', 'sourced']).optional() })
  r.get('/jobs', validate(jobFilter, 'query'), wrap(async (req, res) => {
    const q = req.query as unknown as { page: number; limit: number; status?: typeof jobStatuses[number]; q?: string; extraction?: 'failed' | 'completed' | 'processing' | 'sourced' }
    res.json(await listJobsAdmin(ctx.db, { status: q.status, q: q.q, extraction: q.extraction, limit: q.limit, offset: (q.page - 1) * q.limit }))
  }))
  r.post('/jobs', requirePermission('jobs.manage'), validate(jobInput), wrap(async (req, res) => {
    const job = await createJob(ctx.db, req.body, me(req))
    await logActivity(ctx.db, { actorType: 'admin', actorId: me(req), action: 'job.created', entityType: 'job', entityId: job.id, details: { title: job.title } })
    res.status(201).json(job)
  }))

  // ---- JD upload → background extraction → reviewable draft (the original file is private; see public.ts for the opt-in) ----
  const jdUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: ctx.config.JD_MAX_MB * 1024 * 1024, files: 1 } })
  r.post('/jobs/upload-jd', requirePermission('jobs.manage'), jdUpload.single('document'), validate(z.object({ force: z.enum(['true', 'false']).optional(), jobId: z.string().uuid().optional() })), wrap(async (req, res) => {
    if (!req.file) throw badRequest('Attach the job description as a PDF or DOCX file (field "document").')
    const body = req.body as { force?: string; jobId?: string }
    const doc = await uploadJobDocument(ctx.db, ctx.storage, ctx.config, { buffer: req.file.buffer, originalName: req.file.originalname, adminId: me(req), force: body.force === 'true', jobId: body.jobId ?? null })
    res.status(201).json(doc)
  }))
  r.get('/jobs/documents/:id', validate(uuid, 'params'), wrap(async (req, res) => res.json(await getJobDocument(ctx.db, req.params.id as string))))
  r.get('/jobs/documents/:id/file', requirePermission('jobs.manage'), validate(uuid, 'params'), wrap(async (req, res) => {
    const { meta, buffer } = await readJobDocument(ctx.db, ctx.storage, req.params.id as string)
    await logActivity(ctx.db, { actorType: 'admin', actorId: me(req), action: 'job_document.viewed', entityType: 'job_document', entityId: req.params.id as string })
    res.set({ 'Content-Type': meta.mime_type, 'Content-Length': String(buffer.length), 'Content-Disposition': `inline; filename="${meta.original_filename.replace(/["\\\r\n]/g, '')}"`, 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox" })
    res.send(buffer)
  }))
  r.post('/jobs/documents/:id/retry', requirePermission('jobs.manage'), validate(uuid, 'params'), wrap(async (req, res) => res.status(202).json(await retryExtraction(ctx.db, req.params.id as string, me(req)))))
  r.post('/jobs/documents/:id/apply', requirePermission('jobs.manage'), validate(uuid, 'params'), validate(z.object({ fields: z.array(z.string().max(40)).max(60).optional() })), wrap(async (req, res) => {
    res.json(await applyExtractionToJob(ctx.db, req.params.id as string, me(req), (req.body as { fields?: string[] }).fields as Parameters<typeof applyExtractionToJob>[3]))
  }))

  r.get('/jobs/:id', validate(uuid, 'params'), wrap(async (req, res) => {
    const job = await getJob(ctx.db, req.params.id as string)
    if (!job) return res.status(404).json({ error: 'Job not found' })
    res.json({ ...job, documents: await listJobDocuments(ctx.db, job.id) })
  }))
  r.put('/jobs/:id', requirePermission('jobs.manage'), validate(uuid, 'params'), validate(jobInput), wrap(async (req, res) => {
    const job = await updateJob(ctx.db, req.params.id as string, req.body)
    await logActivity(ctx.db, { actorType: 'admin', actorId: me(req), action: 'job.updated', entityType: 'job', entityId: job.id })
    res.json(job)
  }))
  r.post('/jobs/:id/status', requirePermission('jobs.manage'), validate(uuid, 'params'), validate(z.object({ status: z.enum(jobStatuses) })), wrap(async (req, res) => {
    const before = await getJob(ctx.db, req.params.id as string)
    const job = await setJobStatus(ctx.db, req.params.id as string, (req.body as { status: typeof jobStatuses[number] }).status, me(req))
    if (before?.status !== job.status) await logActivity(ctx.db, { actorType: 'admin', actorId: me(req), action: `job.${job.status}`, entityType: 'job', entityId: job.id, details: { title: job.title } })
    res.json(job)
  }))
  r.post('/jobs/:id/duplicate', requirePermission('jobs.manage'), validate(uuid, 'params'), wrap(async (req, res) => {
    const job = await duplicateJob(ctx.db, req.params.id as string, me(req))
    await logActivity(ctx.db, { actorType: 'admin', actorId: me(req), action: 'job.duplicated', entityType: 'job', entityId: job.id, details: { from: req.params.id, title: job.title } })
    res.status(201).json(job)
  }))
  r.delete('/jobs/:id', requirePermission('jobs.delete'), validate(uuid, 'params'), wrap(async (req, res) => {
    await deleteJob(ctx.db, req.params.id as string)
    await logActivity(ctx.db, { actorType: 'admin', actorId: me(req), action: 'job.deleted', entityType: 'job', entityId: req.params.id as string })
    res.status(204).end()
  }))

  // ---- applications ----
  r.get('/applications', validate(page.extend({ status: z.enum(applicationStatuses).optional(), jobId: z.string().uuid().optional(), q: z.string().max(100).optional(), assignedTo: z.union([z.literal('me'), z.string().uuid()]).optional() }), 'query'), wrap(async (req, res) => {
    const q = req.query as unknown as { page: number; limit: number; status?: string; jobId?: string; q?: string; assignedTo?: string }
    res.json(await listApplications(ctx.db, { ...q, assignedTo: q.assignedTo === 'me' ? me(req) : q.assignedTo, limit: q.limit, offset: (q.page - 1) * q.limit }))
  }))
  r.get('/applications/:id', requirePermission('applications.view'), validate(uuid, 'params'), wrap(async (req, res) => { await assertCanViewApplication(ctx.db, heldRoles(req), me(req), req.params.id as string); res.json(await getApplication(ctx.db, req.params.id as string)) }))
  r.post('/applications/:id/status', requirePermission('applications.review'), validate(uuid, 'params'), validate(z.object({ status: z.enum(applicationStatuses), note: z.string().max(2000).optional() })), wrap(async (req, res) => {
    const b = req.body as { status: typeof applicationStatuses[number]; note?: string }
    res.json(await updateApplicationStatus(ctx.db, req.params.id as string, b.status, me(req), b.note))
  }))
  r.post('/applications/:id/notes', requirePermission('interviews.notes'), validate(uuid, 'params'), validate(z.object({ body: z.string().trim().min(1).max(4000) })), wrap(async (req, res) => {
    res.status(201).json(await addNote(ctx.db, req.params.id as string, me(req), (req.body as { body: string }).body))
  }))

  // ---- candidates ----
  r.get('/candidates', validate(page.extend({ q: z.string().max(100).optional(), jobId: z.string().uuid().optional(), status: z.enum(applicationStatuses).optional() }), 'query'), wrap(async (req, res) => {
    const q = req.query as unknown as { page: number; limit: number; q?: string; jobId?: string; status?: string }
    res.json(await listCandidates(ctx.db, { ...q, limit: q.limit, offset: (q.page - 1) * q.limit }))
  }))
  r.get('/candidates/:id', validate(uuid, 'params'), wrap(async (req, res) => res.json(await getCandidate(ctx.db, req.params.id as string))))
  r.put('/candidates/:id', requirePermission('applications.review'), validate(uuid, 'params'), validate(candidateUpdate), wrap(async (req, res) => {
    const c = await updateCandidate(ctx.db, req.params.id as string, req.body)
    await logActivity(ctx.db, { actorType: 'admin', actorId: me(req), action: 'candidate.updated', entityType: 'candidate', entityId: c.id })
    res.json(c)
  }))

  // ---- resumes: streamed through the API, never a public URL ----
  r.get('/resumes/:id/meta', requirePermission('resumes.view'), validate(uuid, 'params'), wrap(async (req, res) => {
    const { storage_key: _k, ...meta } = await getResumeMeta(ctx.db, req.params.id as string)
    res.json(meta)
  }))
  const serve = (disposition: 'inline' | 'attachment') => wrap(async (req, res) => {
    const { meta, buffer } = await readResume(ctx.db, ctx.storage, req.params.id as string)
    await logActivity(ctx.db, { actorType: 'admin', actorId: me(req), action: disposition === 'inline' ? 'resume.previewed' : 'resume.downloaded', entityType: 'resume', entityId: meta.id })
    const safeName = meta.original_filename.replace(/[^\w.\-() ]+/g, '_')
    res.set({
      'Content-Type': meta.mime_type,
      'Content-Length': String(buffer.length),
      'Content-Disposition': `${disposition}; filename="${safeName}"`,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'",
    })
    res.end(buffer)
  })
  r.get('/resumes/:id/preview', requirePermission('resumes.view'), validate(uuid, 'params'), serve('inline'))
  r.get('/resumes/:id/download', requirePermission('resumes.view'), validate(uuid, 'params'), serve('attachment'))

  // ---- interviews ----
  r.get('/interviews', validate(z.object({ from: z.string().optional(), to: z.string().optional(), status: z.enum(interviewStatuses).optional() }), 'query'), wrap(async (req, res) => res.json(await listInterviews(ctx.db, req.query as { from?: string; to?: string; status?: string }))))
  r.post('/interviews', requirePermission('interviews.schedule'), validate(interviewInput), wrap(async (req, res) => res.status(201).json(await createInterview(ctx.db, req.body, me(req)))))
  r.patch('/interviews/:id', requirePermission('interviews.schedule'), validate(uuid, 'params'), validate(z.object({ status: z.enum(interviewStatuses).optional(), scheduledAt: z.string().datetime().optional(), notes: z.string().max(4000).optional().nullable(), interviewer: z.string().max(120).optional().nullable(), location: z.string().max(200).optional().nullable(), mode: z.enum(['video', 'phone', 'in_person']).optional(), durationMin: z.number().int().min(5).max(480).optional() })), wrap(async (req, res) => res.json(await updateInterview(ctx.db, req.params.id as string, req.body, me(req)))))
  r.get('/interviews/:id/feedback', validate(uuid, 'params'), wrap(async (req, res) => res.json(await listFeedback(ctx.db, req.params.id as string))))
  r.post('/interviews/:id/feedback', requirePermission('interviews.feedback'), validate(uuid, 'params'), validate(z.object({ rating: z.number().int().min(1).max(5).optional().nullable(), recommendation: z.string().max(60).optional().nullable(), body: z.string().trim().min(1).max(4000) })), wrap(async (req, res) => res.status(201).json(await addFeedback(ctx.db, req.params.id as string, me(req), req.body))))

  // ---- enquiries ----
  const enquiryKind = z.object({ kind: z.enum(['contact', 'employer']) })
  r.get('/enquiries/:kind', validate(enquiryKind, 'params'), validate(z.object({ status: z.enum(['new', 'in_progress', 'closed']).optional() }), 'query'), wrap(async (req, res) => res.json(await listEnquiries(ctx.db, req.params.kind as 'contact' | 'employer', (req.query as { status?: string }).status))))
  r.post('/enquiries/:kind/:id/status', requirePermission('applications.review'), validate(enquiryKind.extend({ id: z.string().uuid() }), 'params'), validate(z.object({ status: z.enum(['new', 'in_progress', 'closed']) })), wrap(async (req, res) => res.json(await setEnquiryStatus(ctx.db, req.params.kind as 'contact' | 'employer', req.params.id as string, (req.body as { status: 'new' | 'in_progress' | 'closed' }).status, me(req)))))
  r.get('/subscribers', wrap(async (_req, res) => res.json(await listSubscribers(ctx.db))))

  // ---- content ----
  r.get('/content/settings', wrap(async (_req, res) => res.json(await getSettings(ctx.db))))
  r.put('/content/settings', requirePermission('content.manage'), validate(siteSettings), wrap(async (req, res) => res.json(await saveSettings(ctx.db, req.body, me(req)))))
  type Saver = (db: typeof ctx.db, input: never, adminId: string, id?: string) => Promise<unknown>
  const collections: Array<{ route: string; table: 'testimonials' | 'case_studies' | 'articles'; schema: z.ZodType; save: Saver }> = [
    { route: 'testimonials', table: 'testimonials', schema: testimonialInput, save: saveTestimonial as Saver },
    { route: 'case-studies', table: 'case_studies', schema: caseStudyInput, save: saveCaseStudy as Saver },
    { route: 'articles', table: 'articles', schema: articleInput, save: saveArticle as Saver },
  ]
  for (const { route, table, schema, save } of collections) {
    r.get(`/content/${route}`, wrap(async (_req, res) => res.json(await listCollection(ctx.db, table))))
    r.post(`/content/${route}`, requirePermission('content.manage'), validate(schema), wrap(async (req, res) => res.status(201).json(await save(ctx.db, req.body as never, me(req)))))
    r.put(`/content/${route}/:id`, requirePermission('content.manage'), validate(uuid, 'params'), validate(schema), wrap(async (req, res) => res.json(await save(ctx.db, req.body as never, me(req), req.params.id as string))))
    r.delete(`/content/${route}/:id`, requirePermission('content.manage'), validate(uuid, 'params'), wrap(async (req, res) => { await deleteFromCollection(ctx.db, table, req.params.id as string, me(req)); res.status(204).end() }))
  }

  r.all('/{*any}', (_req, _res, next) => next(badRequest('Unknown admin endpoint')))
  return r
}
