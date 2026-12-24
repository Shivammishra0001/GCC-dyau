import { createHmac, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import type { Config } from '../../config.js'
import { withTransaction, type Db, type Queryable } from '../../db/pool.js'
import { badRequest, notFound } from '../../lib/errors.js'
import { sha256, type ResumeStorage } from '../../storage/index.js'
import { logActivity } from '../activity.js'
import { upsertCandidate } from '../applications.js'
import { bumpReferralUse, resolveReferral, type FirstTouch } from '../attribution/attribution.js'
import { queueEmail } from '../email.js'
import { notify } from '../notifications.js'
import { enqueue } from '../queue.js'
import { sniffResume, storeResume } from '../resumes.js'

/**
 * Candidate-facing "Submit Your Resume" intake for the Talent Data Bank.
 *
 * Durable acceptance: the HTTP request only validates the file type, writes the candidate + CV + submission row in one
 * transaction and returns a reference. Everything slow or fallible (virus scan, Drive upload, text extraction, AI
 * extraction, indexing) runs afterwards in background jobs with independent stage statuses on the submission row,
 * so a failed stage never loses a CV and the candidate never waits on an AI model.
 */
const opt = (max: number) => z.string().trim().max(max).optional().or(z.literal(''))
const flag = z.enum(['true', 'on', '1'])
export const NOTICE_PERIODS = ['immediate', '15_days', '30_days', '60_days', '90_days', 'other'] as const
export const noticePeriodLabel: Record<(typeof NOTICE_PERIODS)[number], string> = { immediate: 'Immediate', '15_days': '15 days', '30_days': '30 days', '60_days': '60 days', '90_days': '90 days', other: 'Other / negotiable' }

export const resumeSubmissionInput = z.object({
  fullName: z.string().trim().min(2).max(120),
  email: z.string().trim().email().max(200),
  phone: opt(40),
  location: opt(120),
  currentDesignation: opt(160),
  currentCompany: opt(160),
  totalExperienceYears: z.preprocess((v) => (v === '' || v == null ? undefined : Number(v)), z.number().min(0).max(60).optional()),
  skills: opt(1000),
  preferredLocation: opt(160),
  noticePeriod: z.enum(NOTICE_PERIODS).optional().or(z.literal('')),
  linkedin: opt(200),
  message: opt(2000),
  /** Required: consent to store and process the CV for recruitment purposes. */
  consentPrivacy: flag,
  /** Optional: consent to be contacted about future roles (not only the one being discussed). */
  consentFutureRoles: flag.optional().or(z.literal('')),
  /** Browser-generated key so a retried/duplicated POST returns the same submission instead of a second one. */
  clientKey: z.string().trim().regex(/^[A-Za-z0-9_-]{8,64}$/).optional(),
  /** Signed link from the confirmation email: attaches the CV to the same candidate as a new version. */
  updateToken: z.string().trim().max(300).optional().or(z.literal('')),
  /** Recruiter referral-link token (`?ref=`): credits the recruiter as the sourcer of a *new* candidate. */
  referral: z.string().trim().max(80).optional().or(z.literal('')),
  website: z.string().max(0).optional(), // honeypot
})
export type ResumeSubmissionInput = z.infer<typeof resumeSubmissionInput>

export const CONSENT_VERSION = '2026-12'
const UPDATE_TOKEN_DAYS = 90

/** Splits "React, Node.js; Postgres" into unique canonical skills (lower-case, trimmed). Original casing is kept alongside. */
export function parseSkills(text: string | undefined) {
  if (!text) return [] as { skill: string; original: string }[]
  const seen = new Set<string>()
  const out: { skill: string; original: string }[] = []
  for (const raw of text.split(/[,;\n|]+/)) {
    const original = raw.trim().replace(/\s+/g, ' ').slice(0, 80)
    const skill = original.toLowerCase()
    if (skill.length < 2 || seen.has(skill)) continue
    seen.add(skill)
    out.push({ skill, original })
    if (out.length >= 60) break
  }
  return out
}

// ---------------------------------------------------------------- signed update links (no account needed)
const tokenKey = (c: Config) => createHmac('sha256', `talent-update:${c.TOKEN_ENCRYPTION_KEY ?? c.SESSION_SECRET}`)
const sign = (c: Config, payload: string) => tokenKey(c).update(payload).digest('base64url').slice(0, 32)

export function makeUpdateToken(c: Config, candidateId: string, now = Date.now()) {
  const exp = Math.floor(now / 1000) + UPDATE_TOKEN_DAYS * 86_400
  const payload = `${candidateId}.${exp}`
  return `${payload}.${sign(c, payload)}`
}

export function verifyUpdateToken(c: Config, token: string, now = Date.now()) {
  const parts = token.split('.')
  if (parts.length !== 3) throw badRequest('This update link is not valid.')
  const [candidateId, expStr, sig] = parts
  const expected = sign(c, `${candidateId}.${expStr}`)
  if (sig.length !== expected.length || !timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) throw badRequest('This update link is not valid.')
  if (Number(expStr) * 1000 < now) throw badRequest('This update link has expired. Submit your CV again and we will link it to your existing record by email address.')
  if (!/^[0-9a-f-]{36}$/.test(candidateId)) throw badRequest('This update link is not valid.')
  return { candidateId }
}

/** Minimal prefill for the public form: never returns phone, CV or anything beyond what the link holder already typed. */
export async function describeUpdateToken(db: Queryable, c: Config, token: string) {
  const { candidateId } = verifyUpdateToken(c, token)
  const r = await db.query<{ full_name: string; email: string; reference: string | null; current_designation: string | null }>('SELECT full_name, email, reference, current_designation FROM candidates WHERE id = $1 AND merged_into IS NULL', [candidateId])
  if (!r.rows[0]) throw notFound('We could not find the record this link belongs to.')
  return { fullName: r.rows[0].full_name, email: r.rows[0].email, reference: r.rows[0].reference, currentDesignation: r.rows[0].current_designation }
}

// ---------------------------------------------------------------- profile fields supplied by the candidate
const FORM_FIELDS = ['current_designation', 'current_company', 'total_experience_years', 'preferred_location', 'notice_period', 'location', 'linkedin'] as const
type FormFieldRow = Record<(typeof FORM_FIELDS)[number], unknown> & { verified_fields: Record<string, unknown> }

/** Records every changed field in candidate_field_history (changed_by NULL = not an administrator). */
export async function recordFieldChanges(db: Queryable, candidateId: string, before: Record<string, unknown>, after: Record<string, unknown>, reason: string, changedBy: string | null = null) {
  for (const k of Object.keys(after)) {
    const a = before[k] ?? null
    const b = after[k] ?? null
    if (JSON.stringify(a) === JSON.stringify(b)) continue
    await db.query('INSERT INTO candidate_field_history (candidate_id, field, old_value, new_value, changed_by, reason) VALUES ($1,$2,$3,$4,$5,$6)', [candidateId, k, JSON.stringify(a), JSON.stringify(b), changedBy, reason])
  }
}

/** Candidate-supplied answers are authoritative for these fields unless a recruiter has verified the field. */
async function applyFormFields(db: Queryable, candidateId: string, input: ResumeSubmissionInput) {
  const before = (await db.query<FormFieldRow>(`SELECT ${FORM_FIELDS.join(', ')}, verified_fields FROM candidates WHERE id = $1`, [candidateId])).rows[0]
  const wanted: Record<string, unknown> = {
    current_designation: input.currentDesignation || null,
    current_company: input.currentCompany || null,
    total_experience_years: input.totalExperienceYears ?? null,
    preferred_location: input.preferredLocation || null,
    notice_period: input.noticePeriod || null,
    location: input.location || null,
    linkedin: input.linkedin || null,
  }
  const after: Record<string, unknown> = {}
  for (const k of FORM_FIELDS) {
    const v = wanted[k]
    if (v === null || v === '' || before.verified_fields?.[k]) continue // never clear a value, never override a verified one
    after[k] = v
  }
  if (Object.keys(after).length) {
    const keys = Object.keys(after)
    // provenance: form-supplied values are never overwritten by automated extraction (see processing.applyProfile)
    const provenance = Object.fromEntries(keys.map((k) => [k, { level: 'high', source: 'form' }]))
    await db.query(`UPDATE candidates SET field_confidence = field_confidence || $2::jsonb, ${keys.map((k, i) => `${k} = $${i + 3}`).join(', ')} WHERE id = $1`, [candidateId, JSON.stringify(provenance), ...keys.map((k) => after[k])])
    await recordFieldChanges(db, candidateId, before as unknown as Record<string, unknown>, after, 'candidate form')
  }
  const skills = parseSkills(input.skills || undefined)
  for (const s of skills) {
    await db.query(
      `INSERT INTO candidate_skills (candidate_id, skill, original, source, confidence) VALUES ($1,$2,$3,'form','high')
       ON CONFLICT (candidate_id, skill) DO UPDATE SET source = CASE WHEN candidate_skills.source = 'manual' THEN 'manual' ELSE 'form' END, confidence = 'high'`,
      [candidateId, s.skill, s.original],
    )
  }
  if (skills.length) await db.query(`UPDATE candidates SET skills = ARRAY(SELECT DISTINCT unnest(skills || $2::text[])) WHERE id = $1`, [candidateId, skills.map((s) => s.original)])
}

/** Flags a possible duplicate pair (idempotent; reasons accumulate). Never merges automatically. */
export async function flagDuplicate(db: Queryable, a: string, b: string, reason: 'checksum' | 'email' | 'phone' | 'linkedin') {
  if (a === b) return
  await db.query(
    `INSERT INTO candidate_duplicates (candidate_id, duplicate_id, reasons) VALUES ($1,$2,ARRAY[$3]::text[])
     ON CONFLICT (LEAST(candidate_id, duplicate_id), GREATEST(candidate_id, duplicate_id))
     DO UPDATE SET reasons = ARRAY(SELECT DISTINCT unnest(candidate_duplicates.reasons || EXCLUDED.reasons)), status = CASE WHEN candidate_duplicates.status = 'dismissed' THEN 'dismissed' ELSE candidate_duplicates.status END`,
    [a, b, reason],
  )
}

export async function detectDuplicates(db: Queryable, candidateId: string, digest: string | null) {
  if (digest) {
    const byFile = await db.query<{ candidate_id: string }>('SELECT DISTINCT candidate_id FROM resumes WHERE sha256 = $1 AND candidate_id <> $2', [digest, candidateId])
    for (const r of byFile.rows) await flagDuplicate(db, candidateId, r.candidate_id, 'checksum')
  }
  const byPhone = await db.query<{ id: string }>(`SELECT o.id FROM candidates c JOIN candidates o ON o.phone_normalized = c.phone_normalized AND o.id <> c.id WHERE c.id = $1 AND c.phone_normalized IS NOT NULL AND length(c.phone_normalized) >= 8 AND o.merged_into IS NULL`, [candidateId])
  for (const r of byPhone.rows) await flagDuplicate(db, candidateId, r.id, 'phone')
  const byLinkedin = await db.query<{ id: string }>(`SELECT o.id FROM candidates c JOIN candidates o ON lower(regexp_replace(o.linkedin, '/+$', '')) = lower(regexp_replace(c.linkedin, '/+$', '')) AND o.id <> c.id WHERE c.id = $1 AND c.linkedin IS NOT NULL AND length(c.linkedin) > 20 AND o.merged_into IS NULL`, [candidateId])
  for (const r of byLinkedin.rows) await flagDuplicate(db, candidateId, r.id, 'linkedin')
}

// ---------------------------------------------------------------- the intake transaction
export type SubmissionReceipt = { submissionId: string; reference: string; candidateId: string; candidateReference: string | null; resumeId: string; kind: 'resume' | 'update'; replay: boolean; staffUpload: boolean }
/** A staff member uploading a CV on a candidate's behalf (Talent → Upload CV). The recruiter becomes the sourcer of a new candidate. */
export type SubmissionActor = { id: string }

export async function submitResume(
  pool: Db,
  storage: ResumeStorage,
  config: Config,
  input: ResumeSubmissionInput & { resume: { buffer: Buffer; originalName: string }; ip: string | null; userAgent: string | null },
  actor?: SubmissionActor,
): Promise<SubmissionReceipt> {
  sniffResume(input.resume.buffer, input.resume.originalName) // fail fast, before any write
  const digest = sha256(input.resume.buffer)
  const email = input.email.toLowerCase()
  const update = input.updateToken ? verifyUpdateToken(config, input.updateToken) : null
  return withTransaction(pool, async (tx) => {
    if (input.clientKey) {
      const dup = await tx.query<{ id: string; reference: string; candidate_id: string; candidate_reference: string | null; resume_id: string; kind: 'resume' | 'update' }>(
        'SELECT s.id, s.reference, s.candidate_id, c.reference AS candidate_reference, s.resume_id, s.kind FROM candidate_submissions s JOIN candidates c ON c.id = s.candidate_id WHERE s.idempotency_key = $1',
        [`client:${input.clientKey}`],
      )
      const d = dup.rows[0]
      if (d) return { submissionId: d.id, reference: d.reference, candidateId: d.candidate_id, candidateReference: d.candidate_reference, resumeId: d.resume_id, kind: d.kind, replay: true, staffUpload: Boolean(actor) }
    }
    let candidateId: string
    if (update) {
      const c = await tx.query<{ id: string; email: string }>('SELECT id, email FROM candidates WHERE id = $1 AND merged_into IS NULL FOR UPDATE', [update.candidateId])
      if (!c.rows[0]) throw notFound('We could not find the record this link belongs to.')
      candidateId = c.rows[0].id
      if (c.rows[0].email !== email) {
        const taken = await tx.query('SELECT 1 FROM candidates WHERE email = $1 AND id <> $2', [email, candidateId])
        if (!taken.rows[0]) await tx.query('UPDATE candidates SET email = $2 WHERE id = $1', [candidateId, email])
      }
      await tx.query(`UPDATE candidates SET full_name = $2, phone = COALESCE(NULLIF($3, ''), phone) WHERE id = $1`, [candidateId, input.fullName, input.phone ?? ''])
    } else {
      // first touch: recruiter upload > referral link > public portal (only applied to a brand-new candidate)
      const referral = actor ? null : await resolveReferral(tx, input.referral || null)
      const attribution: FirstTouch = actor ? { channel: 'recruiter_upload', sourcedBy: actor.id } : referral ? { channel: 'referral', sourcedBy: referral.recruiter_id, referralLinkId: referral.id } : { channel: 'website' }
      const before = (await tx.query('SELECT 1 FROM candidates WHERE email = $1', [email])).rows.length > 0
      candidateId = await upsertCandidate(tx, { email, fullName: input.fullName, phone: input.phone || undefined, location: input.location || undefined, linkedin: input.linkedin || undefined, source: actor ? 'recruiter_upload' : referral ? 'referral' : 'talent_portal', attribution })
      if (referral && !before) await bumpReferralUse(tx, referral.id)
    }
    await applyFormFields(tx, candidateId, input)

    // the same file again (double submit, or re-sent via the update link): keep one copy and make it current
    const same = await tx.query<{ id: string }>('SELECT id FROM resumes WHERE candidate_id = $1 AND sha256 = $2 ORDER BY uploaded_at DESC LIMIT 1', [candidateId, digest])
    let resumeId: string
    if (same.rows[0]) {
      resumeId = same.rows[0].id
      await tx.query('UPDATE resumes SET is_current = (id = $2) WHERE candidate_id = $1', [candidateId, resumeId])
    } else {
      resumeId = (await storeResume(tx, storage, { candidateId, buffer: input.resume.buffer, originalName: input.resume.originalName })).id
    }

    const kind: 'resume' | 'update' = update ? 'update' : 'resume'
    const answers = { currentDesignation: input.currentDesignation || null, currentCompany: input.currentCompany || null, totalExperienceYears: input.totalExperienceYears ?? null, skills: parseSkills(input.skills || undefined).map((s) => s.original), preferredLocation: input.preferredLocation || null, noticePeriod: input.noticePeriod || null, location: input.location || null, linkedin: input.linkedin || null, message: input.message || null }
    const consent = { privacy: true, futureRoles: Boolean(input.consentFutureRoles), at: new Date().toISOString(), ip: input.ip, version: CONSENT_VERSION }
    const sub = await tx.query<{ id: string; reference: string }>(
      `INSERT INTO candidate_submissions (kind, candidate_id, resume_id, source, answers, consent, idempotency_key, storage_status, ip, user_agent)
       VALUES ($1,$2,$3,$9,$4,$5,$6,(SELECT storage_status FROM resumes WHERE id = $3),$7,$8) RETURNING id, reference`,
      [kind, candidateId, resumeId, JSON.stringify(answers), JSON.stringify(consent), input.clientKey ? `client:${input.clientKey}` : null, input.ip, input.userAgent?.slice(0, 300) ?? null, actor ? 'recruiter_upload' : 'website'],
    )
    await tx.query(`UPDATE candidates SET consent = consent || $2::jsonb, processing_status = 'queued', retention_until = now() + ($3 || ' days')::interval, archived_at = NULL WHERE id = $1`, [candidateId, JSON.stringify(consent), String(config.RESUME_RETENTION_DAYS)])
    await detectDuplicates(tx, candidateId, digest)
    const cand = await tx.query<{ reference: string | null }>('SELECT reference FROM candidates WHERE id = $1', [candidateId])
    await logActivity(tx, { actorType: 'candidate', actorId: candidateId, action: kind === 'update' ? 'talent.resume_updated' : 'talent.resume_submitted', entityType: 'candidate_submission', entityId: sub.rows[0].id, details: { reference: sub.rows[0].reference, resumeId, reusedFile: Boolean(same.rows[0]) }, ip: input.ip })
    await notify(tx, { type: 'talent', title: `${kind === 'update' ? 'Updated CV' : 'New CV'}: ${input.fullName}`, body: [input.currentDesignation, input.totalExperienceYears != null ? `${input.totalExperienceYears} yrs` : null, input.location].filter(Boolean).join(' · ') || 'Talent Data Bank submission', link: `/admin/talent/candidates/${candidateId}` })
    return { submissionId: sub.rows[0].id, reference: sub.rows[0].reference, candidateId, candidateReference: cand.rows[0].reference, resumeId, kind, replay: false, staffUpload: Boolean(actor) }
  })
}

/** After commit: confirmation email (with the signed update link), optional team alert, and the processing job. */
export async function onResumeSubmitted(db: Queryable, config: Config, receipt: SubmissionReceipt) {
  if (receipt.replay) return
  // a recruiter uploading on the candidate's behalf: no confirmation / update-link email to the candidate, no team alert; processing still runs
  if (receipt.staffUpload) {
    await enqueue(db, 'process_submission', { submissionId: receipt.submissionId }, { idempotencyKey: `process_submission:${receipt.submissionId}`, maxAttempts: 4 })
    return
  }
  const c = (await db.query<{ full_name: string; email: string; reference: string | null; current_designation: string | null; total_experience_years: string | null; location: string | null }>('SELECT full_name, email, reference, current_designation, total_experience_years, location FROM candidates WHERE id = $1', [receipt.candidateId])).rows[0]
  const origin = config.PUBLIC_ORIGIN ?? ''
  await queueEmail(db, {
    templateKey: receipt.kind === 'update' ? 'talent_resume_updated' : 'talent_resume_received',
    to: c.email,
    vars: { candidate_name: c.full_name, submission_reference: receipt.reference, candidate_reference: c.reference ?? receipt.candidateId, update_link: `${origin}/submit-resume?update=${encodeURIComponent(makeUpdateToken(config, receipt.candidateId))}`, company_name: config.COMPANY_NAME },
    relatedType: 'candidate_submission', relatedId: receipt.submissionId, idempotencyKey: `talent_received:${receipt.submissionId}`,
  })
  if (config.ADMIN_NOTIFY_EMAIL) {
    await queueEmail(db, {
      templateKey: 'talent_new_submission_admin', to: config.ADMIN_NOTIFY_EMAIL,
      vars: { candidate_name: c.full_name, candidate_reference: c.reference ?? receipt.candidateId, designation: c.current_designation ?? 'not given', experience: c.total_experience_years != null ? `${c.total_experience_years} years` : 'not given', location: c.location ?? 'not given', admin_link: `${origin}/admin/talent/candidates/${receipt.candidateId}` },
      relatedType: 'candidate_submission', relatedId: receipt.submissionId, idempotencyKey: `talent_admin:${receipt.submissionId}`,
    })
  }
  await enqueue(db, 'process_submission', { submissionId: receipt.submissionId }, { idempotencyKey: `process_submission:${receipt.submissionId}`, maxAttempts: 4 })
}

/**
 * Job applications also feed the Talent Data Bank: one `application` submission per application (idempotent), so the
 * CV goes through the same scan → extraction → profile → index pipeline and the candidate becomes searchable.
 * Consent basis: the application form's privacy statement.
 */
export async function ensureSubmissionForApplication(db: Queryable, config: Config, applicationId: string) {
  const a = await db.query<{ candidate_id: string; job_id: string; resume_id: string | null; ip: string | null }>(
    `SELECT a.candidate_id, a.job_id, (SELECT id FROM resumes WHERE application_id = a.id ORDER BY uploaded_at DESC LIMIT 1) AS resume_id, NULL::text AS ip FROM applications a WHERE a.id = $1`,
    [applicationId],
  )
  const row = a.rows[0]
  if (!row?.resume_id) return null
  const key = `application:${applicationId}`
  const ins = await db.query<{ id: string }>(
    `INSERT INTO candidate_submissions (kind, candidate_id, resume_id, job_id, application_id, source, idempotency_key, storage_status, consent)
     VALUES ('application',$1,$2,$3,$4,'website',$5,(SELECT storage_status FROM resumes WHERE id = $2),$6) ON CONFLICT (idempotency_key) DO NOTHING RETURNING id`,
    [row.candidate_id, row.resume_id, row.job_id, applicationId, key, JSON.stringify({ privacy: true, futureRoles: false, basis: 'job application', at: new Date().toISOString(), version: CONSENT_VERSION })],
  )
  const submissionId = ins.rows[0]?.id ?? (await db.query<{ id: string }>('SELECT id FROM candidate_submissions WHERE idempotency_key = $1', [key])).rows[0]?.id
  if (!submissionId) return null
  await db.query(
    `UPDATE candidates SET processing_status = CASE WHEN processing_status IN ('none','completed','needs_review','failed') THEN 'queued' ELSE processing_status END,
       consent = CASE WHEN consent = '{}'::jsonb THEN $2::jsonb ELSE consent END, retention_until = COALESCE(retention_until, now() + ($3 || ' days')::interval) WHERE id = $1`,
    [row.candidate_id, JSON.stringify({ privacy: true, futureRoles: false, basis: 'job application', at: new Date().toISOString(), version: CONSENT_VERSION }), String(config.RESUME_RETENTION_DAYS)],
  )
  await enqueue(db, 'process_submission', { submissionId }, { idempotencyKey: `process_submission:${submissionId}`, maxAttempts: 4 })
  return submissionId
}

/** Candidate-facing status: plain-language stage summary. Requires the matching email so references cannot be enumerated. */
export async function submissionStatusForCandidate(db: Queryable, reference: string, email: string) {
  const r = await db.query<{ reference: string; kind: string; created_at: Date; status: string; scan_status: string; storage_status: string; extraction_status: string; ai_status: string; index_status: string; processed_at: Date | null; candidate_reference: string | null }>(
    `SELECT s.reference, s.kind, s.created_at, s.status, s.scan_status, s.storage_status, s.extraction_status, s.ai_status, s.index_status, s.processed_at, c.reference AS candidate_reference
     FROM candidate_submissions s JOIN candidates c ON c.id = s.candidate_id WHERE s.reference = $1 AND c.email = $2`,
    [reference.trim().toUpperCase(), email.trim().toLowerCase()],
  )
  const s = r.rows[0]
  if (!s) throw notFound('No submission matches that reference and email address.')
  const stored = s.storage_status === 'stored'
  const readable = s.extraction_status === 'completed' || s.extraction_status === 'needs_ocr'
  return {
    reference: s.reference,
    candidateReference: s.candidate_reference,
    receivedAt: s.created_at,
    kind: s.kind,
    summary: s.scan_status === 'infected' ? 'The file failed our security scan and was not added. Please send a clean copy.' : s.status === 'processed' || s.status === 'needs_review' ? 'Your CV is in our talent database and visible to our consultants.' : s.status === 'failed' ? 'We received your CV; a consultant will review it manually.' : 'We received your CV and are adding it to our talent database.',
    steps: [
      { key: 'received', label: 'Received', done: true },
      { key: 'secured', label: 'Stored securely', done: stored, pending: !stored && s.storage_status !== 'upload_failed' },
      { key: 'read', label: 'Content read', done: readable, pending: s.extraction_status === 'pending' || s.extraction_status === 'running' },
      { key: 'profile', label: 'Profile prepared', done: s.ai_status === 'completed' || s.ai_status === 'heuristic', pending: s.ai_status === 'pending' || s.ai_status === 'running' },
      { key: 'searchable', label: 'Searchable by our consultants', done: s.index_status === 'completed', pending: s.index_status === 'pending' },
    ],
  }
}
