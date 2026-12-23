import { z } from 'zod'
import type { Config } from '../../config.js'
import type { Queryable } from '../../db/pool.js'
import { badRequest, notFound } from '../../lib/errors.js'
import { logActivity } from '../activity.js'
import { embeddingsConfigured } from '../embeddings.js'
import { aiConfigured, resolveAiProvider } from '../llm.js'
import { canonicalSkill } from './aiExtraction.js'
import { loadDriveConnection } from '../../storage/driveAuth.js'
import { ocrConfigured } from './ocr.js'
import { scannerConfigured } from './scan.js'
import { recordFieldChanges } from './submissions.js'

/**
 * Talent Data Bank read/write model for the admin module. Filters are a validated schema (also the target of the
 * natural-language search translator) and are compiled to parameterised SQL here — never raw SQL from a model.
 */
export const CANDIDATE_STATUSES = ['new', 'under_review', 'contacted', 'shortlisted', 'submitted_to_client', 'interview_scheduled', 'interview_completed', 'offer', 'hired', 'rejected', 'on_hold', 'archived'] as const
export type CandidateStatus = (typeof CANDIDATE_STATUSES)[number]
export const PROCESSING_STATUSES = ['none', 'queued', 'processing', 'completed', 'needs_review', 'failed'] as const

const strList = z.array(z.string().trim().min(1).max(80)).max(20)
export const candidateFilters = z.object({
  q: z.string().trim().max(200).optional(),
  /** every listed skill must be present (canonicalised) */
  skills: strList.optional(),
  /** at least one of these */
  anySkills: strList.optional(),
  minExperience: z.number().min(0).max(60).optional(),
  maxExperience: z.number().min(0).max(60).optional(),
  location: z.string().trim().max(120).optional(),
  country: z.string().trim().max(80).optional(),
  designation: z.string().trim().max(160).optional(),
  company: z.string().trim().max(160).optional(),
  industry: z.string().trim().max(80).optional(),
  education: z.string().trim().max(160).optional(),
  certification: z.string().trim().max(160).optional(),
  status: z.array(z.enum(CANDIDATE_STATUSES)).max(12).optional(),
  processingStatus: z.enum(PROCESSING_STATUSES).optional(),
  noticePeriod: z.array(z.string().trim().max(40)).max(6).optional(),
  tags: strList.optional(),
  poolId: z.string().uuid().optional(),
  assignedTo: z.string().uuid().optional(),
  source: z.string().trim().max(40).optional(),
  hasResume: z.boolean().optional(),
  needsReview: z.boolean().optional(),
  updatedSince: z.string().datetime().optional(),
  includeArchived: z.boolean().optional(),
  sort: z.enum(['updated', 'created', 'experience', 'name', 'relevance']).default('updated'),
  page: z.number().int().min(1).default(1),
  limit: z.number().int().min(1).max(100).default(25),
})
export type CandidateFilters = z.infer<typeof candidateFilters>

const esc = (s: string) => s.replace(/[\\%_]/g, (m) => `\\${m}`)

