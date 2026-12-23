import { createHash } from 'node:crypto'
import type { Config } from '../../config.js'
import type { Db, Queryable } from '../../db/pool.js'
import { badRequest, notFound } from '../../lib/errors.js'
import { driveClientFor, loadDriveConnection } from '../../storage/driveAuth.js'
import { DRIVE_KEY_PREFIX, driveFileId, type ResumeStorage } from '../../storage/index.js'
import { logActivity } from '../activity.js'
import { notify } from '../notifications.js'
import { enqueue } from '../queue.js'
import { requeueStagedUploads } from './driveConnection.js'

/**
 * Retention and deletion. Retention expiry only *archives* and tells the team; permanent deletion is always an explicit,
 * audited decision by an administrator (talent.delete) and runs in the queue so storage, embeddings and database rows
 * are removed together (and retried if Drive is momentarily unavailable).
 */
const emailHash = (email: string) => createHash('sha256').update(email.toLowerCase()).digest('hex').slice(0, 16)

export async function requestCandidateDeletion(db: Queryable, candidateId: string, adminId: string, reason: string) {
  const c = (await db.query<{ id: string; reference: string | null; email: string; full_name: string }>('SELECT id, reference, email, full_name FROM candidates WHERE id = $1', [candidateId])).rows[0]
  if (!c) throw notFound('Candidate not found')
  if (!reason.trim()) throw badRequest('A reason is required for deletion')
  await db.query(`UPDATE candidates SET candidate_status = 'archived', archived_at = COALESCE(archived_at, now()), updated_at = now() WHERE id = $1`, [candidateId])
  await db.query('INSERT INTO candidate_status_history (candidate_id, from_status, to_status, note, changed_by) VALUES ($1, NULL, $2, $3, $4)', [candidateId, 'archived', `Deletion requested: ${reason.slice(0, 500)}`, adminId])
  const jobId = await enqueue(db, 'delete_candidate', { candidateId, requestedBy: adminId, reason: reason.slice(0, 500), reference: c.reference, emailHash: emailHash(c.email) }, { idempotencyKey: `delete_candidate:${candidateId}`, maxAttempts: 6 })
  await logActivity(db, { actorType: 'admin', actorId: adminId, action: 'talent.deletion_requested', entityType: 'candidate', entityId: candidateId, details: { reference: c.reference, reason: reason.slice(0, 500) } })
  return { jobId, reference: c.reference }
}

/** Queue handler: storage files (Drive permanently, not trash) → embeddings → database row (cascades) → audit. */
export async function deleteCandidatePermanently(pool: Db, config: Config, storage: ResumeStorage, p: { candidateId: string; requestedBy: string | null; reason: string; reference?: string | null; emailHash?: string }) {
  const c = (await pool.query<{ id: string; reference: string | null; email: string }>('SELECT id, reference, email FROM candidates WHERE id = $1', [p.candidateId])).rows[0]
  if (!c) return { status: 'already_deleted' }
  const resumes = (await pool.query<{ id: string; storage_key: string; storage_status: string }>('SELECT id, storage_key, storage_status FROM resumes WHERE candidate_id = $1', [p.candidateId])).rows
  const drive = resumes.some((r) => r.storage_key.startsWith(DRIVE_KEY_PREFIX)) && (await loadDriveConnection(pool)) ? (await driveClientFor(pool, config)).drive : null
  let removed = 0
  const failures: string[] = []
  for (const r of resumes) {
    if (r.storage_status === 'deleted') continue
    try {
      if (r.storage_key.startsWith(DRIVE_KEY_PREFIX)) {
        if (!drive) throw new Error('Google Drive is not connected; reconnect it so the file can be removed permanently')
        await drive.delete(driveFileId(r.storage_key))
      } else await storage.remove(r.storage_key, pool)
      await pool.query(`UPDATE resumes SET storage_status = 'deleted' WHERE id = $1`, [r.id])
      removed++
    } catch (e) {
      const msg = (e as { status?: number }).status === 404 ? null : (e as Error).message
      if (msg) failures.push(`${r.id}: ${msg}`); else { await pool.query(`UPDATE resumes SET storage_status = 'deleted' WHERE id = $1`, [r.id]); removed++ }
    }
  }
  if (failures.length) throw new Error(`Could not remove ${failures.length} file(s): ${failures.join('; ').slice(0, 400)}`) // retried by the queue
  if (resumes.length) await pool.query(`DELETE FROM embeddings WHERE entity_type = 'resume' AND entity_id = ANY($1::uuid[])`, [resumes.map((r) => r.id)])
  await pool.query('DELETE FROM resume_blobs WHERE resume_id = ANY($1::uuid[])', [resumes.map((r) => r.id)])
  await pool.query('DELETE FROM candidates WHERE id = $1', [p.candidateId]) // cascades to every candidate_* table, applications, submissions
  await logActivity(pool, { actorType: 'admin', actorId: p.requestedBy ?? undefined, action: 'talent.deleted', entityType: 'candidate', entityId: p.candidateId, details: { reference: c.reference, emailHash: emailHash(c.email), reason: p.reason, filesRemoved: removed } })
  await notify(pool, { type: 'talent', title: `Candidate ${c.reference ?? ''} permanently deleted`, body: `${removed} file(s) removed · reason: ${p.reason}`.slice(0, 300), link: '/admin/talent' })
  return { status: 'deleted', filesRemoved: removed }
}

/** Daily housekeeping: archive expired consent, re-queue stuck Drive uploads, drop stale import staging bytes. */
export async function runTalentMaintenance(pool: Db, config: Config) {
  const expired = (await pool.query<{ id: string; reference: string | null }>(
    `UPDATE candidates SET candidate_status = 'archived', archived_at = now(), updated_at = now()
     WHERE retention_until IS NOT NULL AND retention_until < now() AND archived_at IS NULL AND merged_into IS NULL RETURNING id, reference`)).rows
  for (const c of expired) await pool.query('INSERT INTO candidate_status_history (candidate_id, from_status, to_status, note) VALUES ($1, NULL, $2, $3)', [c.id, 'archived', `Retention period ended (${config.RESUME_RETENTION_DAYS} days); archived automatically. Deletion requires an administrator.`])
  if (expired.length) await notify(pool, { type: 'talent', title: `${expired.length} candidate profile${expired.length === 1 ? '' : 's'} reached the end of the retention period`, body: 'Archived automatically. Review and delete them from the Talent Data Bank if they should not be kept.', link: '/admin/talent/candidates?includeArchived=1&status=archived' })
  const dueSoon = Number((await pool.query<{ n: string }>(`SELECT count(*)::text AS n FROM candidates WHERE retention_until BETWEEN now() AND now() + interval '30 days' AND archived_at IS NULL AND merged_into IS NULL`)).rows[0].n)
  let requeued = 0
  if (await loadDriveConnection(pool)) requeued = await requeueStagedUploads(pool)
  const staleBlobs = await pool.query(`DELETE FROM import_blobs WHERE item_id IN (SELECT id FROM import_items WHERE status IN ('succeeded','duplicate','failed','cancelled') AND updated_at < now() - interval '7 days')`)
  return { archived: expired.length, dueSoon, requeuedUploads: requeued, staleImportBlobsRemoved: staleBlobs.rowCount ?? 0 }
}
