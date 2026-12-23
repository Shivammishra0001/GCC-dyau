import type { Config } from '../../config.js'
import type { Db, Queryable } from '../../db/pool.js'
import type { ResumeStorage } from '../../storage/index.js'
import { logActivity } from '../activity.js'
import { embeddingsConfigured, resumeEmbeddingText, upsertEmbedding } from '../embeddings.js'
import { extractText, getExtraction, heuristicStructure, saveExtraction } from '../extraction.js'
import { aiConfigured } from '../llm.js'
import { notify } from '../notifications.js'
import { enqueue } from '../queue.js'
import { EXTRACTION_VERSION, extractWithAi, fromHeuristic, normalizeExtraction, toLegacyStructured, type Level, type NormalizedProfile } from './aiExtraction.js'
import { looksScanned, ocrConfigured, ocrImages, pdfPageCount, renderPdfPages } from './ocr.js'
import { scanBuffer } from './scan.js'
import { detectDuplicates, flagDuplicate, recordFieldChanges } from './submissions.js'

/**
 * Background pipeline for one submission: scan → (storage, handled by upload_resume) → text / OCR → AI extraction →
 * normalise → profile → index → complete. Every stage writes its own status on candidate_submissions and a row in
 * processing_events, so a failure in one stage never hides the others and a recruiter can see exactly where a CV is.
 * Idempotent: re-running overwrites extraction results and re-applies the profile without duplicating rows.
 * The AI never decides anything here: it transcribes; the code validates, normalises and records provenance.
 */
type SubmissionRow = {
  id: string; kind: string; candidate_id: string; resume_id: string | null; status: string; scan_status: string; storage_status: string
  extraction_status: string; ai_status: string; index_status: string
  storage_key: string | null; staging_key: string | null; mime_type: string | null; sha256: string | null; resume_storage_status: string | null
}
type Ids = { submissionId: string; resumeId: string | null; candidateId: string }

async function event(db: Queryable, ids: Ids, stage: string, status: 'started' | 'completed' | 'failed' | 'skipped', detail: string | null, startedAt?: number, model?: string | null) {
  await db.query('INSERT INTO processing_events (submission_id, resume_id, candidate_id, stage, status, detail, model, version, duration_ms) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)', [ids.submissionId, ids.resumeId, ids.candidateId, stage, status, detail?.slice(0, 500) ?? null, model ?? null, EXTRACTION_VERSION, startedAt ? Date.now() - startedAt : null])
}

async function patchSubmission(db: Queryable, id: string, patch: Record<string, unknown>) {
  const keys = Object.keys(patch)
  if (!keys.length) return
  await db.query(`UPDATE candidate_submissions SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1`, [id, ...keys.map((k) => patch[k])])
}

async function loadSubmission(db: Queryable, id: string) {
  const r = await db.query<SubmissionRow>(
    `SELECT s.id, s.kind, s.candidate_id, s.resume_id, s.status, s.scan_status, s.storage_status, s.extraction_status, s.ai_status, s.index_status,
            r.storage_key, r.staging_key, r.mime_type, r.sha256, r.storage_status AS resume_storage_status
     FROM candidate_submissions s LEFT JOIN resumes r ON r.id = s.resume_id WHERE s.id = $1`,
    [id],
  )
  return r.rows[0] ?? null
}

/** Reads the CV bytes wherever they currently are (staging or the primary provider); retries once if the upload job moved them meanwhile. */
async function readBytes(db: Queryable, storage: ResumeStorage, resumeId: string) {
  const key = async () => (await db.query<{ storage_key: string; staging_key: string | null }>('SELECT storage_key, staging_key FROM resumes WHERE id = $1', [resumeId])).rows[0]
  const first = await key()
  if (!first) throw new Error('resume row missing')
  try {
    return await storage.get(first.storage_key, db)
  } catch (e) {
    const again = await key()
    if (again && again.storage_key !== first.storage_key) return storage.get(again.storage_key, db)
    if (again?.staging_key && again.staging_key !== first.storage_key) return storage.get(again.staging_key, db)
    throw e
  }
}