/** Compiles filters into a WHERE clause + params. Exported so natural-language search can show the user exactly what will run. */
export function compileFilters(f: CandidateFilters, startIndex = 1) {
  const where: string[] = ['c.merged_into IS NULL']
  const params: unknown[] = []
  const p = (v: unknown) => { params.push(v); return `$${params.length + startIndex - 1}` }
  if (!f.includeArchived && !(f.status ?? []).includes('archived')) where.push(`c.candidate_status <> 'archived'`)
  if (f.q) {
    const like = p(`%${esc(f.q)}%`)
    where.push(`(c.search_tsv @@ websearch_to_tsquery('english', ${p(f.q)}) OR c.full_name ILIKE ${like} OR c.email ILIKE ${like} OR c.reference ILIKE ${like})`)
  }
  if (f.skills?.length) { const arr = p(f.skills.map(canonicalSkill)); where.push(`(SELECT count(DISTINCT cs.skill) FROM candidate_skills cs WHERE cs.candidate_id = c.id AND cs.skill = ANY(${arr}::text[])) = cardinality(${arr}::text[])`) }
  if (f.anySkills?.length) where.push(`EXISTS (SELECT 1 FROM candidate_skills cs WHERE cs.candidate_id = c.id AND cs.skill = ANY(${p(f.anySkills.map(canonicalSkill))}::text[]))`)
  if (f.minExperience != null) where.push(`c.total_experience_years >= ${p(f.minExperience)}`)
  if (f.maxExperience != null) where.push(`c.total_experience_years <= ${p(f.maxExperience)}`)
  if (f.location) { const like = p(`%${esc(f.location)}%`); where.push(`(c.location ILIKE ${like} OR c.city ILIKE ${like} OR c.country ILIKE ${like} OR c.preferred_location ILIKE ${like})`) }
  if (f.country) where.push(`(c.country ILIKE ${p(`%${esc(f.country)}%`)} OR c.location ILIKE ${p(`%${esc(f.country)}%`)})`)
  if (f.designation) { const like = p(`%${esc(f.designation)}%`); where.push(`(c.current_designation ILIKE ${like} OR c.headline ILIKE ${like} OR EXISTS (SELECT 1 FROM candidate_experience ce WHERE ce.candidate_id = c.id AND ce.title ILIKE ${like}))`) }
  if (f.company) { const like = p(`%${esc(f.company)}%`); where.push(`(c.current_company ILIKE ${like} OR EXISTS (SELECT 1 FROM candidate_experience ce WHERE ce.candidate_id = c.id AND ce.company ILIKE ${like}))`) }
  if (f.industry) { const like = p(`%${esc(f.industry)}%`); where.push(`(EXISTS (SELECT 1 FROM unnest(c.industries) i WHERE i ILIKE ${like}) OR EXISTS (SELECT 1 FROM candidate_experience ce WHERE ce.candidate_id = c.id AND ce.industry ILIKE ${like}))`) }
  if (f.education) { const like = p(`%${esc(f.education)}%`); where.push(`EXISTS (SELECT 1 FROM candidate_education ed WHERE ed.candidate_id = c.id AND (ed.degree ILIKE ${like} OR ed.field ILIKE ${like} OR ed.institution ILIKE ${like}))`) }
  if (f.certification) where.push(`EXISTS (SELECT 1 FROM candidate_certifications cc WHERE cc.candidate_id = c.id AND cc.name ILIKE ${p(`%${esc(f.certification)}%`)})`)
  if (f.status?.length) where.push(`c.candidate_status = ANY(${p(f.status)}::text[])`)
  if (f.processingStatus) where.push(`c.processing_status = ${p(f.processingStatus)}`)
  if (f.needsReview) where.push(`(c.processing_status IN ('needs_review','failed') OR EXISTS (SELECT 1 FROM candidate_duplicates d WHERE d.status = 'pending' AND (d.candidate_id = c.id OR d.duplicate_id = c.id)))`)
  if (f.noticePeriod?.length) where.push(`c.notice_period = ANY(${p(f.noticePeriod)}::text[])`)
  if (f.tags?.length) where.push(`(SELECT count(*) FROM candidate_tags t WHERE t.candidate_id = c.id AND t.tag = ANY(${p(f.tags.map((t) => t.toLowerCase()))}::text[])) = ${f.tags.length}`)
  if (f.poolId) where.push(`EXISTS (SELECT 1 FROM talent_pool_members m WHERE m.candidate_id = c.id AND m.pool_id = ${p(f.poolId)})`)
  if (f.assignedTo) where.push(`c.assigned_recruiter_id = ${p(f.assignedTo)}`)
  if (f.source) where.push(`c.source = ${p(f.source)}`)
  if (f.hasResume === true) where.push(`EXISTS (SELECT 1 FROM resumes r WHERE r.candidate_id = c.id AND r.storage_status NOT IN ('deleted','missing'))`)
  if (f.hasResume === false) where.push(`NOT EXISTS (SELECT 1 FROM resumes r WHERE r.candidate_id = c.id AND r.storage_status NOT IN ('deleted','missing'))`)
  if (f.updatedSince) where.push(`c.updated_at >= ${p(f.updatedSince)}`)
  const whereParamCount = params.length
  const order = f.sort === 'name' ? 'c.full_name ASC' : f.sort === 'created' ? 'c.created_at DESC' : f.sort === 'experience' ? 'c.total_experience_years DESC NULLS LAST, c.updated_at DESC' : f.sort === 'relevance' && f.q ? `ts_rank(c.search_tsv, websearch_to_tsquery('english', ${p(f.q)})) DESC, c.updated_at DESC` : 'c.updated_at DESC'
  return { where: where.join(' AND '), params, whereParamCount, order }
}

