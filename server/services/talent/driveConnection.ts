import { google } from 'googleapis'
import type { Config } from '../../config.js'
import type { Queryable } from '../../db/pool.js'
import { badRequest, conflict } from '../../lib/errors.js'
import { randomToken } from '../../lib/ids.js'
import { DRIVE_PROVIDER, driveCipher, driveClientFor, driveOAuthClient, driveRedirectUri, loadDriveConnection, markDriveError, DriveNotConnectedError, type StorageConnectionRow } from '../../storage/driveAuth.js'
import { DriveError, ensureFolderPath, type DriveClient } from '../../storage/googleDrive.js'
import { DRIVE_KEY_PREFIX, type ResumeStorage } from '../../storage/index.js'
import { enqueue } from '../queue.js'
import { RESUME_MIME } from '../resumes.js'

/**
 * Google Drive as the Talent Data Bank's resume store.
 *  - One organisation-level connection, authorised by an administrator (talent.configure) with the minimum scope
 *    `drive.file` (the app only ever sees folders and files it created). The optional "extended" scope (`drive`)
 *    is needed only to use a pre-existing root folder (GOOGLE_DRIVE_FOLDER_ID) or to import an existing folder.
 *  - Folder layout: <root "GCC Talent Data Bank"> / Resumes / YYYY / MM, Authorized Imports, Archive.
 *  - Files are named `<candidate reference>-v<version>.<ext>` and tagged with appProperties {resumeId, sha256} so a
 *    retried upload finds the file it already created instead of making a duplicate.
 *  - Nothing here is ever reported as connected without a successful Drive call.
 */
export const DRIVE_SCOPES = ['https://www.googleapis.com/auth/drive.file', 'https://www.googleapis.com/auth/userinfo.email']
export const DRIVE_SCOPE_EXTENDED = 'https://www.googleapis.com/auth/drive'
export const ROOT_FOLDER_NAME = 'GCC Talent Data Bank'
export const SUBFOLDERS = { resumes: 'Resumes', imports: 'Authorized Imports', archive: 'Archive' } as const
const STATE_PREFIX = 'drive_'

export const driveOAuthConfigured = (c: Config) => Boolean(c.GOOGLE_CLIENT_ID && c.GOOGLE_CLIENT_SECRET)

export async function driveAuthUrl(db: Queryable, c: Config, adminId: string, opts: { extended?: boolean } = {}) {
  if (!driveOAuthConfigured(c)) throw badRequest('Google OAuth is not configured. Set the client ID and secret under Google Calendar & Meet first; the same client is used for Drive.')
  const state = `${STATE_PREFIX}${randomToken(24)}`
  await db.query('INSERT INTO oauth_states (state, admin_user_id) VALUES ($1,$2)', [state, adminId])
  await db.query(`DELETE FROM oauth_states WHERE created_at < now() - interval '1 hour'`)
  const scope = opts.extended ? [...DRIVE_SCOPES, DRIVE_SCOPE_EXTENDED] : DRIVE_SCOPES
  return driveOAuthClient(c).generateAuthUrl({ access_type: 'offline', prompt: 'consent', include_granted_scopes: true, scope, state })
}