const confidenceKey: Record<string, string> = { current_designation: 'currentDesignation', current_company: 'currentCompany', total_experience_years: 'totalExperienceYears' }

/** Writes the normalised profile onto the master record and its sub-tables, honouring verified / form / manual provenance. */
export async function applyProfile(db: Queryable, candidateId: string, n: NormalizedProfile) {
  type Row = Record<string, unknown> & { verified_fields: Record<string, unknown>; field_confidence: Record<string, { level: Level; source: string }> }
  const row = (await db.query<Row>('SELECT current_designation, current_company, total_experience_years, city, country, location, professional_summary, industries, languages, linkedin, notice_period, preferred_location, verified_fields, field_confidence FROM candidates WHERE id = $1', [candidateId])).rows[0]
  if (!row) return
  const fc = { ...(row.field_confidence ?? {}) }
  const proposed: Record<string, unknown> = {
    current_designation: n.currentDesignation, current_company: n.currentCompany, total_experience_years: n.totalExperienceYears, city: n.city, country: n.country, location: n.location,
    professional_summary: n.professionalSummary, industries: n.industries.length ? n.industries : null, languages: n.languages.length ? n.languages : null, linkedin: n.linkedin, notice_period: n.noticePeriod, preferred_location: n.preferredLocation,
  }
  const after: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(proposed)) {
    if (v == null) continue
    if (row.verified_fields?.[k]) continue
    const src = fc[k]?.source
    if (src === 'form' || src === 'manual') continue
    const level = n.confidence[confidenceKey[k] ?? k] ?? (n.source === 'ai' ? 'medium' : 'low')
    fc[k] = { level, source: n.source }
    if (JSON.stringify(row[k] ?? null) !== JSON.stringify(v)) after[k] = v
  }
  const keys = Object.keys(after)
  await db.query(`UPDATE candidates SET field_confidence = $2${keys.map((k, i) => `, ${k} = $${i + 3}`).join('')} WHERE id = $1`, [candidateId, JSON.stringify(fc), ...keys.map((k) => after[k])])
  await recordFieldChanges(db, candidateId, row, after, `${n.source} extraction`)

  await db.query(`DELETE FROM candidate_experience WHERE candidate_id = $1 AND source = 'extracted'`, [candidateId])
  for (const e of n.experience) {
    await db.query('INSERT INTO candidate_experience (candidate_id, position, title, title_normalized, company, company_normalized, location, start_date, end_date, is_current, summary, evidence, source) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,\'extracted\')', [candidateId, e.position, e.title, e.titleNormalized, e.company, e.companyNormalized, e.location, e.startDate, e.endDate, e.isCurrent, e.summary, e.evidence])
  }
  await db.query(`DELETE FROM candidate_education WHERE candidate_id = $1 AND source = 'extracted'`, [candidateId])
  for (const e of n.education) await db.query('INSERT INTO candidate_education (candidate_id, position, institution, degree, field, year_start, year_end) VALUES ($1,$2,$3,$4,$5,$6,$7)', [candidateId, e.position, e.institution, e.degree, e.field, e.yearStart, e.yearEnd])
  await db.query(`DELETE FROM candidate_certifications WHERE candidate_id = $1 AND source = 'extracted'`, [candidateId])
  for (const c of n.certifications) await db.query('INSERT INTO candidate_certifications (candidate_id, name, issuer, year) VALUES ($1,$2,$3,$4)', [candidateId, c.name, c.issuer, c.year])

  const keep = n.skills.map((s) => s.skill)
  await db.query(`DELETE FROM candidate_skills WHERE candidate_id = $1 AND source = 'extracted' AND NOT (skill = ANY($2::text[]))`, [candidateId, keep])
  for (const s of n.skills) {
    await db.query(
      `INSERT INTO candidate_skills (candidate_id, skill, original, kind, source, confidence) VALUES ($1,$2,$3,$4,'extracted',$5)
       ON CONFLICT (candidate_id, skill) DO UPDATE SET original = EXCLUDED.original, kind = EXCLUDED.kind, confidence = EXCLUDED.confidence WHERE candidate_skills.source = 'extracted'`,
      [candidateId, s.skill, s.original, s.kind, n.confidence.skills ?? (n.source === 'ai' ? 'medium' : 'low')],
    )
  }
  // legacy array stays in sync for the existing screening / sourcing code and for the search vector
  await db.query('UPDATE candidates SET skills = ARRAY(SELECT original FROM candidate_skills WHERE candidate_id = $1 ORDER BY skill) WHERE id = $1', [candidateId])
}