export const candidateListSelect = `
  c.id, c.reference, c.full_name, c.email, c.phone, c.current_designation, c.current_company, c.total_experience_years, c.location, c.city, c.country, c.preferred_location, c.notice_period,
  c.candidate_status, c.processing_status, c.source, c.assigned_recruiter_id, (SELECT name FROM admin_users u WHERE u.id = c.assigned_recruiter_id) AS recruiter_name, c.created_at, c.updated_at, c.last_processed_at,
  (SELECT r.id FROM resumes r WHERE r.candidate_id = c.id AND r.is_current AND r.storage_status NOT IN ('deleted') ORDER BY r.uploaded_at DESC LIMIT 1) AS resume_id,
  (SELECT r.storage_status FROM resumes r WHERE r.candidate_id = c.id AND r.is_current ORDER BY r.uploaded_at DESC LIMIT 1) AS resume_storage_status,
  (SELECT array_agg(cs.original ORDER BY cs.source DESC, cs.skill) FROM (SELECT * FROM candidate_skills cs2 WHERE cs2.candidate_id = c.id LIMIT 8) cs) AS top_skills,
  (SELECT count(*) FROM candidate_skills cs WHERE cs.candidate_id = c.id)::int AS skill_count,
  (SELECT array_agg(t.tag ORDER BY t.tag) FROM candidate_tags t WHERE t.candidate_id = c.id) AS tags,
  (SELECT count(*) FROM applications a WHERE a.candidate_id = c.id)::int AS application_count,
  EXISTS (SELECT 1 FROM candidate_duplicates d WHERE d.status = 'pending' AND (d.candidate_id = c.id OR d.duplicate_id = c.id)) AS has_duplicates`

export async function listCandidates(db: Queryable, f: CandidateFilters) {
  const { where, params, whereParamCount, order } = compileFilters(f)
  // the ORDER BY may add a parameter (relevance rank); the count query must only receive the WHERE parameters
  const total = await db.query<{ n: string }>(`SELECT count(*)::text AS n FROM candidates c WHERE ${where}`, params.slice(0, whereParamCount))
  const rows = await db.query(`SELECT ${candidateListSelect} FROM candidates c WHERE ${where} ORDER BY ${order} LIMIT $${params.length + 1} OFFSET $${params.length + 2}`, [...params, f.limit, (f.page - 1) * f.limit])
  return { items: rows.rows, total: Number(total.rows[0].n), page: f.page, limit: f.limit }
}

