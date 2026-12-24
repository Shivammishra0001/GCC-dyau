import { z } from 'zod'
import { expandCategory, foldCategoryCounts } from '../lib/jobCategories.js'
import type { Queryable } from '../db/pool.js'
import { conflict, notFound } from '../lib/errors.js'
import { slugify } from '../lib/ids.js'

const strList = (max: number, len: number) => z.array(z.string().trim().min(1).max(len)).max(max).default([])
export const jobInput = z.object({
  title: z.string().trim().min(3).max(160),
  location: z.string().trim().min(2).max(120),
  country: z.string().trim().min(2).max(80),
  category: z.string().trim().max(80).optional().nullable(),
  employmentType: z.enum(['permanent', 'contract', 'interim', 'executive', 'part_time', 'internship']).default('permanent'),
  salaryRange: z.string().trim().max(120).optional().nullable(),
  summary: z.string().trim().max(400).optional().nullable(),
  description: z.string().max(20000).default(''),
  closesAt: z.string().datetime().optional().nullable(),
  department: z.string().trim().max(120).optional().nullable(),
  responsibilities: z.string().max(20000).optional().nullable(),
  requiredSkills: strList(40, 60),
  preferredSkills: strList(40, 60),
  minExperienceYears: z.number().min(0).max(50).optional().nullable(),
  vacancies: z.number().int().min(1).max(999).default(1),
  assignedRecruiterId: z.string().uuid().optional().nullable(),
  clientId: z.string().uuid().optional().nullable(),
  projectId: z.string().uuid().optional().nullable(),
  scoringWeights: z.object({ mandatorySkills: z.number().min(0).max(1), experience: z.number().min(0).max(1), preferredSkills: z.number().min(0).max(1), projects: z.number().min(0).max(1), certifications: z.number().min(0).max(1) }).optional().nullable(),
  aiScreeningEnabled: z.boolean().default(true),
  // --- company, structured salary, requirements (populated by JD extraction or by hand) ---
  companyName: z.string().trim().max(160).optional().nullable(),
  companyDescription: z.string().trim().max(4000).optional().nullable(),
  companyWebsite: z.string().trim().max(300).optional().nullable(),
  companyLocation: z.string().trim().max(160).optional().nullable(),
  workMode: z.enum(['on_site', 'remote', 'hybrid']).optional().nullable(),
  salaryMin: z.number().min(0).max(1e12).optional().nullable(),
  salaryMax: z.number().min(0).max(1e12).optional().nullable(),
  salaryCurrency: z.string().trim().max(10).optional().nullable(),
  salaryPeriod: z.enum(['hourly', 'daily', 'weekly', 'monthly', 'yearly']).optional().nullable(),
  salaryNotes: z.string().trim().max(600).optional().nullable(),
  maxExperienceYears: z.number().min(0).max(50).optional().nullable(),
  education: strList(10, 200),
  certifications: strList(15, 120),
  languages: strList(10, 60),
  benefits: strList(20, 160),
  technologies: strList(40, 80),
  highlights: strList(8, 60),
  urgent: z.boolean().default(false),
  sourceDocumentPublic: z.boolean().default(false),
})
export type JobInput = z.infer<typeof jobInput>
export const jobStatuses = ['draft', 'published', 'paused', 'closed', 'archived'] as const
export type JobStatus = (typeof jobStatuses)[number]

const richCols = `company_name, company_description, company_website, company_location, work_mode, salary_min, salary_max, salary_currency, salary_period, salary_notes, max_experience_years, education, certifications, languages, benefits, technologies, highlights, urgent, source_document_public`
const cols = `id, slug, title, location, country, category, employment_type, salary_range, summary, description, status, published_at, closes_at, created_at, updated_at, department, responsibilities, required_skills, preferred_skills, min_experience_years, vacancies, assigned_recruiter_id, scoring_weights, ai_screening_enabled, source_document_id, reviewed_by, reviewed_at, client_id, project_id, ${richCols}`

