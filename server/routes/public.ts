import { Router } from 'express'
import multer from 'multer'
import { z } from 'zod'
import type { AppContext } from '../context.js'
import { badRequest } from '../lib/errors.js'
import { clientIp, validate, wrap } from '../lib/http.js'
import { randomHex } from '../lib/ids.js'
import { eventLimiter, publicWriteLimiter } from '../middleware/rateLimit.js'
import { deviceFromUa, eventInput, recordEvent, referrerHost } from '../services/analytics.js'
import { applicationInput, submitApplication } from '../services/applications.js'
import { getPublished, getSettings, listCollection } from '../services/content.js'
import { contactInput, employerInput, submitContact, submitEmployer, subscribe } from '../services/enquiries.js'
import { readJobDocument } from '../services/jobDocuments.js'
import { getPublishedJob, listPublishedJobs } from '../services/jobs.js'
import { describeUpdateToken, onResumeSubmitted, resumeSubmissionInput, submissionStatusForCandidate, submitResume } from '../services/talent/submissions.js'
import { onApplicationSubmitted } from '../services/workflow.js'

const VISITOR_COOKIE = 'dy_vid'
const SESSION_COOKIE = 'dy_sid'

export function publicRoutes(ctx: AppContext) {
  const r = Router()
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: ctx.config.RESUME_MAX_MB * 1024 * 1024, files: 1 } })
  const secure = ctx.config.NODE_ENV === 'production'

  r.get('/health', wrap(async (_req, res) => {
    await ctx.db.query('SELECT 1')
    res.json({ ok: true })
  }))

  // Default listing and search share one query and one visibility rule; never cached so a publish is visible on the next fetch.
  const jobsQuery = z.object({ q: z.string().trim().max(100).optional(), search: z.string().trim().max(100).optional(), country: z.string().trim().max(80).optional(), location: z.string().trim().max(80).optional(), category: z.string().trim().max(80).optional(), page: z.coerce.number().int().min(1).default(1), limit: z.coerce.number().int().min(1).max(50).default(12) })
  r.get('/jobs', validate(jobsQuery, 'query'), wrap(async (req, res) => {
    const q = req.query as unknown as z.infer<typeof jobsQuery>
    res.set('Cache-Control', 'no-store')
    res.json(await listPublishedJobs(ctx.db, { q: q.q || q.search || undefined, country: q.country || q.location || undefined, category: q.category || undefined, page: q.page, limit: q.limit }))
  }))
  r.get('/jobs/:id', wrap(async (req, res) => {
    const job = await getPublishedJob(ctx.db, req.params.id as string)
    if (!job) return res.status(404).json({ error: 'Role not found' })
    res.set('Cache-Control', 'no-store')
    res.json(job)
  }))
  // The uploaded JD is private by default; it is served only for a live job whose admin opted in.
  r.get('/jobs/:id/document', wrap(async (req, res) => {
    const job = await getPublishedJob(ctx.db, req.params.id as string)
    if (!job || !job.source_document_public) return res.status(404).json({ error: 'Not found' })
    const src = await ctx.db.query<{ source_document_id: string | null }>('SELECT source_document_id FROM jobs WHERE id = $1', [job.id])
    if (!src.rows[0]?.source_document_id) return res.status(404).json({ error: 'Not found' })
    const { meta, buffer } = await readJobDocument(ctx.db, ctx.storage, src.rows[0].source_document_id)
    res.set({ 'Content-Type': meta.mime_type, 'Content-Length': String(buffer.length), 'Content-Disposition': `inline; filename="${meta.original_filename.replace(/["\\\r\n]/g, '')}"`, 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox", 'Cache-Control': 'private, max-age=300' })
    res.send(buffer)
  }))

  r.post('/jobs/:id/apply', publicWriteLimiter, upload.single('resume'), validate(applicationInput), wrap(async (req, res) => {
    if (!req.file) throw badRequest('Attach your CV as a PDF or Word document.')
    const result = await submitApplication(ctx.db, ctx.storage, { ...(req.body as z.infer<typeof applicationInput>), jobId: req.params.id as string, resume: { buffer: req.file.buffer, originalName: req.file.originalname }, ip: clientIp(req) })
    // background: receipt email + resume processing (never inside the HTTP transaction)
    onApplicationSubmitted(ctx.db, ctx.config, result.applicationId).catch((e) => console.error('[workflow] intake hook failed', e))
    res.status(201).json({ ok: true, applicationId: result.applicationId, jobTitle: result.jobTitle })
  }))

  // ---- Talent Data Bank: "Submit Your Resume" (durable acceptance; processing happens in background jobs) ----
  r.post('/talent/submissions', publicWriteLimiter, upload.single('resume'), validate(resumeSubmissionInput), wrap(async (req, res) => {
    if (!req.file) throw badRequest('Attach your CV as a PDF or Word document.')
    const body = req.body as z.infer<typeof resumeSubmissionInput>
    const receipt = await submitResume(ctx.db, ctx.storage, ctx.config, { ...body, resume: { buffer: req.file.buffer, originalName: req.file.originalname }, ip: clientIp(req), userAgent: req.get('user-agent') ?? null })
    onResumeSubmitted(ctx.db, ctx.config, receipt).catch((e) => console.error('[talent] post-submission hook failed', e))
    res.status(receipt.replay ? 200 : 201).json({ ok: true, reference: receipt.reference, candidateReference: receipt.candidateReference, kind: receipt.kind })
  }))
  r.get('/talent/submissions/:reference', validate(z.object({ email: z.string().trim().email().max(200) }), 'query'), wrap(async (req, res) => {
    res.set('Cache-Control', 'no-store')
    res.json(await submissionStatusForCandidate(ctx.db, String(req.params.reference), (req.query as { email: string }).email))
  }))
  r.get('/talent/update-link/:token', wrap(async (req, res) => {
    res.set('Cache-Control', 'no-store')
    res.json(await describeUpdateToken(ctx.db, ctx.config, String(req.params.token)))
  }))

  r.post('/enquiries', publicWriteLimiter, upload.single('cv'), validate(contactInput), wrap(async (req, res) => {
    const body = req.body as z.infer<typeof contactInput>
    const result = await submitContact(ctx.db, ctx.storage, { ...body, resume: req.file ? { buffer: req.file.buffer, originalName: req.file.originalname } : null, ip: clientIp(req) })
    res.status(201).json({ ok: true, id: result.id })
  }))

  r.post('/employer-enquiries', publicWriteLimiter, validate(employerInput), wrap(async (req, res) => {
    const result = await submitEmployer(ctx.db, { ...(req.body as z.infer<typeof employerInput>), ip: clientIp(req) })
    res.status(201).json({ ok: true, id: result.id })
  }))

  r.post('/newsletter', publicWriteLimiter, validate(z.object({ email: z.string().trim().email().max(200) })), wrap(async (req, res) => {
    await subscribe(ctx.db, (req.body as { email: string }).email)
    res.status(201).json({ ok: true })
  }))

  r.get('/content/settings', wrap(async (_req, res) => {
    res.set('Cache-Control', 'public, max-age=60')
    res.json(await getSettings(ctx.db))
  }))
  r.get('/content/testimonials', wrap(async (_req, res) => res.json(await listCollection(ctx.db, 'testimonials', true))))
  r.get('/content/case-studies', wrap(async (_req, res) => res.json((await listCollection(ctx.db, 'case_studies', true)).map(({ body: _b, ...rest }) => rest))))
  r.get('/content/case-studies/:slug', wrap(async (req, res) => {
    const item = await getPublished(ctx.db, 'case_studies', req.params.slug as string)
    item ? res.json(item) : res.status(404).json({ error: 'Not found' })
  }))
  r.get('/content/articles', wrap(async (_req, res) => res.json((await listCollection(ctx.db, 'articles', true)).map(({ body: _b, ...rest }) => rest))))
  r.get('/content/articles/:slug', wrap(async (req, res) => {
    const item = await getPublished(ctx.db, 'articles', req.params.slug as string)
    item ? res.json(item) : res.status(404).json({ error: 'Not found' })
  }))

  /** Privacy-conscious analytics beacon: anonymous ids in cookies, no PII, bots tagged. */
  r.post('/events', eventLimiter, validate(eventInput), wrap(async (req, res) => {
    const body = req.body as z.infer<typeof eventInput>
    let vid = req.cookies?.[VISITOR_COOKIE] as string | undefined
    let sid = req.cookies?.[SESSION_COOKIE] as string | undefined
    if (!vid || !/^[a-f0-9]{32}$/.test(vid)) {
      vid = randomHex(16)
      res.cookie(VISITOR_COOKIE, vid, { httpOnly: true, secure, sameSite: 'lax', maxAge: 365 * 24 * 3600 * 1000, path: '/' })
    }
    if (!sid || !/^[a-f0-9]{32}$/.test(sid)) {
      sid = randomHex(16)
      res.cookie(SESSION_COOKIE, sid, { httpOnly: true, secure, sameSite: 'lax', maxAge: 30 * 60 * 1000, path: '/' })
    }
    const country = (req.get('cf-ipcountry') ?? req.get('x-country-code') ?? '').toUpperCase().slice(0, 2) || null
    await recordEvent(ctx.db, { event: body.event, path: body.path, referrerHost: referrerHost(body.referrer, req.get('host')), visitorId: vid, sessionId: sid, device: deviceFromUa(req.get('user-agent')), country: country && /^[A-Z]{2}$/.test(country) ? country : null, jobId: body.jobId ?? null, meta: body.meta })
    res.status(204).end()
  }))

  return r
}
