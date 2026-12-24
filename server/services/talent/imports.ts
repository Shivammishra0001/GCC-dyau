import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { Config } from '../../config.js'
import type { Db, Queryable } from '../../db/pool.js'
import { withTransaction } from '../../db/pool.js'
import { badRequest, notFound } from '../../lib/errors.js'
import type { ResumeStorage } from '../../storage/index.js'
import { driveClientFor } from '../../storage/driveAuth.js'
import { logActivity } from '../activity.js'
import { upsertCandidate } from '../applications.js'
import { extractText, heuristicStructure } from '../extraction.js'
import { notify } from '../notifications.js'
import { enqueue } from '../queue.js'
import { sniffResume, storeResume } from '../resumes.js'
import { CONSENT_VERSION, detectDuplicates, parseSkills } from './submissions.js'

/**
 * Bulk import into the Talent Data Bank: local files (with an optional CSV of metadata) or an authorised Google Drive
 * folder. Every file becomes an import item processed by the queue; each successful item goes through the same
 * intake (candidate master record → CV version → submission of kind "import" → processing pipeline) as a website
 * submission, so provenance and audit are identical. The administrator must state the lawful basis for the import.
 */
export const importOptions = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  consentBasis: z.string().trim().min(5).max(240),
  source: z.string().trim().min(2).max(40).regex(/^[a-z0-9_ -]+$/i).default('import'),
  tags: z.array(z.string().trim().min(2).max(40)).max(10).default([]),
  poolId: z.string().uuid().optional(),
  /** what to do when the same person (email) already has this exact file: keep one copy (skip) or still record the import */
  onExactDuplicate: z.enum(['skip', 'record']).default('skip'),
  /** recruiter credited as the original sourcer of every *new* candidate in this import (existing candidates keep their first touch) */
  sourcedBy: z.string().uuid().optional(),
})
export type ImportOptions = z.infer<typeof importOptions>
const RESUME_EXT = /\.(pdf|docx?|)$/i
const DRIVE_MIME_OK = new Set(['application/pdf', 'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'])
const META_COLUMNS: Record<string, string> = { email: 'email', 'e-mail': 'email', name: 'full_name', full_name: 'full_name', fullname: 'full_name', candidate: 'full_name', phone: 'phone', mobile: 'phone', telephone: 'phone', location: 'location', city: 'location', country: 'country', designation: 'current_designation', title: 'current_designation', current_designation: 'current_designation', role: 'current_designation', company: 'current_company', current_company: 'current_company', employer: 'current_company', experience: 'total_experience_years', years: 'total_experience_years', total_experience_years: 'total_experience_years', skills: 'skills', linkedin: 'linkedin', notice: 'notice_period', notice_period: 'notice_period', preferred_location: 'preferred_location', file: 'filename', filename: 'filename', cv: 'filename', resume: 'filename', notes: 'notes', tags: 'tags' }
const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex')

/** Minimal RFC 4180 parser (quoted fields, embedded commas/newlines, doubled quotes). Returns rows of header → value. */
export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = []
  let row: string[] = []; let cell = ''; let quoted = false
  const src = text.replace(/^\uFEFF/, '')
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]
    if (quoted) {
      if (ch === '"') { if (src[i + 1] === '"') { cell += '"'; i++ } else quoted = false }
      else cell += ch
    } else if (ch === '"') quoted = true
    else if (ch === ',') { row.push(cell); cell = '' }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && src[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = '' }
    else cell += ch
  }
  if (cell.length || row.length) { row.push(cell); rows.push(row) }
  const nonEmpty = rows.filter((r) => r.some((c) => c.trim()))
  if (nonEmpty.length < 2) return []
  const header = nonEmpty[0].map((h) => META_COLUMNS[h.trim().toLowerCase().replace(/\s+/g, '_')] ?? h.trim().toLowerCase())
  return nonEmpty.slice(1).map((r) => Object.fromEntries(header.map((h, i) => [h, (r[i] ?? '').trim()]).filter(([, v]) => v !== '')))
}

type FileIn = { originalname: string; buffer: Buffer; mimetype: string }

