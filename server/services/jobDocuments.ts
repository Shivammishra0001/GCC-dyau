import type { Config } from '../config.js'
import { withTransaction, type Db, type Queryable } from '../db/pool.js'
import { badRequest, conflict, notFound } from '../lib/errors.js'
import type { ResumeStorage } from '../storage/index.js'
import { sha256 } from '../storage/index.js'
import { logActivity } from './activity.js'
import { extractText } from './extraction.js'
import { extractionToJobInput, heuristicExtraction, JD_EXTRACTION_VERSION, jdExtractionSchema, modelExtraction, needsReview, type JdExtraction } from './jdExtraction.js'
import { createJob, getJob, updateJob, type JobInput } from './jobs.js'
import { categoryOptions, classifyJobCategory, lightModelConfigured } from './classify.js'
import { aiConfigured, resolveAiProvider } from './llm.js'
import { notify } from './notifications.js'
import { enqueue } from './queue.js'
import { sniffDocument } from './resumes.js'

/**
 * Uploaded job descriptions. The document and its extraction state live in job_documents; the job the admin
 * reviews and publishes lives in jobs. A model failure therefore never touches a job, and re-running extraction on a
 * document whose job already exists only refreshes the extraction — the admin applies it explicitly.
 *
 * Status sequence the UI mirrors 1:1: queued → extracting_text → analyzing → structuring → completed | failed.
 */
export const JD_MIME: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
}
export const sniffJobDocument = (buffer: Buffer, originalName: string) => sniffDocument(buffer, originalName, JD_MIME, 'The job description must be a PDF or DOCX file.')

const docCols = `d.id, d.job_id, d.original_filename, d.mime_type, d.size_bytes, d.sha256, d.text_extractor, d.extraction_status, d.extraction_provider, d.extraction_model, d.extraction_version, d.extraction_result, d.needs_review, d.ai_error, d.error, d.input_tokens, d.output_tokens, d.uploaded_by, d.completed_at, d.created_at, d.updated_at, length(d.raw_text) AS text_length`
export type JobDocumentRow = {
  id: string; job_id: string | null; original_filename: string; mime_type: string; size_bytes: number; sha256: string; text_extractor: string | null
  extraction_status: 'queued' | 'extracting_text' | 'analyzing' | 'structuring' | 'completed' | 'failed'; extraction_provider: string | null; extraction_model: string | null; extraction_version: string | null
  extraction_result: JdExtraction | null; needs_review: string[]; ai_error: string | null; error: string | null; input_tokens: number | null; output_tokens: number | null; uploaded_by: string | null; completed_at: string | null; created_at: string; updated_at: string; text_length: number | null
  job?: { id: string; slug: string; title: string; status: string } | null
}

export async function getJobDocument(db: Queryable, id: string): Promise<JobDocumentRow> {
  const r = await db.query(`SELECT ${docCols}, j.slug AS job_slug, j.title AS job_title, j.status AS job_status FROM job_documents d LEFT JOIN jobs j ON j.id = d.job_id WHERE d.id = $1`, [id])
  const row = r.rows[0]
  if (!row) throw notFound('Document not found')
  const { job_slug, job_title, job_status, ...doc } = row as JobDocumentRow & { job_slug: string | null; job_title: string | null; job_status: string | null }
  return { ...doc, job: doc.job_id ? { id: doc.job_id, slug: job_slug!, title: job_title!, status: job_status! } : null }
}

export async function listJobDocuments(db: Queryable, jobId: string) {
  const r = await db.query(`SELECT ${docCols} FROM job_documents d WHERE d.job_id = $1 ORDER BY d.created_at DESC`, [jobId])
  return r.rows as JobDocumentRow[]
}

export async function readJobDocument(db: Queryable, storage: ResumeStorage, id: string) {
  const r = await db.query<{ storage_key: string; mime_type: string; original_filename: string; size_bytes: number }>('SELECT storage_key, mime_type, original_filename, size_bytes FROM job_documents WHERE id = $1', [id])
  if (!r.rows[0]) throw notFound('Document not found')
  return { meta: r.rows[0], buffer: await storage.get(r.rows[0].storage_key, db) }
}

/**
 * Store the file privately, record it, queue extraction. The same bytes uploaded twice return 409 with the earlier
 * document (and its job) unless `force` is set, so an admin cannot create two drafts from one JD by accident.
 */