export async function handleDriveCallback(db: Queryable, c: Config, code: string, state: string, fetchImpl?: typeof fetch) {
  if (!state.startsWith(STATE_PREFIX)) throw new Error('Not a Drive authorisation state')
  const s = await db.query<{ admin_user_id: string }>('DELETE FROM oauth_states WHERE state = $1 RETURNING admin_user_id', [state])
  if (!s.rows[0]) throw new Error('Invalid or expired OAuth state')
  const client = driveOAuthClient(c)
  const { tokens } = await client.getToken(code)
  if (!tokens.refresh_token) {
    const existing = await loadDriveConnection(db)
    if (!existing?.refresh_token_enc) throw new Error('Google did not return a refresh token. Remove the app from the Google account\'s third-party access and connect again.')
  }
  client.setCredentials(tokens)
  const info = await google.oauth2({ version: 'v2', auth: client }).userinfo.get()
  const k = driveCipher(c)
  const scopes = tokens.scope?.split(' ') ?? DRIVE_SCOPES
  await db.query(
    `INSERT INTO storage_connections (provider, status, account_email, access_token_enc, refresh_token_enc, token_expiry, scopes, connected_by, last_error, last_error_at)
     VALUES ($1,'connected',$2,$3,$4,$5,$6,$7,NULL,NULL)
     ON CONFLICT (provider) DO UPDATE SET status = 'connected', account_email = EXCLUDED.account_email, access_token_enc = EXCLUDED.access_token_enc,
       refresh_token_enc = COALESCE(EXCLUDED.refresh_token_enc, storage_connections.refresh_token_enc), token_expiry = EXCLUDED.token_expiry,
       scopes = EXCLUDED.scopes, connected_by = EXCLUDED.connected_by, last_error = NULL, last_error_at = NULL`,
    [DRIVE_PROVIDER, info.data.email ?? null, k.encrypt(tokens.access_token ?? ''), tokens.refresh_token ? k.encrypt(tokens.refresh_token) : null, tokens.expiry_date ? new Date(tokens.expiry_date) : null, scopes, s.rows[0].admin_user_id],
  )
  // a different Google account than the one that holds the existing files: keep the folder ids only if they are still reachable
  const folders = await provisionFolders(db, c, fetchImpl)
  await refreshUsage(db, c, fetchImpl).catch(() => {})
  // files staged while Drive was disconnected can now move
  const requeued = await requeueStagedUploads(db)
  return { adminId: s.rows[0].admin_user_id, email: info.data.email ?? null, folders, requeued }
}

/** Creates (or verifies) the root folder and its three sub-folders; stores the ids. Idempotent. */
export async function provisionFolders(db: Queryable, c: Config, fetchImpl?: typeof fetch) {
  const { drive, conn } = await driveClientFor(db, c, fetchImpl)
  let rootId = conn.root_folder_id
  const configuredRoot = c.GOOGLE_DRIVE_FOLDER_ID ?? null
  if (configuredRoot && rootId !== configuredRoot) {
    const meta = await drive.getMeta(configuredRoot).catch((e: unknown) => { throw new Error(`Cannot access GOOGLE_DRIVE_FOLDER_ID ${configuredRoot}: ${(e as Error).message}. With the default drive.file scope the app can only use folders it created; connect with extended access or clear the setting.`) })
    if (!meta || meta.trashed) throw new Error(`GOOGLE_DRIVE_FOLDER_ID ${configuredRoot} does not exist or is in the bin.`)
    rootId = meta.id
  } else if (rootId) {
    const meta = await drive.getMeta(rootId)
    if (!meta || meta.trashed) rootId = null
  }
  if (!rootId) rootId = (await drive.ensureFolder(ROOT_FOLDER_NAME, null)).id
  const folders: Record<string, string> = {}
  for (const [key, name] of Object.entries(SUBFOLDERS)) folders[key] = (await drive.ensureFolder(name, rootId)).id
  await db.query(`UPDATE storage_connections SET root_folder_id = $2, folders = folders || $3::jsonb, shared_drive_id = COALESCE($4, shared_drive_id) WHERE provider = $1`, [DRIVE_PROVIDER, rootId, JSON.stringify(folders), c.GOOGLE_SHARED_DRIVE_ID ?? null])
  return { rootId, ...folders }
}

/** Resumes/YYYY/MM for the given date (created on first use, id cached in `folders`). */
export async function monthFolder(db: Queryable, drive: DriveClient, conn: StorageConnectionRow, date: Date) {
  const yyyy = String(date.getUTCFullYear())
  const mm = String(date.getUTCMonth() + 1).padStart(2, '0')
  const cacheKey = `resumes/${yyyy}/${mm}`
  const cached = conn.folders[cacheKey]
  if (cached) return cached
  const resumesId = conn.folders.resumes
  if (!resumesId) throw new Error('Drive folders are not provisioned yet')
  const id = await ensureFolderPath(drive, resumesId, [yyyy, mm])
  await db.query(`UPDATE storage_connections SET folders = folders || $2::jsonb WHERE provider = $1`, [DRIVE_PROVIDER, JSON.stringify({ [cacheKey]: id })])
  return id
}