export async function overview(db: Queryable, config: Config) {
  const totals = (await db.query<Record<string, string>>(
    `SELECT count(*) FILTER (WHERE merged_into IS NULL AND candidate_status <> 'archived')::text AS active,
            count(*) FILTER (WHERE merged_into IS NULL AND created_at >= now() - interval '7 days')::text AS new_7d,
            count(*) FILTER (WHERE merged_into IS NULL AND created_at >= now() - interval '30 days')::text AS new_30d,
            count(*) FILTER (WHERE merged_into IS NULL AND processing_status = 'completed')::text AS processed,
            count(*) FILTER (WHERE merged_into IS NULL AND processing_status = 'needs_review')::text AS needs_review,
            count(*) FILTER (WHERE merged_into IS NULL AND processing_status IN ('queued','processing'))::text AS processing,
            count(*) FILTER (WHERE merged_into IS NULL AND processing_status = 'failed')::text AS failed,
            count(*) FILTER (WHERE merged_into IS NULL AND EXISTS (SELECT 1 FROM resumes r WHERE r.candidate_id = candidates.id AND r.storage_status NOT IN ('deleted','missing')))::text AS with_resume,
            count(*) FILTER (WHERE merged_into IS NULL AND candidate_status = 'archived')::text AS archived
     FROM candidates`,
  )).rows[0]
  const byStatus = (await db.query<{ status: string; n: string }>(`SELECT candidate_status AS status, count(*)::text AS n FROM candidates WHERE merged_into IS NULL GROUP BY 1`)).rows
  const storage = (await db.query<{ status: string; n: string }>(`SELECT storage_status AS status, count(*)::text AS n FROM resumes GROUP BY 1`)).rows
  const subs = (await db.query<Record<string, string>>(`SELECT count(*) FILTER (WHERE created_at >= date_trunc('day', now()))::text AS today, count(*) FILTER (WHERE created_at >= now() - interval '7 days')::text AS week, count(*) FILTER (WHERE status IN ('accepted','processing'))::text AS in_progress, count(*) FILTER (WHERE status = 'needs_review')::text AS needs_review, count(*) FILTER (WHERE status = 'failed')::text AS failed FROM candidate_submissions`)).rows[0]
  const duplicates = Number((await db.query<{ n: string }>(`SELECT count(*)::text AS n FROM candidate_duplicates WHERE status = 'pending'`)).rows[0].n)
  const topSkills = (await db.query<{ skill: string; n: string }>(`SELECT skill, count(*)::text AS n FROM candidate_skills GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 15`)).rows.map((r) => ({ skill: r.skill, count: Number(r.n) }))
  const topLocations = (await db.query<{ loc: string; n: string }>(`SELECT coalesce(nullif(city, ''), nullif(location, ''), 'unknown') AS loc, count(*)::text AS n FROM candidates WHERE merged_into IS NULL GROUP BY 1 ORDER BY 2 DESC LIMIT 8`)).rows.map((r) => ({ location: r.loc, count: Number(r.n) }))
  const drive = await loadDriveConnection(db)
  const provider = resolveAiProvider(config)
  const n = (v: string | undefined) => Number(v ?? 0)
  return {
    totals: Object.fromEntries(Object.entries(totals).map(([k, v]) => [k, n(v)])),
    byStatus: Object.fromEntries(byStatus.map((r) => [r.status, Number(r.n)])),
    storage: Object.fromEntries(storage.map((r) => [r.status, Number(r.n)])),
    submissions: Object.fromEntries(Object.entries(subs).map(([k, v]) => [k, n(v)])),
    duplicatesPending: duplicates,
    topSkills, topLocations,
    capabilities: {
      ai: aiConfigured(config) ? { configured: true, label: provider.label, model: provider.model } : { configured: false },
      ocr: { configured: ocrConfigured(config), model: config.AI_VISION_MODEL ?? null },
      scanner: { configured: scannerConfigured(config) },
      embeddings: { configured: embeddingsConfigured(config), model: config.AI_EMBED_MODEL ?? null },
      storage: { provider: config.RESUME_STORAGE_PROVIDER, drive: drive ? { status: drive.status, account: drive.account_email } : null },
      worker: config.QUEUE_WORKER === 'true',
    },
  }
}

