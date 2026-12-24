import { Router } from 'express'
import multer from 'multer'
import { z } from 'zod'
import type { AppContext } from '../../context.js'
import { badRequest } from '../../lib/errors.js'
import { validate, wrap } from '../../lib/http.js'
import { assignRecruiter, attributionFor, correctOwnership, createPlacement, createReferralLink, getPlacement, listPlacements, listReferralLinks, PLACEMENT_STATUSES, placementInput, placementPatch, recruiterAttributionSummary, setReferralLinkActive, updatePlacement } from '../../services/attribution/attribution.js'
import { candidateSummary, interviewQuestions, listQuestionSets } from '../../services/attribution/aiAssist.js'
import { requireFeature } from '../../services/features.js'
import { can, heldRoles, requirePermission } from '../../services/rbac.js'
import { onResumeSubmitted, resumeSubmissionInput, submitResume } from '../../services/talent/submissions.js'

const uuid = z.object({ id: z.string().uuid() })
const page = z.object({ page: z.coerce.number().int().min(1).default(1), limit: z.coerce.number().int().min(1).max(100).default(25) })

/** Phase 2: candidate ownership, recruiter uploads & referral links, placements, recruiter AI assistance. */
export function attributionRoutes(ctx: AppContext) {
  const r = Router()
  const me = (req: { session: { adminId?: string } }) => req.session.adminId!
  const gate = requireFeature(ctx, 'attribution')
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: ctx.config.RESUME_MAX_MB * 1024 * 1024, files: 1 } })

  // ---- ownership on a candidate ----
  r.get('/talent/candidates/:id/attribution', requirePermission('attribution.view'), gate, validate(uuid, 'params'), wrap(async (req, res) => res.json(await attributionFor(ctx.db, req.params.id as string))))
  r.post('/talent/candidates/:id/attribution', requirePermission('attribution.correct'), gate, validate(uuid, 'params'), validate(z.object({ sourcedBy: z.string().uuid().nullable(), reason: z.string().trim().min(5).max(400) })), wrap(async (req, res) => {
    const b = req.body as { sourcedBy: string | null; reason: string }
    await correctOwnership(ctx.db, req.params.id as string, b, me(req))
    res.json(await attributionFor(ctx.db, req.params.id as string))
  }))
  r.post('/talent/candidates/:id/assign', requirePermission('talent.manage'), gate, validate(uuid, 'params'), validate(z.object({ recruiterId: z.string().uuid().nullable(), reason: z.string().trim().max(400).optional() })), wrap(async (req, res) => {
    const b = req.body as { recruiterId: string | null; reason?: string }
    await assignRecruiter(ctx.db, req.params.id as string, b.recruiterId, me(req), b.reason)
    res.json(await attributionFor(ctx.db, req.params.id as string))
  }))
  r.get('/attribution/me', requirePermission('attribution.view'), gate, wrap(async (req, res) => res.json(await recruiterAttributionSummary(ctx.db, me(req)))))

  // ---- recruiter upload: same intake as the public portal, credited to the signed-in recruiter, no candidate emails ----
  r.post('/talent/candidates/upload', requirePermission('talent.manage'), gate, upload.single('resume'), validate(resumeSubmissionInput.omit({ consentPrivacy: true, referral: true, updateToken: true, website: true }).extend({
    /** the recruiter confirms the candidate agreed to be represented (lawful basis recorded on the submission) */
    consentConfirmed: z.enum(['true', 'on', '1']),
  })), wrap(async (req, res) => {
    if (!req.file) throw badRequest('Attach the candidate\'s CV as a PDF or Word document.')
    const body = req.body as z.infer<typeof resumeSubmissionInput>
    const receipt = await submitResume(ctx.db, ctx.storage, ctx.config, { ...body, consentPrivacy: 'true', resume: { buffer: req.file.buffer, originalName: req.file.originalname }, ip: null, userAgent: `recruiter-upload:${me(req)}` }, { id: me(req) })
    onResumeSubmitted(ctx.db, ctx.config, receipt).catch((e) => console.error('[talent] recruiter upload hook failed', e))
    res.status(receipt.replay ? 200 : 201).json({ ok: true, candidateId: receipt.candidateId, submissionId: receipt.submissionId, reference: receipt.reference, kind: receipt.kind, replay: receipt.replay })
  }))

  // ---- referral links: a recruiter manages their own; HR/admins see everyone's ----
  r.get('/referrals', requirePermission('attribution.view'), gate, validate(z.object({ all: z.enum(['true', 'false']).optional() }), 'query'), wrap(async (req, res) => {
    const everyone = (req.query as { all?: string }).all === 'true' && can(heldRoles(req), 'attribution.correct')
    res.json({ items: await listReferralLinks(ctx.db, everyone ? {} : { recruiterId: me(req) }), origin: ctx.config.PUBLIC_ORIGIN ?? '' })
  }))
  r.post('/referrals', requirePermission('talent.manage'), gate, validate(z.object({ label: z.string().trim().min(2).max(80), expiresAt: z.string().datetime().nullish() })), wrap(async (req, res) => {
    const b = req.body as { label: string; expiresAt?: string | null }
    res.status(201).json(await createReferralLink(ctx.db, me(req), b.label, b.expiresAt ?? null))
  }))
  r.post('/referrals/:id/active', requirePermission('talent.manage'), gate, validate(uuid, 'params'), validate(z.object({ active: z.boolean() })), wrap(async (req, res) => {
    res.json(await setReferralLinkActive(ctx.db, req.params.id as string, (req.body as { active: boolean }).active, me(req), can(heldRoles(req), 'attribution.correct')))
  }))

  // ---- placements ----
  r.get('/placements', requirePermission('attribution.view'), gate, validate(page.extend({ status: z.enum(PLACEMENT_STATUSES).optional(), recruiterId: z.string().uuid().or(z.literal('me')).optional() }), 'query'), wrap(async (req, res) => {
    const q = req.query as unknown as { page: number; limit: number; status?: string; recruiterId?: string }
    res.json(await listPlacements(ctx.db, { status: q.status, recruiterId: q.recruiterId === 'me' ? me(req) : q.recruiterId, limit: q.limit, offset: (q.page - 1) * q.limit }))
  }))
  r.post('/placements', requirePermission('placements.manage'), gate, validate(placementInput), wrap(async (req, res) => res.status(201).json(await createPlacement(ctx.db, req.body, me(req)))))
  r.get('/placements/:id', requirePermission('attribution.view'), gate, validate(uuid, 'params'), wrap(async (req, res) => res.json(await getPlacement(ctx.db, req.params.id as string))))
  r.patch('/placements/:id', requirePermission('placements.manage'), gate, validate(uuid, 'params'), validate(placementPatch), wrap(async (req, res) => res.json(await updatePlacement(ctx.db, req.params.id as string, req.body, me(req)))))

  // ---- recruiter AI assistance (drafts only; same module switch as the rest of Phase 2) ----
  const ai = gate
  r.post('/talent/candidates/:id/summary', requirePermission('talent.manage'), ai, validate(uuid, 'params'), wrap(async (req, res) => res.json(await candidateSummary(ctx.db, ctx.config, req.params.id as string, me(req)))))
  r.get('/applications/:id/interview-questions', requirePermission('interviews.notes'), ai, validate(uuid, 'params'), wrap(async (req, res) => res.json({ items: await listQuestionSets(ctx.db, req.params.id as string) })))
  r.post('/applications/:id/interview-questions', requirePermission('interviews.notes'), ai, validate(uuid, 'params'), wrap(async (req, res) => res.status(201).json(await interviewQuestions(ctx.db, ctx.config, req.params.id as string, me(req)))))

  return r
}