/** Local files (+ optional CSV). Files are staged in the database; the queue does the rest. */
export async function createLocalImport(pool: Db, adminId: string, files: FileIn[], csv: Buffer | null, options: ImportOptions) {
  const meta = csv ? parseCsv(csv.toString('utf8')) : []
  const byFile = new Map(meta.filter((m) => m.filename).map((m) => [m.filename.toLowerCase(), m]))
  const resumeFiles = files.filter((f) => RESUME_EXT.test(f.originalname) || DRIVE_MIME_OK.has(f.mimetype))
  const metaOnly = meta.filter((m) => !m.filename || !resumeFiles.some((f) => f.originalname.toLowerCase() === m.filename.toLowerCase()))
  if (!resumeFiles.length && !metaOnly.length) throw badRequest('Nothing to import: add CV files (PDF/DOC/DOCX) and/or a CSV with at least an email column.')
  const batchId = await withTransaction(pool, async (tx) => {
    const b = await tx.query<{ id: string }>(`INSERT INTO import_batches (kind, name, status, total, options, created_by) VALUES ('local_files', $1, 'queued', $2, $3::jsonb, $4) RETURNING id`, [options.name ?? `Local import ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`, resumeFiles.length + metaOnly.length, JSON.stringify(options), adminId])
    for (const f of resumeFiles) {
      const m = byFile.get(f.originalname.toLowerCase()) ?? {}
      const it = await tx.query<{ id: string }>(`INSERT INTO import_items (batch_id, filename, metadata, staging_key, size_bytes) VALUES ($1, $2, $3::jsonb, 'db', $4) RETURNING id`, [b.rows[0].id, f.originalname, JSON.stringify(m), f.buffer.length])
      await tx.query('INSERT INTO import_blobs (item_id, data) VALUES ($1, $2)', [it.rows[0].id, f.buffer])
    }
    for (const m of metaOnly) await tx.query(`INSERT INTO import_items (batch_id, filename, metadata) VALUES ($1, $2, $3::jsonb)`, [b.rows[0].id, m.filename || `(metadata only) ${m.email ?? m.full_name ?? 'row'}`, JSON.stringify(m)])
    return b.rows[0].id
  })
  await enqueue(pool, 'import_batch', { batchId }, { idempotencyKey: `import_batch:${batchId}`, maxAttempts: 3 })
  await logActivity(pool, { actorType: 'admin', actorId: adminId, action: 'talent.import_created', entityType: 'import_batch', entityId: batchId, details: { kind: 'local_files', files: resumeFiles.length, metadataRows: meta.length, consentBasis: options.consentBasis } })
  return batchId
}

/** An authorised Drive folder: lists CV files now (so the admin sees the count), downloads each in the queue. */
export async function createDriveImport(pool: Db, config: Config, adminId: string, folderId: string, options: ImportOptions, fetchImpl: typeof fetch = fetch) {
  const { drive } = await driveClientFor(pool, config, fetchImpl)
  const files: { id: string; name: string; size?: string; mimeType?: string }[] = []
  let pageToken: string | undefined
  do {
    const page = await drive.list(folderId, { pageToken, pageSize: 200, extraQ: `(mimeType = 'application/pdf' or mimeType = 'application/msword' or mimeType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')` })
    files.push(...(page.files as typeof files))
    pageToken = page.nextPageToken
  } while (pageToken && files.length < 2000)
  if (!files.length) throw badRequest('No PDF or Word files were found in that folder (or the connected Google account cannot see it).')
  const batchId = await withTransaction(pool, async (tx) => {
    const b = await tx.query<{ id: string }>(`INSERT INTO import_batches (kind, name, status, total, options, created_by) VALUES ('drive_folder', $1, 'queued', $2, $3::jsonb, $4) RETURNING id`, [options.name ?? `Drive folder import (${files.length} files)`, files.length, JSON.stringify({ ...options, folderId }), adminId])
    for (const f of files) await tx.query(`INSERT INTO import_items (batch_id, filename, external_file_id, size_bytes) VALUES ($1, $2, $3, $4)`, [b.rows[0].id, f.name, f.id, f.size ? Number(f.size) : null])
    return b.rows[0].id
  })
  await enqueue(pool, 'import_batch', { batchId }, { idempotencyKey: `import_batch:${batchId}`, maxAttempts: 3 })
  await logActivity(pool, { actorType: 'admin', actorId: adminId, action: 'talent.import_created', entityType: 'import_batch', entityId: batchId, details: { kind: 'drive_folder', folderId, files: files.length, consentBasis: options.consentBasis } })
  return batchId
}