export const extensionForMime = (mime: string) => Object.entries(RESUME_MIME).find(([, m]) => m === mime)?.[0] ?? '.bin'
/** `GCC-CAN-000123-v2.pdf`; the original filename is never used (it can carry personal data and unsafe characters). */
export const driveFileName = (reference: string | null, id: string, version: number, mime: string) => `${reference ?? `GCC-CAN-${id.slice(0, 8)}`}-v${version}${extensionForMime(mime)}`

type ResumeRow = { id: string; candidate_id: string; reference: string | null; version: number; mime_type: string; sha256: string; storage_provider: string; storage_key: string; storage_status: string; staging_key: string | null; uploaded_at: Date; original_filename: string }

async function event(db: Queryable, resumeId: string, candidateId: string, status: 'started' | 'completed' | 'failed' | 'skipped', detail: string | null, durationMs?: number) {
  await db.query(`INSERT INTO processing_events (resume_id, candidate_id, submission_id, stage, status, detail, duration_ms) VALUES ($1,$2,(SELECT id FROM candidate_submissions WHERE resume_id = $1 ORDER BY created_at DESC LIMIT 1),'storage',$3,$4,$5)`, [resumeId, candidateId, status, detail?.slice(0, 500) ?? null, durationMs ?? null])
}

async function setSubmissionStorage(db: Queryable, resumeId: string, status: string) {
  await db.query(`UPDATE candidate_submissions SET storage_status = $2 WHERE resume_id = $1`, [resumeId, status])
}

/**
 * Background job: moves a staged CV to Drive. Idempotent — a retry after a crash finds the already-uploaded file by its
 * appProperties.resumeId. Throws on transient failures so the queue retries with backoff; the staged copy stays
 * readable the whole time, so nothing the candidate submitted is ever lost.
 */
export async function uploadResumeToDrive(db: Queryable, c: Config, storage: ResumeStorage, resumeId: string, fetchImpl?: typeof fetch) {
  const started = Date.now()
  const r = await db.query<ResumeRow>(`SELECT r.id, r.candidate_id, c.reference, r.version, r.mime_type, r.sha256, r.storage_provider, r.storage_key, r.storage_status, r.staging_key, r.uploaded_at, r.original_filename FROM resumes r JOIN candidates c ON c.id = r.candidate_id WHERE r.id = $1`, [resumeId])
  const row = r.rows[0]
  if (!row) return { skipped: 'resume no longer exists' }
  if (row.storage_provider === 'google_drive' && row.storage_status === 'stored') return { skipped: 'already stored' }
  if (c.RESUME_STORAGE_PROVIDER !== 'google_drive') {
    // the administrator switched providers while this was queued: the staged copy is the final copy
    await db.query(`UPDATE resumes SET storage_status = 'stored', stored_at = coalesce(stored_at, now()), storage_error = NULL WHERE id = $1`, [resumeId])
    await setSubmissionStorage(db, resumeId, 'stored')
    await event(db, resumeId, row.candidate_id, 'completed', `kept in ${row.storage_provider} (primary provider is ${c.RESUME_STORAGE_PROVIDER})`, Date.now() - started)
    return { kept: row.storage_provider }
  }
  const stagingKey = row.staging_key ?? row.storage_key
  try {
    const { drive, conn } = await driveClientFor(db, c, fetchImpl)
    await db.query(`UPDATE resumes SET storage_status = 'uploading' WHERE id = $1`, [resumeId])
    await setSubmissionStorage(db, resumeId, 'uploading')
    if (!conn.folders.resumes) await provisionFolders(db, c, fetchImpl)
    const fresh = conn.folders.resumes ? conn : (await driveClientFor(db, c, fetchImpl)).conn
    const parentId = await monthFolder(db, drive, fresh, new Date(row.uploaded_at))
    const name = driveFileName(row.reference, row.id, row.version, row.mime_type)
    const existing = (await drive.findByAppProperty('resumeId', row.id)).find((f) => f.appProperties?.sha256 === row.sha256)
    const file = existing ?? (await drive.upload({ name, mimeType: row.mime_type, parentId, buffer: await storage.get(stagingKey, db), appProperties: { resumeId: row.id, sha256: row.sha256, candidate: row.reference ?? row.candidate_id, app: 'gcc-talent' }, description: `Candidate ${row.reference ?? row.candidate_id} · CV version ${row.version} · uploaded ${new Date(row.uploaded_at).toISOString()}` }))
    await db.query(
      `UPDATE resumes SET storage_provider = 'google_drive', storage_key = $2, external_file_id = $3, external_parent_id = $4, generated_filename = $5, storage_status = 'stored', stored_at = now(), last_verified_at = now(), storage_error = NULL WHERE id = $1`,
      [resumeId, `${DRIVE_KEY_PREFIX}${file.id}`, file.id, file.parents?.[0] ?? parentId, file.name],
    )
    // the staged copy is now redundant
    await storage.remove(stagingKey, db).catch(() => {})
    await db.query(`UPDATE resumes SET staging_key = NULL, staging_provider = NULL WHERE id = $1`, [resumeId])
    await db.query(`UPDATE storage_connections SET last_upload_at = now(), last_error = NULL WHERE provider = $1`, [DRIVE_PROVIDER])
    await setSubmissionStorage(db, resumeId, 'stored')
    await event(db, resumeId, row.candidate_id, 'completed', `${existing ? 'found existing' : 'uploaded'} ${file.name} (${file.id})`, Date.now() - started)
    return { fileId: file.id, name: file.name, reused: Boolean(existing) }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    await db.query(`UPDATE resumes SET storage_status = 'upload_failed', storage_error = $2 WHERE id = $1`, [resumeId, msg.slice(0, 500)])
    await setSubmissionStorage(db, resumeId, 'upload_failed')
    await event(db, resumeId, row.candidate_id, 'failed', msg, Date.now() - started)
    if (!(e instanceof DriveNotConnectedError)) await markDriveError(db, e)
    throw e
  }
}