const textStatusFor = (textStatus: string) => (textStatus === 'completed' || textStatus === 'ocr_completed' ? 'completed' : textStatus === 'needs_ocr' ? 'needs_ocr' : textStatus === 'unsupported' || textStatus === 'password_protected' ? 'unsupported' : 'failed')

export async function processSubmission(pool: Db, config: Config, storage: ResumeStorage, submissionId: string, opts: { force?: boolean; requestedBy?: string | null } = {}, fetchImpl: typeof fetch = fetch) {
  const sub = await loadSubmission(pool, submissionId)
  if (!sub) return { skipped: 'submission no longer exists' }
  const ids: Ids = { submissionId, resumeId: sub.resume_id, candidateId: sub.candidate_id }
  if (!sub.resume_id) {
    await patchSubmission(pool, submissionId, { status: 'failed', error: 'No CV attached', processed_at: new Date() })
    return { skipped: 'no resume' }
  }
  const resumeId = sub.resume_id
  await patchSubmission(pool, submissionId, { status: 'processing', error: null })
  await pool.query(`UPDATE candidates SET processing_status = 'processing' WHERE id = $1`, [sub.candidate_id])
  const notes: string[] = []
  try {
    // ---- 1. virus scan (file bytes needed only when a scanner is configured or when text must be extracted) ----
    let buffer: Buffer | null = null
    if (sub.scan_status === 'pending' || opts.force) {
      const t = Date.now()
      buffer = await readBytes(pool, storage, resumeId)
      const scan = await scanBuffer(config, buffer)
      await patchSubmission(pool, submissionId, { scan_status: scan.status })
      await event(pool, ids, 'scan', scan.status === 'infected' || scan.status === 'failed' ? 'failed' : scan.status === 'skipped' ? 'skipped' : 'completed', scan.detail, t)
      if (scan.status === 'infected') {
        await storage.remove(sub.storage_key!, pool).catch(() => {})
        if (sub.staging_key && sub.staging_key !== sub.storage_key) await storage.remove(sub.staging_key, pool).catch(() => {})
        await pool.query(`UPDATE resumes SET storage_status = 'deleted', storage_error = $2, text_status = 'unsupported', staging_key = NULL WHERE id = $1`, [resumeId, `Removed: malware detected (${scan.detail})`])
        await patchSubmission(pool, submissionId, { storage_status: 'deleted', status: 'failed', error: `Malware detected: ${scan.detail}`, processed_at: new Date() })
        await pool.query(`UPDATE candidates SET processing_status = 'failed' WHERE id = $1`, [sub.candidate_id])
        await notify(pool, { type: 'talent', title: 'CV rejected by virus scan', body: `${scan.detail} — submission ${submissionId}`, link: `/admin/talent/candidates/${sub.candidate_id}` })
        await logActivity(pool, { actorType: 'system', action: 'talent.submission_quarantined', entityType: 'candidate_submission', entityId: submissionId, details: { signature: scan.detail } })
        return { quarantined: scan.detail }
      }
      if (scan.status === 'failed') notes.push(`scan failed: ${scan.detail}`)
    }
    // ---- 2. storage: owned by the upload_resume job; mirror its state ----
    await patchSubmission(pool, submissionId, { storage_status: sub.resume_storage_status ?? sub.storage_status })

    // ---- 3. text (reuse a completed extraction unless forced) ----
    const tText = Date.now()
    const existing = opts.force ? undefined : await getExtraction(pool, resumeId)
    let text = ''
    let extractor = 'none'
    let ocrUsed = false
    let pageCount: number | null = null
    let textStatus: string
    const mime = sub.mime_type ?? ''
    if (existing?.status === 'completed' && existing.raw_text?.trim()) {
      text = existing.raw_text
      extractor = existing.extractor
      textStatus = 'completed'
      const r = await pool.query<{ page_count: number | null; text_status: string }>('SELECT page_count, text_status FROM resumes WHERE id = $1', [resumeId])
      pageCount = r.rows[0]?.page_count ?? null
      if (r.rows[0]?.text_status === 'ocr_completed') { textStatus = 'ocr_completed'; ocrUsed = true }
    } else {
      buffer ??= await readBytes(pool, storage, resumeId)
      if (mime === 'application/pdf') pageCount = await pdfPageCount(buffer)
      try {
        const ex = await extractText(buffer, mime)
        text = ex.text
        extractor = ex.extractor
        if (mime === 'application/pdf' && looksScanned(text, pageCount)) {
          if (ocrConfigured(config)) {
            const { pages } = await renderPdfPages(buffer)
            const o = await ocrImages(config, pages, fetchImpl)
            if (o.text.trim().length > text.trim().length) { text = o.text; extractor = `ocr:${o.model}`; ocrUsed = true }
            textStatus = text.trim() ? 'ocr_completed' : 'failed'
          } else textStatus = 'needs_ocr'
        } else textStatus = text.trim() ? 'completed' : mime === 'application/msword' ? 'unsupported' : 'failed'
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        textStatus = /password|encrypt/i.test(msg) ? 'password_protected' : 'failed'
        notes.push(`text extraction: ${msg}`)
      }
      await pool.query('UPDATE resumes SET text_status = $2, page_count = COALESCE($3, page_count) WHERE id = $1', [resumeId, textStatus, pageCount])
    }
    await patchSubmission(pool, submissionId, { extraction_status: textStatusFor(textStatus) })
    await event(pool, ids, 'text', text.trim() ? 'completed' : textStatus === 'needs_ocr' ? 'skipped' : 'failed', `${extractor} · ${text.length} chars${pageCount ? ` · ${pageCount} page(s)` : ''}${textStatus === 'needs_ocr' ? ' · scanned PDF, no vision model configured (AI_VISION_MODEL)' : ''}`, tText)

    // ---- 4. structured extraction (AI transcribes; code validates) ----
    const tAi = Date.now()
    let normalized: NormalizedProfile | null = null
    let aiStatus: 'completed' | 'heuristic' | 'failed' | 'skipped' = 'skipped'
    let model: string | null = null
    if (text.trim()) {
      await patchSubmission(pool, submissionId, { ai_status: 'running' })
      if (aiConfigured(config)) {
        try {
          const r = await extractWithAi(config, text, fetchImpl)
          normalized = normalizeExtraction(r.extraction, 'ai')
          aiStatus = 'completed'
          model = r.model
          await event(pool, ids, 'ai', 'completed', `${r.provider} · ${r.usage.input_tokens}+${r.usage.output_tokens} tokens · ${normalized.skills.length} skills · ${normalized.experience.length} roles`, tAi, r.model)
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e)
          normalized = normalizeExtraction(fromHeuristic(heuristicStructure(text)), 'heuristic')
          aiStatus = 'failed'
          notes.push(`AI extraction failed, heuristic profile applied: ${msg}`)
          await event(pool, ids, 'ai', 'failed', msg, tAi)
        }
      } else {
        normalized = normalizeExtraction(fromHeuristic(heuristicStructure(text)), 'heuristic')
        aiStatus = 'heuristic'
        await event(pool, ids, 'ai', 'skipped', 'no AI model configured (Admin → Integrations → AI); heuristic profile applied', tAi)
      }
      await saveExtraction(pool, resumeId, { extractor, rawText: text, structured: toLegacyStructured(normalized), structuredBy: normalized.source === 'ai' ? model : 'heuristic', status: 'completed' })
      await pool.query('UPDATE resume_extractions SET normalized = $2, confidence = $3, evidence = $4, model = $5, extraction_version = $6, ocr_used = $7 WHERE resume_id = $1', [resumeId, JSON.stringify(normalized), JSON.stringify(normalized.confidence), JSON.stringify(normalized.evidence), model, EXTRACTION_VERSION, ocrUsed])
    } else {
      await saveExtraction(pool, resumeId, { extractor, rawText: '', structured: null, structuredBy: null, status: 'failed', error: textStatus })
      await event(pool, ids, 'ai', 'skipped', 'no text to extract from', tAi)
    }
    await patchSubmission(pool, submissionId, { ai_status: aiStatus })

    // ---- 5. normalise + profile ----
    if (normalized) {
      const tProf = Date.now()
      await applyProfile(pool, sub.candidate_id, normalized)
      // emails found inside the CV that belong to another record are a duplicate signal
      for (const em of normalized.emails) {
        const other = await pool.query<{ id: string }>('SELECT id FROM candidates WHERE email = $1 AND id <> $2 AND merged_into IS NULL', [em.toLowerCase(), sub.candidate_id])
        for (const o of other.rows) await flagDuplicate(pool, sub.candidate_id, o.id, 'email')
      }
      await detectDuplicates(pool, sub.candidate_id, sub.sha256)
      await event(pool, ids, 'profile', 'completed', `${normalized.source} · designation ${normalized.currentDesignation ? `"${normalized.currentDesignation}" (${normalized.confidence.currentDesignation})` : 'unknown'} · ${normalized.totalExperienceYears ?? '?'} yrs (${normalized.experienceYearsSource ?? 'unknown'})`, tProf)
    }

    // ---- 6. index (full-text via trigger on the master row; semantic when an embedding model exists) ----
    const tIdx = Date.now()
    let indexStatus: 'completed' | 'failed' | 'skipped' = 'skipped'
    await pool.query('UPDATE candidates SET search_text = $2, updated_at = now() WHERE id = $1', [sub.candidate_id, await buildSearchText(pool, sub.candidate_id, text)]) // recomputes search_tsv
    if (text.trim() && embeddingsConfigured(config)) {
      try {
        await upsertEmbedding(pool, config, 'resume', resumeId, resumeEmbeddingText(text, normalized ? toLegacyStructured(normalized) : null), fetchImpl)
        indexStatus = 'completed'
        await event(pool, ids, 'index', 'completed', `full-text + ${config.AI_EMBED_MODEL}`, tIdx)
      } catch (e) {
        indexStatus = 'failed'
        notes.push(`embedding failed: ${(e as Error).message}`)
        await event(pool, ids, 'index', 'failed', (e as Error).message, tIdx)
      }
    } else {
      indexStatus = text.trim() ? 'completed' : 'skipped'
      await event(pool, ids, 'index', indexStatus, text.trim() ? 'full-text only (no embedding model configured)' : 'nothing to index', tIdx)
    }
    await patchSubmission(pool, submissionId, { index_status: indexStatus })

    // ---- 7. complete ----
    const needsReview = !normalized || aiStatus === 'failed' || aiStatus === 'heuristic' || textStatus !== 'completed' && textStatus !== 'ocr_completed' || notes.length > 0 || (normalized.confidence.currentDesignation === 'low')
    const finalStatus = needsReview ? 'needs_review' : 'processed'
    await patchSubmission(pool, submissionId, { status: finalStatus, error: notes.length ? notes.join(' | ').slice(0, 1000) : null, processed_at: new Date() })
    await pool.query(`UPDATE candidates SET processing_status = $2, last_processed_at = now() WHERE id = $1`, [sub.candidate_id, needsReview ? 'needs_review' : 'completed'])
    await event(pool, ids, 'complete', 'completed', finalStatus + (notes.length ? ` · ${notes.join(' | ')}` : ''), undefined, model)
    await logActivity(pool, { actorType: opts.requestedBy ? 'admin' : 'system', actorId: opts.requestedBy ?? null, action: 'talent.submission_processed', entityType: 'candidate_submission', entityId: submissionId, details: { status: finalStatus, aiStatus, textStatus, indexStatus, forced: Boolean(opts.force) } })
    return { status: finalStatus, aiStatus, textStatus, indexStatus }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    await patchSubmission(pool, submissionId, { status: 'failed', error: msg.slice(0, 1000) })
    await pool.query(`UPDATE candidates SET processing_status = 'failed' WHERE id = $1`, [sub.candidate_id])
    await event(pool, ids, 'complete', 'failed', msg)
    throw e
  }
}