export type AdminJobFilter = { status?: JobStatus; q?: string; extraction?: 'failed' | 'completed' | 'processing' | 'sourced'; limit: number; offset: number }
/** Admin list: paged, searchable, with application counts and the linked JD document's extraction state. */
export async function listJobsAdmin(db: Queryable, f: AdminJobFilter) {
  const params: unknown[] = []
  const where: string[] = []
  if (f.status) { params.push(f.status); where.push(`j.status = $${params.length}::job_status`) }
  if (f.q) { params.push(`%${f.q.toLowerCase()}%`); where.push(`(lower(j.title) LIKE $${params.length} OR lower(coalesce(j.company_name, '')) LIKE $${params.length} OR lower(j.location) LIKE $${params.length} OR lower(coalesce(j.category, '')) LIKE $${params.length})`) }
  if (f.extraction === 'failed') where.push(`d.extraction_status = 'failed'`)
  if (f.extraction === 'completed') where.push(`d.extraction_status = 'completed'`)
  if (f.extraction === 'processing') where.push(`d.extraction_status IN ('queued','extracting_text','analyzing','structuring')`)
  if (f.extraction === 'sourced') where.push(`j.source_document_id IS NOT NULL`)
  const w = where.length ? `WHERE ${where.join(' AND ')}` : ''
  const from = `FROM jobs j LEFT JOIN job_documents d ON d.id = j.source_document_id ${w}`
  const total = await db.query<{ count: string }>(`SELECT count(*) ${from}`, params)
  params.push(f.limit, f.offset)
  const rows = await db.query(
    `SELECT ${cols.split(', ').map((c) => `j.${c}`).join(', ')}, (SELECT count(*) FROM applications a WHERE a.job_id = j.id)::int AS application_count,
            d.extraction_status, d.extraction_provider, d.extraction_model, d.original_filename AS source_filename, d.needs_review
     ${from} ORDER BY j.updated_at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  )
  return { items: rows.rows, total: Number(total.rows[0].count) }
}

/** Public: only published jobs that have not passed their closing date. The private JD document is never part of this. */
const publicCols = `id, slug, title, location, country, category, employment_type, salary_range, summary, description, responsibilities, department, required_skills, preferred_skills, min_experience_years, vacancies, status, published_at, closes_at, created_at, updated_at, ${richCols}`
const LIVE = `status = 'published' AND (closes_at IS NULL OR closes_at > now())`
export type PublicJobFilter = { q?: string; country?: string; category?: string; page: number; limit: number }
/**
 * One query serves the default listing and search so both obey the same visibility rule. Newest publication first
 * (a re-published job gets a fresh published_at, see setJobStatus), stable tie-break on id. Facets come from the
 * whole live set so the filter dropdowns never depend on the current page.
 */
export async function listPublishedJobs(db: Queryable, f: PublicJobFilter) {
  const params: unknown[] = []
  const where = [LIVE]
  if (f.q) { params.push(`%${f.q.toLowerCase()}%`); where.push(`(lower(title) LIKE $${params.length} OR lower(location) LIKE $${params.length} OR lower(coalesce(company_name, '')) LIKE $${params.length} OR lower(coalesce(category, '')) LIKE $${params.length} OR EXISTS (SELECT 1 FROM unnest(required_skills) s WHERE lower(s) LIKE $${params.length}))`) }
  if (f.country) { params.push(f.country); where.push(`country = $${params.length}`) }
  // a category filter matches the canonical name and every stored alias of that sector (see lib/jobCategories)
  if (f.category) { params.push(expandCategory(f.category)); where.push(`lower(category) = ANY($${params.length}::text[])`) }
  const w = `WHERE ${where.join(' AND ')}`
  const [total, facets, categoryCounts] = await Promise.all([
    db.query<{ count: string }>(`SELECT count(*) FROM jobs ${w}`, params),
    db.query<{ countries: string[] | null; categories: string[] | null }>(`SELECT array_agg(DISTINCT country ORDER BY country) AS countries, array_agg(DISTINCT category ORDER BY category) FILTER (WHERE category IS NOT NULL) AS categories FROM jobs WHERE ${LIVE}`),
    // per-category counts over the whole live set (not the current filter); folded into the full canonical list below
    db.query<{ category: string; count: string }>(`SELECT category, count(*)::text AS count FROM jobs WHERE ${LIVE} AND category IS NOT NULL GROUP BY category ORDER BY category`),
  ])
  params.push(f.limit, (f.page - 1) * f.limit)
  const rows = await db.query(`SELECT ${publicCols} FROM jobs ${w} ORDER BY published_at DESC, id DESC LIMIT $${params.length - 1} OFFSET $${params.length}`, params)
  return { items: rows.rows, total: Number(total.rows[0].count), page: f.page, limit: f.limit, facets: { countries: facets.rows[0].countries ?? [], categories: facets.rows[0].categories ?? [], categoryCounts: foldCategoryCounts(categoryCounts.rows.map((r) => ({ category: r.category, count: Number(r.count) }))) } }
}

export async function getJob(db: Queryable, idOrSlug: string) {
  const r = await db.query(`SELECT ${cols} FROM jobs WHERE id::text = $1 OR slug = $1`, [idOrSlug])
  return r.rows[0]
}

export async function getPublishedJob(db: Queryable, idOrSlug: string) {
  const r = await db.query(`SELECT ${publicCols} FROM jobs WHERE (id::text = $1 OR slug = $1) AND ${LIVE}`, [idOrSlug])
  return r.rows[0]
}

async function uniqueSlug(db: Queryable, title: string, excludeId?: string) {
  const base = slugify(title) || 'role'
  for (let i = 0; i < 50; i++) {
    const candidate = i === 0 ? base : `${base}-${i + 1}`
    const r = await db.query('SELECT 1 FROM jobs WHERE slug = $1 AND ($2::uuid IS NULL OR id <> $2)', [candidate, excludeId ?? null])
    if (!r.rows.length) return candidate
  }
  throw conflict('Could not derive a unique slug')
}

/** Column ← input pairs shared by create and update so the two can never drift apart. */
const writable = (i: JobInput): [string, unknown][] => [
  ['title', i.title], ['location', i.location], ['country', i.country], ['category', i.category ?? null], ['employment_type', i.employmentType], ['salary_range', i.salaryRange ?? null], ['summary', i.summary ?? null], ['description', i.description], ['closes_at', i.closesAt ?? null],
  ['department', i.department ?? null], ['responsibilities', i.responsibilities ?? null], ['required_skills', i.requiredSkills], ['preferred_skills', i.preferredSkills], ['min_experience_years', i.minExperienceYears ?? null], ['vacancies', i.vacancies], ['assigned_recruiter_id', i.assignedRecruiterId ?? null], ['client_id', i.clientId ?? null], ['project_id', i.projectId ?? null], ['scoring_weights', i.scoringWeights ? JSON.stringify(i.scoringWeights) : null], ['ai_screening_enabled', i.aiScreeningEnabled],
  ['company_name', i.companyName ?? null], ['company_description', i.companyDescription ?? null], ['company_website', i.companyWebsite ?? null], ['company_location', i.companyLocation ?? null], ['work_mode', i.workMode ?? null],
  ['salary_min', i.salaryMin ?? null], ['salary_max', i.salaryMax ?? null], ['salary_currency', i.salaryCurrency ? i.salaryCurrency.toUpperCase() : null], ['salary_period', i.salaryPeriod ?? null], ['salary_notes', i.salaryNotes ?? null], ['max_experience_years', i.maxExperienceYears ?? null],
  ['education', i.education], ['certifications', i.certifications], ['languages', i.languages], ['benefits', i.benefits], ['technologies', i.technologies], ['highlights', i.highlights], ['urgent', i.urgent], ['source_document_public', i.sourceDocumentPublic],
]

export async function createJob(db: Queryable, input: JobInput, adminId: string | null, extra: { sourceDocumentId?: string | null } = {}) {
  const slug = await uniqueSlug(db, input.title)
  const pairs: [string, unknown][] = [['slug', slug], ['created_by', adminId], ['source_document_id', extra.sourceDocumentId ?? null], ...writable(input)]
  const r = await db.query(
    `INSERT INTO jobs (${pairs.map(([c]) => c).join(', ')}) VALUES (${pairs.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING ${cols}`,
    pairs.map(([, v]) => v),
  )
  return r.rows[0]
}

export async function updateJob(db: Queryable, id: string, input: JobInput) {
  const existing = await getJob(db, id)
  if (!existing) throw notFound('Job not found')
  // the public URL is preserved unless the title changes
  const slug = existing.title === input.title ? existing.slug : await uniqueSlug(db, input.title, id)
  const pairs: [string, unknown][] = [['slug', slug], ...writable(input)]
  const r = await db.query(
    `UPDATE jobs SET ${pairs.map(([c], i) => `${c} = $${i + 2}`).join(', ')}, requirements_json = NULL WHERE id = $1 RETURNING ${cols}`,
    [id, ...pairs.map(([, v]) => v)],
  )
  return r.rows[0]
}

const allowed: Record<JobStatus, JobStatus[]> = {
  draft: ['published', 'archived'],
  published: ['paused', 'closed', 'archived'],
  paused: ['published', 'closed', 'archived'],
  closed: ['published', 'archived'],
  archived: ['draft'],
}

/**
 * Status transitions. Idempotent: asking for the status a job already has returns it unchanged (safe to retry a publish).
 * Every move into 'published' stamps published_at = now(): a re-published job is "newly published" for the newest-first
 * public listing. (Before this, a re-published job kept its old date and sorted below the first page — the root cause of
 * "the job only shows up when I search".) The slug, and therefore the public URL, never changes here.
 */
export async function setJobStatus(db: Queryable, id: string, status: JobStatus, adminId?: string | null) {
  const existing = await getJob(db, id)
  if (!existing) throw notFound('Job not found')
  if (existing.status === status) return existing
  if (!allowed[existing.status as JobStatus].includes(status)) throw conflict(`Cannot move a ${existing.status} job to ${status}`)
  const r = await db.query(
    `UPDATE jobs SET status = $2::job_status,
       published_at = CASE WHEN $2::job_status = 'published' THEN now() ELSE published_at END,
       reviewed_by = CASE WHEN $2::job_status = 'published' THEN coalesce($3::uuid, reviewed_by) ELSE reviewed_by END,
       reviewed_at = CASE WHEN $2::job_status = 'published' THEN now() ELSE reviewed_at END
     WHERE id = $1 RETURNING ${cols}`,
    [id, status, adminId ?? null],
  )
  return r.rows[0]
}

/** "Duplicate as a new draft": same content, new slug, no applications, no publication state. The source document link is not copied. */
export async function duplicateJob(db: Queryable, id: string, adminId: string) {
  const src = await getJob(db, id)
  if (!src) throw notFound('Job not found')
  const input: JobInput = {
    title: `Copy of ${src.title}`.slice(0, 160), location: src.location, country: src.country, category: src.category, employmentType: src.employment_type, salaryRange: src.salary_range, summary: src.summary, description: src.description, closesAt: null,
    department: src.department, responsibilities: src.responsibilities, requiredSkills: src.required_skills ?? [], preferredSkills: src.preferred_skills ?? [], minExperienceYears: src.min_experience_years == null ? null : Number(src.min_experience_years), vacancies: src.vacancies ?? 1, assignedRecruiterId: src.assigned_recruiter_id, scoringWeights: src.scoring_weights, aiScreeningEnabled: src.ai_screening_enabled,
    companyName: src.company_name, companyDescription: src.company_description, companyWebsite: src.company_website, companyLocation: src.company_location, workMode: src.work_mode, salaryMin: src.salary_min == null ? null : Number(src.salary_min), salaryMax: src.salary_max == null ? null : Number(src.salary_max), salaryCurrency: src.salary_currency, salaryPeriod: src.salary_period, salaryNotes: src.salary_notes, maxExperienceYears: src.max_experience_years == null ? null : Number(src.max_experience_years),
    education: src.education ?? [], certifications: src.certifications ?? [], languages: src.languages ?? [], benefits: src.benefits ?? [], technologies: src.technologies ?? [], highlights: src.highlights ?? [], urgent: src.urgent ?? false, sourceDocumentPublic: false,
  }
  return createJob(db, input, adminId)
}

export async function deleteJob(db: Queryable, id: string) {
  const apps = await db.query<{ count: string }>('SELECT count(*) FROM applications WHERE job_id = $1', [id])
  if (Number(apps.rows[0].count) > 0) throw conflict('This job has applications. Archive it instead of deleting.')
  const r = await db.query('DELETE FROM jobs WHERE id = $1', [id])
  if (!r.rowCount) throw notFound('Job not found')
}