/** Fans a batch out into one queue job per item (each retried independently). */
export async function runImportBatch(db: Queryable, batchId: string) {
  const b = (await db.query<{ status: string }>('SELECT status FROM import_batches WHERE id = $1', [batchId])).rows[0]
  if (!b) throw notFound('Import batch not found')
  if (b.status === 'cancelled') return { enqueued: 0 }
  await db.query(`UPDATE import_batches SET status = 'running' WHERE id = $1 AND status = 'queued'`, [batchId])
  const items = (await db.query<{ id: string }>(`SELECT id FROM import_items WHERE batch_id = $1 AND status = 'queued' ORDER BY created_at`, [batchId])).rows
  for (const it of items) await enqueue(db, 'import_resume', { itemId: it.id }, { idempotencyKey: `import_resume:${it.id}`, maxAttempts: 3 })
  if (!items.length) await finishIfDone(db, batchId)
  return { enqueued: items.length }
}

async function finishIfDone(db: Queryable, batchId: string) {
  await db.query(
    `UPDATE import_batches b SET
       processed = s.done, succeeded = s.ok, duplicates = s.dup, failed = s.bad,
       status = CASE WHEN b.status = 'cancelled' THEN 'cancelled' WHEN s.done >= b.total THEN 'completed' ELSE b.status END,
       finished_at = CASE WHEN s.done >= b.total AND b.finished_at IS NULL THEN now() ELSE b.finished_at END
     FROM (SELECT count(*) FILTER (WHERE status IN ('succeeded','duplicate','failed','cancelled'))::int AS done, count(*) FILTER (WHERE status = 'succeeded')::int AS ok, count(*) FILTER (WHERE status = 'duplicate')::int AS dup, count(*) FILTER (WHERE status = 'failed')::int AS bad FROM import_items WHERE batch_id = $1) s
     WHERE b.id = $1`, [batchId])
  const b = (await db.query<{ status: string; name: string; succeeded: number; duplicates: number; failed: number; total: number }>('SELECT status, name, succeeded, duplicates, failed, total FROM import_batches WHERE id = $1', [batchId])).rows[0]
  if (b?.status === 'completed' && b.total > 0 && b.succeeded + b.duplicates + b.failed === b.total) {
    const already = await db.query(`SELECT 1 FROM notifications WHERE link = $1 AND type = 'talent_import' LIMIT 1`, [`/admin/talent/imports/${batchId}`])
    if (!already.rows.length) await notify(db, { type: 'talent_import', title: `Import finished: ${b.name}`, body: `${b.succeeded} imported · ${b.duplicates} duplicate${b.duplicates === 1 ? '' : 's'} · ${b.failed} failed`, link: `/admin/talent/imports/${batchId}` })
  }
}

type ItemRow = { id: string; batch_id: string; filename: string; external_file_id: string | null; metadata: Record<string, string>; staging_key: string | null; status: string; kind: string; options: ImportOptions & { folderId?: string }; created_by: string | null; batch_status: string }