/** Re-runs the pipeline for a candidate's current CV (manual action; forces fresh text + AI extraction). */
export async function reprocessCandidate(db: Queryable, candidateId: string, requestedBy: string | null) {
  const cur = await db.query<{ id: string }>('SELECT id FROM resumes WHERE candidate_id = $1 AND is_current AND storage_status <> \'deleted\' ORDER BY uploaded_at DESC LIMIT 1', [candidateId])
  const resumeId = cur.rows[0]?.id
  if (!resumeId) throw new Error('This candidate has no CV on file.')
  const latest = await db.query<{ id: string }>('SELECT id FROM candidate_submissions WHERE candidate_id = $1 AND resume_id = $2 ORDER BY created_at DESC LIMIT 1', [candidateId, resumeId])
  let submissionId = latest.rows[0]?.id
  if (!submissionId) {
    const ins = await db.query<{ id: string }>(`INSERT INTO candidate_submissions (kind, candidate_id, resume_id, source, storage_status) VALUES ('import',$1,$2,'reprocess',(SELECT storage_status FROM resumes WHERE id = $2)) RETURNING id`, [candidateId, resumeId])
    submissionId = ins.rows[0].id
  }
  await db.query(`UPDATE candidate_submissions SET status = 'accepted', extraction_status = 'pending', ai_status = 'pending', index_status = 'pending', error = NULL WHERE id = $1`, [submissionId])
  await db.query(`UPDATE candidates SET processing_status = 'queued' WHERE id = $1`, [candidateId])
  const jobId = await enqueue(db, 'process_submission', { submissionId, force: true, requestedBy }, { idempotencyKey: `process_submission:${submissionId}:force:${Date.now()}`, maxAttempts: 2 })
  return { submissionId, jobId }
}