/** Queues uploads for every staged / failed CV that has no pending job (after connecting, or from the Integrations page). */
export async function requeueStagedUploads(db: Queryable) {
  const rows = await db.query<{ id: string }>(
    `SELECT r.id FROM resumes r WHERE r.storage_status IN ('staged','upload_failed') AND r.storage_provider <> 'google_drive'
       AND NOT EXISTS (SELECT 1 FROM background_jobs j WHERE j.type = 'upload_resume' AND j.status IN ('queued','running') AND j.payload->>'resumeId' = r.id::text)
     ORDER BY r.uploaded_at LIMIT 500`,
  )
  for (const row of rows.rows) await enqueue(db, 'upload_resume', { resumeId: row.id }, { idempotencyKey: `upload_resume:${row.id}:${Date.now()}`, maxAttempts: 8 })
  return rows.rows.length
}

export async function refreshUsage(db: Queryable, c: Config, fetchImpl?: typeof fetch) {
  const { drive } = await driveClientFor(db, c, fetchImpl)
  const about = await drive.about()
  const usage = { limit: about.storageQuota.limit ?? null, usage: about.storageQuota.usage ?? null, usageInDrive: about.storageQuota.usageInDrive ?? null, at: new Date().toISOString() }
  await db.query(`UPDATE storage_connections SET usage = $2, account_email = COALESCE($3, account_email) WHERE provider = $1`, [DRIVE_PROVIDER, JSON.stringify(usage), about.user.emailAddress ?? null])
  return usage
}

/** Real round-trip: quota + root folder metadata. Updates status / last_error accordingly. */
export async function driveHealth(db: Queryable, c: Config, fetchImpl?: typeof fetch) {
  try {
    const usage = await refreshUsage(db, c, fetchImpl)
    const { drive, conn } = await driveClientFor(db, c, fetchImpl)
    if (!conn.root_folder_id) await provisionFolders(db, c, fetchImpl)
    else {
      const root = await drive.getMeta(conn.root_folder_id)
      if (!root || root.trashed) await provisionFolders(db, c, fetchImpl)
    }
    await db.query(`UPDATE storage_connections SET status = 'connected', last_health_at = now(), last_error = NULL, last_error_at = NULL WHERE provider = $1`, [DRIVE_PROVIDER])
    return { ok: true as const, usage }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    if (e instanceof DriveNotConnectedError) return { ok: false as const, error: msg, notConnected: true }
    const revoked = await markDriveError(db, e)
    if (!revoked) await db.query(`UPDATE storage_connections SET status = 'error', last_health_at = now() WHERE provider = $1`, [DRIVE_PROVIDER])
    return { ok: false as const, error: msg, revoked }
  }
}