/** One file → candidate record. Never guesses an identity: without an email in the CV or the CSV the item fails with a clear reason. */
export async function importItem(pool: Db, config: Config, storage: ResumeStorage, itemId: string, fetchImpl: typeof fetch = fetch) {
  const it = (await pool.query<ItemRow>(`SELECT i.id, i.batch_id, i.filename, i.external_file_id, i.metadata, i.staging_key, i.status, b.kind, b.options, b.created_by, b.status AS batch_status FROM import_items i JOIN import_batches b ON b.id = i.batch_id WHERE i.id = $1`, [itemId])).rows[0]
  if (!it) throw notFound('Import item not found')
  if (it.status !== 'queued' && it.status !== 'processing') return { status: it.status }
  if (it.batch_status === 'cancelled') { await pool.query(`UPDATE import_items SET status = 'cancelled', updated_at = now() WHERE id = $1`, [itemId]); await finishIfDone(pool, it.batch_id); return { status: 'cancelled' } }
  await pool.query(`UPDATE import_items SET status = 'processing', updated_at = now() WHERE id = $1`, [itemId])
  const fail = async (msg: string) => {
    await pool.query(`UPDATE import_items SET status = 'failed', error = $2, updated_at = now() WHERE id = $1`, [itemId, msg.slice(0, 500)])
    await finishIfDone(pool, it.batch_id)
    return { status: 'failed', error: msg }
  }
  try {
    // ---- bytes
    let buffer: Buffer | null = null
    if (it.staging_key === 'db') buffer = (await pool.query<{ data: Buffer }>('SELECT data FROM import_blobs WHERE item_id = $1', [itemId])).rows[0]?.data ?? null
    else if (it.external_file_id) buffer = await (await driveClientFor(pool, config, fetchImpl)).drive.download(it.external_file_id)
    const meta = it.metadata ?? {}
    if (!buffer && !meta.email) return await fail('No file and no email address in the metadata row.')
    let mime = 'application/pdf'
    let digest: string | null = null
    if (buffer) {
      try { mime = sniffResume(buffer, it.filename).mime } catch (e) { return await fail((e as Error).message) }
      digest = sha256(buffer)
      if (buffer.length > config.RESUME_MAX_MB * 1024 * 1024) return await fail(`File is larger than ${config.RESUME_MAX_MB} MB.`)
    }
    // ---- identity: CSV first, then the CV itself
    let email = (meta.email ?? '').toLowerCase().trim()
    let fullName = (meta.full_name ?? '').trim()
    let phone = (meta.phone ?? '').trim()
    if (buffer && (!email || !fullName)) {
      const { text } = await extractText(buffer, mime).catch(() => ({ text: '' }))
      const h = heuristicStructure(text)
      if (!email && h.emails[0]) email = h.emails[0].toLowerCase()
      if (!fullName && h.fullName) fullName = h.fullName
      if (!phone && h.phones[0]) phone = h.phones[0]
    }
    if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return await fail('No email address could be found in the CV. Add it in a CSV metadata file (columns: filename, email, name).')
    if (!fullName) fullName = it.filename.replace(/\.[a-z0-9]+$/i, '').replace(/[_-]+/g, ' ').replace(/\b(cv|resume)\b/gi, '').trim() || email.split('@')[0]

    const result = await withTransaction(pool, async (tx) => {
      const candidateId = await upsertCandidate(tx, { email, fullName, phone: phone || undefined, location: meta.location || undefined, linkedin: meta.linkedin || undefined, source: it.options.source || 'import', attribution: { channel: 'import', sourcedBy: it.options.sourcedBy ?? null } })
      // CSV metadata fills blanks with import provenance; it never overwrites verified or manually entered values
      const years = meta.total_experience_years ? Number.parseFloat(meta.total_experience_years) : Number.NaN
      const candidates: [string, string | number | undefined][] = [['current_designation', meta.current_designation], ['current_company', meta.current_company], ['location', meta.location], ['country', meta.country], ['preferred_location', meta.preferred_location], ['notice_period', meta.notice_period], ['total_experience_years', Number.isNaN(years) ? undefined : years]]
      const fills = candidates.filter((x) => x[1] != null && x[1] !== '')
      for (const [col, val] of fills) await tx.query(`UPDATE candidates SET ${col} = $2, field_confidence = field_confidence || jsonb_build_object($3::text, jsonb_build_object('level', 'high', 'source', 'import')) WHERE id = $1 AND (${col} IS NULL OR ${col}::text = '') AND NOT (verified_fields ? $3)`, [candidateId, val, col])
      if (meta.skills) for (const s of parseSkills(meta.skills)) await tx.query(`INSERT INTO candidate_skills (candidate_id, skill, original, kind, source) VALUES ($1, $2, $3, 'technical', 'form') ON CONFLICT (candidate_id, skill) DO NOTHING`, [candidateId, s.skill, s.original])
      let resumeId: string | null = null
      let duplicate = false
      if (buffer && digest) {
        const same = await tx.query<{ id: string }>('SELECT id FROM resumes WHERE candidate_id = $1 AND sha256 = $2 ORDER BY uploaded_at DESC LIMIT 1', [candidateId, digest])
        if (same.rows[0]) { resumeId = same.rows[0].id; duplicate = true; await tx.query('UPDATE resumes SET is_current = (id = $2) WHERE candidate_id = $1', [candidateId, resumeId]) }
        else resumeId = (await storeResume(tx, storage, { candidateId, buffer, originalName: it.filename })).id
      }
      if (duplicate && it.options.onExactDuplicate === 'skip') {
        await tx.query(`UPDATE import_items SET status = 'duplicate', candidate_id = $2, resume_id = $3, error = 'This person already has this exact CV on file', updated_at = now() WHERE id = $1`, [itemId, candidateId, resumeId])
        return { status: 'duplicate', candidateId }
      }
      const consent = { privacy: true, futureRoles: false, basis: it.options.consentBasis, importedBy: it.created_by, at: new Date().toISOString(), version: CONSENT_VERSION }
      const sub = await tx.query<{ id: string }>(
        `INSERT INTO candidate_submissions (kind, candidate_id, resume_id, source, answers, consent, idempotency_key, storage_status) VALUES ('import', $1, $2, $3, $4::jsonb, $5::jsonb, $6, COALESCE((SELECT storage_status FROM resumes WHERE id = $2), 'stored')) RETURNING id`,
        [candidateId, resumeId, it.options.source || 'import', JSON.stringify({ importBatchId: it.batch_id, filename: it.filename, metadata: meta }), JSON.stringify(consent), `import_item:${itemId}`],
      )
      await tx.query(`UPDATE candidates SET consent = CASE WHEN consent = '{}'::jsonb THEN $2::jsonb ELSE consent END, processing_status = CASE WHEN $3::uuid IS NULL THEN processing_status ELSE 'queued' END, retention_until = COALESCE(retention_until, now() + ($4 || ' days')::interval), archived_at = NULL WHERE id = $1`, [candidateId, JSON.stringify(consent), resumeId, String(config.RESUME_RETENTION_DAYS)])
      for (const t of [...(it.options.tags ?? []), ...String(meta.tags ?? '').split(',').map((x) => x.trim()).filter(Boolean)]) await tx.query(`INSERT INTO candidate_tags (candidate_id, tag, added_by) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [candidateId, t.toLowerCase().slice(0, 40), it.created_by])
      if (it.options.poolId) await tx.query(`INSERT INTO talent_pool_members (pool_id, candidate_id, added_by) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [it.options.poolId, candidateId, it.created_by])
      if (meta.notes) await tx.query('INSERT INTO candidate_notes (candidate_id, author_id, body) VALUES ($1, $2, $3)', [candidateId, it.created_by, `Imported note: ${meta.notes.slice(0, 2000)}`])
      await detectDuplicates(tx, candidateId, digest)
      await tx.query(`UPDATE import_items SET status = 'succeeded', candidate_id = $2, resume_id = $3, submission_id = $4, error = NULL, updated_at = now() WHERE id = $1`, [itemId, candidateId, resumeId, sub.rows[0].id])
      await logActivity(tx, { actorType: 'admin', actorId: it.created_by ?? undefined, action: 'talent.imported', entityType: 'candidate', entityId: candidateId, details: { batchId: it.batch_id, itemId, filename: it.filename, duplicateFile: duplicate } })
      return { status: 'succeeded', candidateId, submissionId: sub.rows[0].id, resumeId }
    })
    if ('submissionId' in result && result.resumeId) await enqueue(pool, 'process_submission', { submissionId: result.submissionId }, { idempotencyKey: `process_submission:${result.submissionId}`, maxAttempts: 4 })
    await pool.query('DELETE FROM import_blobs WHERE item_id = $1', [itemId])
    await finishIfDone(pool, it.batch_id)
    return result
  } catch (e) {
    return await fail((e as Error).message)
  }
}