export async function listSubmissions(db: Queryable, f: { status?: string; kind?: string; limit: number; offset: number }) {
  const where: string[] = []
  const params: unknown[] = []
  if (f.status) { params.push(f.status); where.push(`s.status = $${params.length}`) }
  if (f.kind) { params.push(f.kind); where.push(`s.kind = $${params.length}`) }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : ''
  const total = await db.query<{ n: string }>(`SELECT count(*)::text AS n FROM candidate_submissions s ${w}`, params)
  const rows = await db.query(
    `SELECT s.id, s.reference, s.kind, s.source, s.status, s.scan_status, s.storage_status, s.extraction_status, s.ai_status, s.index_status, s.error, s.created_at, s.processed_at, s.answers,
            c.id AS candidate_id, c.reference AS candidate_reference, c.full_name, c.email, c.current_designation, c.total_experience_years, c.location, c.processing_status,
            j.title AS job_title, s.resume_id, r.storage_status AS resume_storage_status
     FROM candidate_submissions s JOIN candidates c ON c.id = s.candidate_id LEFT JOIN jobs j ON j.id = s.job_id LEFT JOIN resumes r ON r.id = s.resume_id
     ${w} ORDER BY s.created_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, f.limit, f.offset],
  )
  return { items: rows.rows, total: Number(total.rows[0].n) }
}

export async function getProfile(db: Queryable, id: string) {
  const c = (await db.query(`SELECT c.*, (SELECT name FROM admin_users u WHERE u.id = c.assigned_recruiter_id) AS recruiter_name, (SELECT full_name FROM candidates m WHERE m.id = c.merged_into) AS merged_into_name FROM candidates c WHERE c.id = $1`, [id])).rows[0] as Record<string, unknown> | undefined
  if (!c) throw notFound('Candidate not found')
  const [skills, experience, education, certifications, notes, tags, pools, resumes, submissions, events, statusHistory, fieldHistory, duplicates, extraction, applications, embedding] = await Promise.all([
    db.query('SELECT skill, original, kind, source, confidence FROM candidate_skills WHERE candidate_id = $1 ORDER BY source DESC, skill', [id]),
    db.query('SELECT id, position, title, company, location, industry, start_date, end_date, is_current, summary, evidence, source FROM candidate_experience WHERE candidate_id = $1 ORDER BY is_current DESC, start_date DESC NULLS LAST, position', [id]),
    db.query('SELECT id, institution, degree, field, year_start, year_end, source FROM candidate_education WHERE candidate_id = $1 ORDER BY year_end DESC NULLS LAST, position', [id]),
    db.query('SELECT id, name, issuer, year, source FROM candidate_certifications WHERE candidate_id = $1 ORDER BY year DESC NULLS LAST, name', [id]),
    db.query('SELECT n.id, n.body, n.created_at, u.name AS author FROM candidate_notes n LEFT JOIN admin_users u ON u.id = n.author_id WHERE n.candidate_id = $1 ORDER BY n.created_at DESC', [id]),
    db.query('SELECT tag FROM candidate_tags WHERE candidate_id = $1 ORDER BY tag', [id]),
    db.query('SELECT p.id, p.name FROM talent_pool_members m JOIN talent_pools p ON p.id = m.pool_id WHERE m.candidate_id = $1 ORDER BY p.name', [id]),
    db.query('SELECT id, version, is_current, original_filename, generated_filename, mime_type, size_bytes, sha256, storage_provider, storage_status, storage_error, external_file_id, external_parent_id, text_status, page_count, uploaded_at, stored_at, last_verified_at, application_id FROM resumes WHERE candidate_id = $1 ORDER BY version DESC', [id]),
    db.query('SELECT s.id, s.reference, s.kind, s.source, s.status, s.scan_status, s.storage_status, s.extraction_status, s.ai_status, s.index_status, s.error, s.created_at, s.processed_at, s.answers, s.consent, s.resume_id, j.title AS job_title FROM candidate_submissions s LEFT JOIN jobs j ON j.id = s.job_id WHERE s.candidate_id = $1 ORDER BY s.created_at DESC', [id]),
    db.query('SELECT id, submission_id, resume_id, stage, status, detail, model, version, duration_ms, created_at FROM processing_events WHERE candidate_id = $1 ORDER BY id DESC LIMIT 60', [id]),
    db.query('SELECT h.id, h.from_status, h.to_status, h.note, h.created_at, u.name AS changed_by FROM candidate_status_history h LEFT JOIN admin_users u ON u.id = h.changed_by WHERE h.candidate_id = $1 ORDER BY h.id DESC LIMIT 50', [id]),
    db.query('SELECT h.id, h.field, h.old_value, h.new_value, h.reason, h.created_at, u.name AS changed_by FROM candidate_field_history h LEFT JOIN admin_users u ON u.id = h.changed_by WHERE h.candidate_id = $1 ORDER BY h.id DESC LIMIT 40', [id]),
    db.query(`SELECT d.id, d.reasons, d.status, d.created_at, CASE WHEN d.candidate_id = $1 THEN d.duplicate_id ELSE d.candidate_id END AS other_id, o.full_name AS other_name, o.email AS other_email, o.reference AS other_reference FROM candidate_duplicates d JOIN candidates o ON o.id = CASE WHEN d.candidate_id = $1 THEN d.duplicate_id ELSE d.candidate_id END WHERE (d.candidate_id = $1 OR d.duplicate_id = $1) ORDER BY d.status = 'pending' DESC, d.created_at DESC`, [id]),
    db.query(`SELECT e.resume_id, e.status, e.extractor, e.structured_by, e.model, e.extraction_version, e.ocr_used, e.confidence, e.evidence, e.updated_at, length(e.raw_text) AS text_length FROM resume_extractions e JOIN resumes r ON r.id = e.resume_id WHERE r.candidate_id = $1 AND r.is_current LIMIT 1`, [id]),
    db.query('SELECT a.id, a.status, a.ai_status, a.ai_score, a.submitted_at, j.title AS job_title, j.id AS job_id FROM applications a JOIN jobs j ON j.id = a.job_id WHERE a.candidate_id = $1 ORDER BY a.submitted_at DESC', [id]),
    db.query(`SELECT e.model, e.created_at FROM embeddings e JOIN resumes r ON r.id = e.entity_id AND e.entity_type = 'resume' WHERE r.candidate_id = $1 AND r.is_current LIMIT 1`, [id]),
  ])
  return {
    candidate: c, skills: skills.rows, experience: experience.rows, education: education.rows, certifications: certifications.rows, notes: notes.rows, tags: tags.rows.map((t) => (t as { tag: string }).tag), pools: pools.rows,
    resumes: resumes.rows, submissions: submissions.rows, events: events.rows, statusHistory: statusHistory.rows, fieldHistory: fieldHistory.rows, duplicates: duplicates.rows, extraction: extraction.rows[0] ?? null, applications: applications.rows, embedding: embedding.rows[0] ?? null,
  }
}

export async function getResumeText(db: Queryable, candidateId: string, resumeId?: string) {
  const r = await db.query<{ raw_text: string; resume_id: string }>(
    `SELECT e.raw_text, e.resume_id FROM resume_extractions e JOIN resumes r ON r.id = e.resume_id WHERE r.candidate_id = $1 AND ($2::uuid IS NULL AND r.is_current OR r.id = $2::uuid) LIMIT 1`,
    [candidateId, resumeId ?? null],
  )
  if (!r.rows[0]) throw notFound('No extracted text for this CV yet')
  return r.rows[0]
}

const nullableStr = (max: number) => z.string().trim().max(max).nullable().optional()
export const candidateManualUpdate = z.object({
  full_name: z.string().trim().min(2).max(120).optional(),
  email: z.string().trim().email().max(200).optional(),
  phone: nullableStr(40),
  headline: nullableStr(160),
  location: nullableStr(120),
  city: nullableStr(80),
  country: nullableStr(80),
  current_designation: nullableStr(160),
  current_company: nullableStr(160),
  total_experience_years: z.number().min(0).max(70).nullable().optional(),
  preferred_location: nullableStr(160),
  notice_period: nullableStr(40),
  professional_summary: nullableStr(2000),
  linkedin: nullableStr(200),
  industries: z.array(z.string().trim().min(1).max(80)).max(15).optional(),
  languages: z.array(z.string().trim().min(1).max(40)).max(15).optional(),
  assigned_recruiter_id: z.string().uuid().nullable().optional(),
})
export type CandidateManualUpdate = z.infer<typeof candidateManualUpdate>
const VERIFIABLE = new Set(['phone', 'headline', 'location', 'city', 'country', 'current_designation', 'current_company', 'total_experience_years', 'preferred_location', 'notice_period', 'professional_summary', 'linkedin', 'industries', 'languages'])

/** Manual edit: every touched field is marked verified (never overwritten by reprocessing) and recorded in history. */
export async function updateCandidateManual(db: Queryable, id: string, patch: CandidateManualUpdate, adminId: string) {
  const before = (await db.query('SELECT * FROM candidates WHERE id = $1', [id])).rows[0] as Record<string, unknown> | undefined
  if (!before) throw notFound('Candidate not found')
  const keys = Object.keys(patch).filter((k) => patch[k as keyof CandidateManualUpdate] !== undefined)
  if (!keys.length) throw badRequest('Nothing to update')
  if (patch.email) {
    const clash = await db.query('SELECT id FROM candidates WHERE email = $1 AND id <> $2', [patch.email.toLowerCase(), id])
    if (clash.rows[0]) throw badRequest('Another candidate already uses that email address. Use the duplicates tool to merge them.')
  }
  const after: Record<string, unknown> = {}
  for (const k of keys) after[k] = k === 'email' ? patch.email!.toLowerCase() : patch[k as keyof CandidateManualUpdate]
  const verified = Object.fromEntries(keys.filter((k) => VERIFIABLE.has(k)).map((k) => [k, { by: adminId, at: new Date().toISOString() }]))
  const confidence = Object.fromEntries(keys.filter((k) => VERIFIABLE.has(k)).map((k) => [k, { level: 'high', source: 'manual' }]))
  await db.query(
    `UPDATE candidates SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')}, verified_fields = verified_fields || $${keys.length + 2}::jsonb, field_confidence = field_confidence || $${keys.length + 3}::jsonb WHERE id = $1`,
    [id, ...keys.map((k) => after[k]), JSON.stringify(verified), JSON.stringify(confidence)],
  )
  await recordFieldChanges(db, id, before, after, 'manual edit', adminId)
  await logActivity(db, { actorType: 'admin', actorId: adminId, action: 'talent.candidate_updated', entityType: 'candidate', entityId: id, details: { fields: keys } })
  return keys
}