/** Files already in Drive stay there (and stay referenced); the stored tokens are revoked at Google and wiped here. */
export async function disconnectDrive(db: Queryable, c: Config, fetchImpl: typeof fetch = fetch) {
  const conn = await loadDriveConnection(db)
  if (!conn) return
  const k = driveCipher(c)
  const token = conn.refresh_token_enc ? k.decrypt(conn.refresh_token_enc) : conn.access_token_enc ? k.decrypt(conn.access_token_enc) : null
  if (token) await fetchImpl(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(token)}`, { method: 'POST', signal: AbortSignal.timeout(10_000) }).catch(() => {})
  await db.query(`UPDATE storage_connections SET status = 'disconnected', access_token_enc = NULL, refresh_token_enc = NULL, token_expiry = NULL, last_error = NULL WHERE provider = $1`, [DRIVE_PROVIDER])
}

export type DriveStatusView = {
  configured: boolean
  redirectUri: string
  rootUrl: string | null
  connection: null | { status: StorageConnectionRow['status']; account_email: string | null; scopes: string[]; extended: boolean; root_folder_id: string | null; folders: Record<string, string>; shared_drive_id: string | null; usage: StorageConnectionRow['usage']; last_upload_at: Date | null; last_health_at: Date | null; last_error: string | null; last_error_at: Date | null; connected_by_email: string | null; updated_at: Date }
  counts: { total: number; stored_in_drive: number; staged: number; uploading: number; upload_failed: number; missing: number }
  lastSync: null | { status: string; checked: number; missing: number; orphans: number; repaired: number; started_at: Date; finished_at: Date | null; details: Record<string, unknown> }
}

export async function driveStatus(db: Queryable, c: Config): Promise<DriveStatusView> {
  const conn = await db.query<StorageConnectionRow & { connected_by_email: string | null }>(`SELECT s.*, u.email AS connected_by_email FROM storage_connections s LEFT JOIN admin_users u ON u.id = s.connected_by WHERE s.provider = $1`, [DRIVE_PROVIDER])
  const counts = await db.query<Record<string, string>>(
    `SELECT count(*)::text AS total,
            count(*) FILTER (WHERE storage_provider = 'google_drive' AND storage_status = 'stored')::text AS stored_in_drive,
            count(*) FILTER (WHERE storage_status = 'staged')::text AS staged,
            count(*) FILTER (WHERE storage_status = 'uploading')::text AS uploading,
            count(*) FILTER (WHERE storage_status = 'upload_failed')::text AS upload_failed,
            count(*) FILTER (WHERE storage_status = 'missing')::text AS missing
     FROM resumes`,
  )
  const sync = await db.query<DriveStatusView['lastSync'] & object>(`SELECT status, checked, missing, orphans, repaired, started_at, finished_at, details FROM storage_sync_runs WHERE provider = $1 ORDER BY started_at DESC LIMIT 1`, [DRIVE_PROVIDER])
  const row = conn.rows[0]
  const n = (k: string) => Number(counts.rows[0][k] ?? 0)
  return {
    configured: driveOAuthConfigured(c),
    redirectUri: driveRedirectUri(c),
    rootUrl: row?.root_folder_id ? `https://drive.google.com/drive/folders/${row.root_folder_id}` : null,
    connection: row ? { status: row.status, account_email: row.account_email, scopes: row.scopes, extended: row.scopes.includes(DRIVE_SCOPE_EXTENDED), root_folder_id: row.root_folder_id, folders: row.folders, shared_drive_id: row.shared_drive_id, usage: row.usage, last_upload_at: row.last_upload_at, last_health_at: row.last_health_at, last_error: row.last_error, last_error_at: row.last_error_at, connected_by_email: row.connected_by_email, updated_at: row.updated_at } : null,
    counts: { total: n('total'), stored_in_drive: n('stored_in_drive'), staged: n('staged'), uploading: n('uploading'), upload_failed: n('upload_failed'), missing: n('missing') },
    lastSync: sync.rows[0] ?? null,
  }
}