export async function uploadJobDocument(pool: Db, storage: ResumeStorage, config: Config, input: { buffer: Buffer; originalName: string; adminId: string; force?: boolean; jobId?: string | null }) {
  if (!input.buffer.length) throw badRequest('The uploaded file is empty.')
  if (input.buffer.length > config.JD_MAX_MB * 1024 * 1024) throw Object.assign(new Error('File too large'), { code: 'LIMIT_FILE_SIZE' })
  const { ext, mime } = sniffJobDocument(input.buffer, input.originalName)
  const hash = sha256(input.buffer)
  if (!input.force) {
    const dup = await pool.query<{ id: string; job_id: string | null; title: string | null; status: string | null }>(
      `SELECT d.id, d.job_id, j.title, j.status FROM job_documents d LEFT JOIN jobs j ON j.id = d.job_id WHERE d.sha256 = $1 AND (d.job_id IS NOT NULL OR d.extraction_status <> 'failed') ORDER BY d.created_at DESC LIMIT 1`, [hash])
    if (dup.rows[0]) throw Object.assign(conflict('This job description was already uploaded.'), { details: { documentId: dup.rows[0].id, jobId: dup.rows[0].job_id, jobTitle: dup.rows[0].title, jobStatus: dup.rows[0].status } })
  }
  if (input.jobId) {
    const job = await getJob(pool, input.jobId)
    if (!job) throw notFound('Job not found')
  }
  return withTransaction(pool, async (tx) => {
    const inserted = await tx.query<{ id: string }>(
      `INSERT INTO job_documents (job_id, original_filename, mime_type, size_bytes, sha256, storage_provider, storage_key, uploaded_by)
       VALUES ($1,$2,$3,$4,$5,'local',$6,$7) RETURNING id`,
      [input.jobId ?? null, input.originalName.slice(0, 200), mime, input.buffer.length, hash, `pending:${crypto.randomUUID()}`, input.adminId],
    )
    const id = inserted.rows[0].id
    const stored = await storage.put(input.buffer, ext, tx, id, 'job_document')
    await tx.query('UPDATE job_documents SET storage_provider = $2, storage_key = $3 WHERE id = $1', [id, stored.provider, stored.key])
    await enqueue(tx, 'extract_job_description', { documentId: id, requestedBy: input.adminId }, { idempotencyKey: `jd:${id}:1`, maxAttempts: 2 })
    await logActivity(tx, { actorType: 'admin', actorId: input.adminId, action: 'job_document.uploaded', entityType: 'job_document', entityId: id, details: { filename: input.originalName, size: input.buffer.length, jobId: input.jobId ?? null } })
    return getJobDocument(tx, id)
  })
}

/** Queue extraction again (after a failure, a model change, or to refresh the suggestions). Never modifies the job. */
export async function retryExtraction(pool: Db, id: string, adminId: string) {
  const doc = await getJobDocument(pool, id)
  if (['extracting_text', 'analyzing', 'structuring'].includes(doc.extraction_status)) throw conflict('Extraction is already running for this document.')
  const attempt = await pool.query<{ n: string }>(`SELECT count(*) AS n FROM background_jobs WHERE type = 'extract_job_description' AND payload->>'documentId' = $1`, [id])
  await pool.query(`UPDATE job_documents SET extraction_status = 'queued', error = NULL, ai_error = NULL WHERE id = $1`, [id])
  await enqueue(pool, 'extract_job_description', { documentId: id, requestedBy: adminId }, { idempotencyKey: `jd:${id}:${Number(attempt.rows[0].n) + 1}`, maxAttempts: 2 })
  await logActivity(pool, { actorType: 'admin', actorId: adminId, action: 'job_document.extraction_requested', entityType: 'job_document', entityId: id })
  return getJobDocument(pool, id)
}

const setStatus = (db: Queryable, id: string, status: JobDocumentRow['extraction_status']) => db.query('UPDATE job_documents SET extraction_status = $2 WHERE id = $1', [id, status])

/** Minimum characters before we trust a PDF had real text. Below this we treat it as scanned / image-only. */
const MIN_TEXT = 80