/** Removes the verified flag so the next reprocessing may update the field again. */
export async function unverifyField(db: Queryable, id: string, field: string, adminId: string) {
  if (!VERIFIABLE.has(field)) throw badRequest('That field cannot be verified')
  await db.query(`UPDATE candidates SET verified_fields = verified_fields - $2 WHERE id = $1`, [id, field])
  await logActivity(db, { actorType: 'admin', actorId: adminId, action: 'talent.field_unverified', entityType: 'candidate', entityId: id, details: { field } })
}

export async function setCandidateStatus(db: Queryable, id: string, to: CandidateStatus, adminId: string, note?: string) {
  const cur = await db.query<{ candidate_status: CandidateStatus }>('SELECT candidate_status FROM candidates WHERE id = $1', [id])
  if (!cur.rows[0]) throw notFound('Candidate not found')
  const from = cur.rows[0].candidate_status
  if (from === to && !note) return { from, to }
  await db.query(`UPDATE candidates SET candidate_status = $2, status_changed_at = CASE WHEN candidate_status <> $2 THEN now() ELSE status_changed_at END, archived_at = CASE WHEN $2 = 'archived' THEN now() WHEN candidate_status = 'archived' THEN NULL ELSE archived_at END WHERE id = $1`, [id, to])
  await db.query('INSERT INTO candidate_status_history (candidate_id, from_status, to_status, changed_by, note) VALUES ($1,$2,$3,$4,$5)', [id, from, to, adminId, note ?? null])
  await logActivity(db, { actorType: 'admin', actorId: adminId, action: 'talent.status_changed', entityType: 'candidate', entityId: id, details: { from, to, note: note ?? null } })
  return { from, to }
}