const SEARCH_TEXT_MAX = 60_000
/** Keyword-search document for the master row: structured sub-table facts first, then the CV text (bounded). */
export async function buildSearchText(db: Queryable, candidateId: string, cvText: string) {
  const [exp, edu, cert] = await Promise.all([
    db.query<{ title: string | null; company: string | null; location: string | null; summary: string | null }>('SELECT title, company, location, summary FROM candidate_experience WHERE candidate_id = $1 ORDER BY position', [candidateId]),
    db.query<{ institution: string | null; degree: string | null; field: string | null }>('SELECT institution, degree, field FROM candidate_education WHERE candidate_id = $1', [candidateId]),
    db.query<{ name: string; issuer: string | null }>('SELECT name, issuer FROM candidate_certifications WHERE candidate_id = $1', [candidateId]),
  ])
  const lines = [
    ...exp.rows.map((r) => [r.title, r.company, r.location, r.summary].filter(Boolean).join(' · ')),
    ...edu.rows.map((r) => [r.degree, r.field, r.institution].filter(Boolean).join(' · ')),
    ...cert.rows.map((r) => [r.name, r.issuer].filter(Boolean).join(' · ')),
  ].filter(Boolean)
  return `${lines.join('\n')}\n\n${cvText}`.trim().slice(0, SEARCH_TEXT_MAX) || null
}