/**
 * Background worker entry. Idempotent: a document that already completed with a linked job is left alone unless it was
 * re-queued (status 'queued'). Model problems degrade to the rule-based extractor and are recorded in ai_error; only
 * document problems (corrupt, scanned, empty) produce a failed status.
 */
export async function extractJobDocument(pool: Db, config: Config, storage: ResumeStorage, documentId: string) {
  const doc = await getJobDocument(pool, documentId)
  if (doc.extraction_status === 'completed' && doc.job_id) return { skipped: 'already completed' }
  await setStatus(pool, documentId, 'extracting_text')
  let text = ''
  let extractor = 'none'
  try {
    const { buffer } = await readJobDocument(pool, storage, documentId)
    const r = await extractText(buffer, doc.mime_type)
    text = r.text; extractor = r.extractor
  } catch (e) {
    const msg = `Could not read the document: ${(e as Error).message.split('\n')[0].slice(0, 200).replace(/\.+$/, '')}. The file may be corrupted or password-protected.`
    await pool.query(`UPDATE job_documents SET extraction_status = 'failed', error = $2, text_extractor = $3 WHERE id = $1`, [documentId, msg, extractor])
    return { failed: msg }
  }
  if (text.replace(/\s+/g, '').length < MIN_TEXT) {
    const msg = doc.mime_type === 'application/pdf'
      ? 'No selectable text was found in this PDF. It looks like a scanned or image-only document; OCR is not configured on this server. Upload a text-based PDF or DOCX, or create the job manually.'
      : 'The document contains no readable text. Upload a document with the job description as text, or create the job manually.'
    await pool.query(`UPDATE job_documents SET extraction_status = 'failed', error = $2, raw_text = $3, text_extractor = $4 WHERE id = $1`, [documentId, msg, text, extractor])
    return { failed: msg }
  }
  await pool.query(`UPDATE job_documents SET raw_text = $2, text_extractor = $3, extraction_status = 'analyzing' WHERE id = $1`, [documentId, text, extractor])

  let result: JdExtraction
  let provider: string = 'heuristic'
  let model: string | null = null
  let usage = { input_tokens: 0, output_tokens: 0 }
  let aiError: string | null = null
  if (aiConfigured(config)) {
    const p = resolveAiProvider(config)
    try {
      const r = await modelExtraction(config, text)
      result = r.parsed; provider = p.kind; model = r.model; usage = r.usage
    } catch (e) {
      aiError = `${p.label}${p.model ? ` · ${p.model}` : ''}: ${(e as Error).message.slice(0, 600)}. Rule-based extraction shown instead — fix the model configuration and re-run extraction.`
      result = heuristicExtraction(text)
    }
  } else {
    result = heuristicExtraction(text)
  }
  await setStatus(pool, documentId, 'structuring')
  const validated = jdExtractionSchema.parse(result) // the heuristic path is validated too; the schema is the contract
  // small model: propose a category when the document names none (a suggestion the admin can take or ignore)
  if (!validated.job.category && lightModelConfigured(config) && validated.job.title) {
    try {
      const c = await classifyJobCategory(config, await categoryOptions(pool), { title: validated.job.title, summary: validated.job.summary, description: validated.job.description })
      if (c && !validated.suggestions.some((x) => x.field === 'job.category')) validated.suggestions.push({ field: 'job.category', value: c.category, reason: `classified by the light model (${c.model}), confidence ${c.confidence}` })
    } catch (e) { console.error('[classify]', (e as Error).message) }
  }
  const review = needsReview(validated)

  return withTransaction(pool, async (tx) => {
    const fresh = await getJobDocument(tx, documentId)
    let jobId = fresh.job_id
    let created = false
    if (!jobId) {
      // first successful extraction → one reviewable draft (never published by the system)
      const job = await createJob(tx, extractionToJobInput(validated), fresh.uploaded_by, { sourceDocumentId: documentId })
      jobId = job.id as string
      created = true
      await logActivity(tx, { actorType: 'system', actorId: null, action: 'job.draft_generated', entityType: 'job', entityId: jobId, details: { documentId, provider, model, needsReview: review } })
      await notify(tx, { type: 'job_document', title: `Job draft ready for review: ${job.title}`, body: review.length ? `${review.length} field(s) need checking before publishing.` : 'All fields extracted.', link: `/admin/jobs/${jobId}` })
    }
    await tx.query(
      `UPDATE job_documents SET job_id = $2, extraction_status = 'completed', extraction_provider = $3, extraction_model = $4, extraction_version = $5, extraction_result = $6, needs_review = $7, ai_error = $8, error = NULL, input_tokens = $9, output_tokens = $10, completed_at = now() WHERE id = $1`,
      [documentId, jobId, provider, model, JD_EXTRACTION_VERSION, JSON.stringify(validated), review, aiError, usage.input_tokens || null, usage.output_tokens || null],
    )
    return { jobId, created, provider, model, needsReview: review.length, aiError }
  })
}

