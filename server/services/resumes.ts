import type { Queryable } from '../db/pool.js'
import { badRequest, notFound } from '../lib/errors.js'
import type { ResumeStorage } from '../storage/index.js'
import { enqueue } from './queue.js'

export const RESUME_MIME: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
}

/** Magic-number sniffing so a renamed executable cannot pass as a PDF/DOC/DOCX. Shared by CVs and uploaded JDs. */
export function sniffDocument(buffer: Buffer, originalName: string, allowed: Record<string, string>, typeMessage: string): { ext: string; mime: string } {
  const ext = originalName.toLowerCase().match(/\.[a-z0-9]+$/)?.[0] ?? ''
  if (!(ext in allowed)) throw badRequest(typeMessage)
  const head = buffer.subarray(0, 8)
  const isPdf = head.subarray(0, 5).toString('latin1') === '%PDF-'
  const isZip = head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04 // docx = zip
  const isOle = head.equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) // legacy .doc
  const ok = (ext === '.pdf' && isPdf) || (ext === '.docx' && isZip) || (ext === '.doc' && (isOle || isZip))
  if (!ok) throw badRequest('The file content does not match its extension.')
  return { ext, mime: allowed[ext] }
}
export const sniffResume = (buffer: Buffer, originalName: string) => sniffDocument(buffer, originalName, RESUME_MIME, 'Your CV must be a PDF, DOC or DOCX file.')

export async function storeResume(
  db: Queryable,
  storage: ResumeStorage,
  input: { candidateId: string; applicationId?: string | null; buffer: Buffer; originalName: string },
) {
  const { ext, mime } = sniffResume(input.buffer, input.originalName)
  // a new CV becomes the candidate's current version; earlier versions are kept (resume history)
  await db.query('UPDATE resumes SET is_current = false WHERE candidate_id = $1 AND is_current', [input.candidateId])
  // reserve the row first so db-backed storage can key the blob on the id
  const inserted = await db.query<{ id: string }>(
    `INSERT INTO resumes (candidate_id, application_id, original_filename, storage_provider, storage_key, mime_type, size_bytes, sha256, version, is_current, storage_status)
     VALUES ($1,$2,$3,'local',$4,$5,$6,$7, (SELECT coalesce(max(version), 0) + 1 FROM resumes WHERE candidate_id = $1), true, 'staged') RETURNING id`,
    [input.candidateId, input.applicationId ?? null, input.originalName.slice(0, 200), `pending:${crypto.randomUUID()}`, mime, input.buffer.length, 'pending'.padEnd(64, '0')],
  )
  const id = inserted.rows[0].id
  const stored = await storage.put(input.buffer, ext, db, id)
  if (stored.staged) {
    // bytes are safe in staging; the background job moves them to the primary provider (e.g. Google Drive) and retries on failure
    await db.query(`UPDATE resumes SET storage_provider = $2, storage_key = $3, sha256 = $4, storage_status = 'staged', staging_provider = $2, staging_key = $3 WHERE id = $1`, [id, stored.provider, stored.key, stored.sha256])
    await enqueue(db, 'upload_resume', { resumeId: id }, { idempotencyKey: `upload_resume:${id}`, maxAttempts: 8 })
  } else {
    await db.query(`UPDATE resumes SET storage_provider = $2, storage_key = $3, sha256 = $4, storage_status = 'stored', stored_at = now() WHERE id = $1`, [id, stored.provider, stored.key, stored.sha256])
  }
  return { id, mime, size: input.buffer.length, sha256: stored.sha256, staged: Boolean(stored.staged) }
}

export async function getResumeMeta(db: Queryable, id: string) {
  const r = await db.query('SELECT r.*, c.full_name FROM resumes r JOIN candidates c ON c.id = r.candidate_id WHERE r.id = $1', [id])
  if (!r.rows[0]) throw notFound('Resume not found')
  return r.rows[0] as { id: string; original_filename: string; storage_key: string; mime_type: string; size_bytes: number; sha256: string; full_name: string }
}

export async function readResume(db: Queryable, storage: ResumeStorage, id: string) {
  const meta = await getResumeMeta(db, id)
  const buffer = await storage.get(meta.storage_key, db)
  return { meta, buffer }
}