export async function cancelImport(db: Queryable, batchId: string, adminId: string) {
  const r = await db.query(`UPDATE import_batches SET status = 'cancelled', finished_at = now() WHERE id = $1 AND status IN ('queued','running') RETURNING id`, [batchId])
  if (!r.rows[0]) throw badRequest('This import is not running')
  await db.query(`UPDATE import_items SET status = 'cancelled', updated_at = now() WHERE batch_id = $1 AND status = 'queued'`, [batchId])
  await db.query('DELETE FROM import_blobs WHERE item_id IN (SELECT id FROM import_items WHERE batch_id = $1 AND status = $2)', [batchId, 'cancelled'])
  await finishIfDone(db, batchId)
  await logActivity(db, { actorType: 'admin', actorId: adminId, action: 'talent.import_cancelled', entityType: 'import_batch', entityId: batchId })
}

export async function listImports(db: Queryable, limit = 50) {
  return (await db.query(`SELECT b.*, u.name AS created_by_name FROM import_batches b LEFT JOIN admin_users u ON u.id = b.created_by ORDER BY b.created_at DESC LIMIT $1`, [limit])).rows
}

export async function getImport(db: Queryable, batchId: string) {
  const b = (await db.query(`SELECT b.*, u.name AS created_by_name FROM import_batches b LEFT JOIN admin_users u ON u.id = b.created_by WHERE b.id = $1`, [batchId])).rows[0]
  if (!b) throw notFound('Import batch not found')
  const items = (await db.query(`SELECT i.id, i.filename, i.external_file_id, i.metadata, i.size_bytes, i.status, i.error, i.candidate_id, i.resume_id, i.submission_id, i.created_at, i.updated_at, c.full_name, c.reference AS candidate_reference FROM import_items i LEFT JOIN candidates c ON c.id = i.candidate_id WHERE i.batch_id = $1 ORDER BY i.created_at`, [batchId])).rows
  return { ...(b as Record<string, unknown>), items }
}