/**
 * Reconciliation (background job): verifies every Drive-stored CV still exists (marks `missing` otherwise), re-verifies
 * previously missing files, and counts Drive files in the Resumes tree that no database row references (orphans are
 * reported, never deleted). One run at a time per provider.
 */
export async function reconcileDrive(db: Queryable, c: Config, triggeredBy: string | null, fetchImpl?: typeof fetch) {
  const running = await db.query(`SELECT 1 FROM storage_sync_runs WHERE provider = $1 AND status = 'running' AND started_at > now() - interval '30 minutes'`, [DRIVE_PROVIDER])
  if (running.rows[0]) throw conflict('A Drive reconciliation is already running.')
  const run = await db.query<{ id: string }>(`INSERT INTO storage_sync_runs (provider, triggered_by) VALUES ($1,$2) RETURNING id`, [DRIVE_PROVIDER, triggeredBy])
  const runId = run.rows[0].id
  const details: Record<string, unknown> = { missing: [] as string[], orphans: [] as { id: string; name: string }[], repaired: [] as string[] }
  let checked = 0, missing = 0, orphans = 0, repaired = 0
  try {
    const { drive, conn } = await driveClientFor(db, c, fetchImpl)
    const rows = await db.query<{ id: string; external_file_id: string; sha256: string; storage_status: string }>(`SELECT id, external_file_id, sha256, storage_status FROM resumes WHERE storage_provider = 'google_drive' AND external_file_id IS NOT NULL ORDER BY last_verified_at NULLS FIRST LIMIT 2000`)
    const known = new Set<string>()
    for (const r of rows.rows) {
      known.add(r.external_file_id)
      const meta = await drive.getMeta(r.external_file_id)
      checked++
      if (!meta || meta.trashed) {
        if (r.storage_status !== 'missing') { missing++; (details.missing as string[]).push(r.id) }
        await db.query(`UPDATE resumes SET storage_status = 'missing', storage_error = $2, last_verified_at = now() WHERE id = $1`, [r.id, meta ? 'File is in the Drive bin' : 'File no longer exists in Drive'])
      } else {
        if (r.storage_status === 'missing') { repaired++; (details.repaired as string[]).push(r.id) }
        await db.query(`UPDATE resumes SET storage_status = 'stored', storage_error = NULL, last_verified_at = now() WHERE id = $1`, [r.id])
      }
    }
    // orphans: files in any Resumes/YYYY/MM folder we know about that carry our tag but match no row
    for (const [key, folderId] of Object.entries(conn.folders)) {
      if (!key.startsWith('resumes/')) continue
      let pageToken: string | undefined
      do {
        const page = await drive.list(folderId, { pageToken, pageSize: 200 })
        for (const f of page.files) {
          if (f.mimeType === 'application/vnd.google-apps.folder' || known.has(f.id)) continue
          orphans++
          if ((details.orphans as unknown[]).length < 100) (details.orphans as { id: string; name: string }[]).push({ id: f.id, name: f.name })
        }
        pageToken = page.nextPageToken
      } while (pageToken)
    }
    await db.query(`UPDATE storage_sync_runs SET status = 'completed', checked = $2, missing = $3, orphans = $4, repaired = $5, details = $6, finished_at = now() WHERE id = $1`, [runId, checked, missing, orphans, repaired, JSON.stringify(details)])
    return { runId, checked, missing, orphans, repaired }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    await db.query(`UPDATE storage_sync_runs SET status = 'failed', checked = $2, missing = $3, orphans = $4, repaired = $5, details = $6, finished_at = now() WHERE id = $1`, [runId, checked, missing, orphans, repaired, JSON.stringify({ ...details, error: msg })])
    if (!(e instanceof DriveNotConnectedError)) await markDriveError(db, e)
    throw e
  }
}

export { DriveError, DriveNotConnectedError }