export async function addNote(db: Queryable, id: string, adminId: string, body: string) {
  const r = await db.query<{ id: string; created_at: Date }>('INSERT INTO candidate_notes (candidate_id, author_id, body) VALUES ($1,$2,$3) RETURNING id, created_at', [id, adminId, body])
  await logActivity(db, { actorType: 'admin', actorId: adminId, action: 'talent.note_added', entityType: 'candidate', entityId: id })
  return r.rows[0]
}

export const normalizeTag = (t: string) => t.trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 40)
export async function addTag(db: Queryable, id: string, adminId: string, tag: string) {
  const t = normalizeTag(tag)
  if (t.length < 2) throw badRequest('Tag is too short')
  await db.query('INSERT INTO candidate_tags (candidate_id, tag, added_by) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [id, t, adminId])
  return t
}
export async function removeTag(db: Queryable, id: string, tag: string) {
  await db.query('DELETE FROM candidate_tags WHERE candidate_id = $1 AND tag = $2', [id, normalizeTag(tag)])
}

export async function listPools(db: Queryable) {
  return (await db.query('SELECT p.id, p.name, p.description, p.created_at, (SELECT count(*) FROM talent_pool_members m WHERE m.pool_id = p.id)::int AS members FROM talent_pools p ORDER BY p.name')).rows
}
export async function createPool(db: Queryable, adminId: string, name: string, description?: string) {
  const r = await db.query<{ id: string }>('INSERT INTO talent_pools (name, description, created_by) VALUES ($1,$2,$3) ON CONFLICT (name) DO UPDATE SET description = COALESCE(EXCLUDED.description, talent_pools.description) RETURNING id', [name.trim(), description ?? null, adminId])
  return r.rows[0].id
}
export async function setPoolMembership(db: Queryable, poolId: string, candidateId: string, adminId: string, member: boolean) {
  if (member) await db.query('INSERT INTO talent_pool_members (pool_id, candidate_id, added_by) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [poolId, candidateId, adminId])
  else await db.query('DELETE FROM talent_pool_members WHERE pool_id = $1 AND candidate_id = $2', [poolId, candidateId])
}

/** Options for the filter panel (distinct values actually present in the data). */
export async function filterOptions(db: Queryable) {
  const [notice, countries, tags, pools, recruiters, sources] = await Promise.all([
    db.query<{ v: string }>(`SELECT DISTINCT notice_period AS v FROM candidates WHERE notice_period IS NOT NULL ORDER BY 1`),
    db.query<{ v: string }>(`SELECT DISTINCT country AS v FROM candidates WHERE country IS NOT NULL ORDER BY 1 LIMIT 100`),
    db.query<{ v: string; n: string }>(`SELECT tag AS v, count(*)::text AS n FROM candidate_tags GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 100`),
    db.query<{ id: string; name: string }>(`SELECT id, name FROM talent_pools ORDER BY name`),
    db.query<{ id: string; name: string }>(`SELECT id, name FROM admin_users WHERE is_active ORDER BY name`),
    db.query<{ v: string }>(`SELECT DISTINCT source AS v FROM candidates WHERE source IS NOT NULL ORDER BY 1`),
  ])
  return { noticePeriods: notice.rows.map((r) => r.v), countries: countries.rows.map((r) => r.v), tags: tags.rows.map((r) => ({ tag: r.v, count: Number(r.n) })), pools: pools.rows, recruiters: recruiters.rows, sources: sources.rows.map((r) => r.v), statuses: CANDIDATE_STATUSES }
}