/**
 * Explicitly copy the latest extraction onto the linked job. Admin-initiated only, and refused for a published job so a
 * re-run can never silently change what candidates see — pause it first, or edit the fields by hand.
 */
export async function applyExtractionToJob(pool: Db, documentId: string, adminId: string, fields?: (keyof JobInput)[]) {
  const doc = await getJobDocument(pool, documentId)
  if (!doc.job_id || !doc.extraction_result) throw conflict('Nothing to apply: the document has no completed extraction linked to a job.')
  const job = await getJob(pool, doc.job_id)
  if (!job) throw notFound('Job not found')
  if (job.status === 'published') throw conflict('This job is live. Pause it before applying a new extraction, or edit the fields by hand.')
  const next = extractionToJobInput(jdExtractionSchema.parse(doc.extraction_result))
  const current = jobFromRow(job)
  const merged: JobInput = fields?.length ? { ...current, ...Object.fromEntries(fields.map((f) => [f, next[f]])) } as JobInput : { ...next, assignedRecruiterId: current.assignedRecruiterId, scoringWeights: current.scoringWeights, aiScreeningEnabled: current.aiScreeningEnabled, sourceDocumentPublic: current.sourceDocumentPublic }
  const updated = await updateJob(pool, job.id, merged)
  await logActivity(pool, { actorType: 'admin', actorId: adminId, action: 'job.extraction_applied', entityType: 'job', entityId: job.id, details: { documentId, fields: fields ?? 'all' } })
  return updated
}

/** jobs row → JobInput (used when merging an extraction into an existing job). */
export function jobFromRow(j: Record<string, unknown>): JobInput {
  const n = (v: unknown) => (v == null ? null : Number(v))
  const arr = (v: unknown) => (Array.isArray(v) ? (v as string[]) : [])
  return {
    title: j.title as string, location: j.location as string, country: j.country as string, category: (j.category as string | null) ?? null, employmentType: j.employment_type as JobInput['employmentType'], salaryRange: (j.salary_range as string | null) ?? null, summary: (j.summary as string | null) ?? null, description: (j.description as string) ?? '', closesAt: j.closes_at ? new Date(j.closes_at as string).toISOString() : null,
    department: (j.department as string | null) ?? null, responsibilities: (j.responsibilities as string | null) ?? null, requiredSkills: arr(j.required_skills), preferredSkills: arr(j.preferred_skills), minExperienceYears: n(j.min_experience_years), vacancies: (j.vacancies as number) ?? 1, assignedRecruiterId: (j.assigned_recruiter_id as string | null) ?? null, scoringWeights: (j.scoring_weights as JobInput['scoringWeights']) ?? null, aiScreeningEnabled: (j.ai_screening_enabled as boolean) ?? true,
    companyName: (j.company_name as string | null) ?? null, companyDescription: (j.company_description as string | null) ?? null, companyWebsite: (j.company_website as string | null) ?? null, companyLocation: (j.company_location as string | null) ?? null, workMode: (j.work_mode as JobInput['workMode']) ?? null,
    salaryMin: n(j.salary_min), salaryMax: n(j.salary_max), salaryCurrency: (j.salary_currency as string | null) ?? null, salaryPeriod: (j.salary_period as JobInput['salaryPeriod']) ?? null, salaryNotes: (j.salary_notes as string | null) ?? null, maxExperienceYears: n(j.max_experience_years),
    education: arr(j.education), certifications: arr(j.certifications), languages: arr(j.languages), benefits: arr(j.benefits), technologies: arr(j.technologies), highlights: arr(j.highlights), urgent: Boolean(j.urgent), sourceDocumentPublic: Boolean(j.source_document_public),
  }
}
