import { google } from 'googleapis'
import type { Config } from '../config.js'
import type { Queryable } from '../db/pool.js'
import { makeCipher } from '../lib/crypto.js'
import { DriveClient, DriveError } from './googleDrive.js'

/**
 * Organisation-level Google Drive connection (one row in storage_connections, provider = 'google_drive').
 * Tokens are AES-GCM encrypted with TOKEN_ENCRYPTION_KEY (or SESSION_SECRET) and never leave the server.
 * Lives in the storage layer so storage/index.ts can read Drive-backed files without importing services.
 */
export type StorageConnectionRow = {
  id: string
  provider: 'google_drive'
  status: 'connected' | 'disconnected' | 'error' | 'revoked'
  account_email: string | null
  access_token_enc: string | null
  refresh_token_enc: string | null
  token_expiry: Date | null
  scopes: string[]
  root_folder_id: string | null
  folders: Record<string, string>
  shared_drive_id: string | null
  settings: Record<string, unknown>
  usage: { limit: string | null; usage: string | null; usageInDrive: string | null; at: string } | null
  last_upload_at: Date | null
  last_health_at: Date | null
  last_error: string | null
  last_error_at: Date | null
  connected_by: string | null
  created_at: Date
  updated_at: Date
}

export const DRIVE_PROVIDER = 'google_drive' as const
export const driveCipher = (c: Config) => makeCipher(c.TOKEN_ENCRYPTION_KEY ?? c.SESSION_SECRET)
export const driveRedirectUri = (c: Config) => `${c.PUBLIC_ORIGIN ?? 'http://localhost:5173'}/api/admin/integrations/drive/callback`
export const driveOAuthClient = (c: Config) => new google.auth.OAuth2(c.GOOGLE_CLIENT_ID, c.GOOGLE_CLIENT_SECRET, driveRedirectUri(c))

export class DriveNotConnectedError extends Error {
  constructor(message = 'Google Drive is not connected. An administrator must connect it under Admin → Integrations.') {
    super(message)
    this.name = 'DriveNotConnectedError'
  }
}

export async function loadDriveConnection(db: Queryable) {
  const r = await db.query<StorageConnectionRow>('SELECT * FROM storage_connections WHERE provider = $1', [DRIVE_PROVIDER])
  return r.rows[0] ?? null
}

/** Records a failure on the connection; an auth failure (revoked consent, invalid refresh token) flips the status to `revoked`. */
export async function markDriveError(db: Queryable, e: unknown) {
  const msg = (e instanceof Error ? e.message : String(e)).slice(0, 500)
  const revoked = e instanceof DriveError && e.authFailure || /invalid_grant|invalid_rapt/i.test(msg)
  await db.query(
    `UPDATE storage_connections SET last_error = $2, last_error_at = now(), status = CASE WHEN $3 THEN 'revoked' ELSE status END WHERE provider = $1`,
    [DRIVE_PROVIDER, msg, revoked],
  )
  return revoked
}

/**
 * Builds an authenticated Drive client from the stored connection. Access-token rotations are persisted by the
 * google-auth-library `tokens` event. Throws DriveNotConnectedError when no usable connection exists.
 */
export async function driveClientFor(db: Queryable, c: Config, fetchImpl?: typeof fetch) {
  const conn = await loadDriveConnection(db)
  if (!conn || conn.status === 'disconnected' || conn.status === 'revoked' || !conn.refresh_token_enc) {
    throw new DriveNotConnectedError(conn?.status === 'revoked' ? 'Google Drive access was revoked. An administrator must reconnect it under Admin → Integrations.' : undefined)
  }
  if (!c.GOOGLE_CLIENT_ID || !c.GOOGLE_CLIENT_SECRET) throw new DriveNotConnectedError('Google OAuth client is not configured (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET).')
  const k = driveCipher(c)
  const client = driveOAuthClient(c)
  client.setCredentials({
    access_token: conn.access_token_enc ? k.decrypt(conn.access_token_enc) : undefined,
    refresh_token: k.decrypt(conn.refresh_token_enc),
    expiry_date: conn.token_expiry ? new Date(conn.token_expiry).getTime() : undefined,
  })
  client.on('tokens', (t) => {
    if (!t.access_token) return
    void db.query('UPDATE storage_connections SET access_token_enc = $2, token_expiry = $3, refresh_token_enc = COALESCE($4, refresh_token_enc) WHERE provider = $1', [DRIVE_PROVIDER, k.encrypt(t.access_token), t.expiry_date ? new Date(t.expiry_date) : null, t.refresh_token ? k.encrypt(t.refresh_token) : null]).catch(() => {})
  })
  const getToken = async () => {
    try {
      const t = await client.getAccessToken()
      if (!t.token) throw new DriveError(401, 'Google did not return an access token', 'invalid_grant')
      return t.token
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      if (e instanceof DriveError) throw e
      throw new DriveError(/invalid_grant/i.test(msg) ? 401 : 502, `Google token refresh failed: ${msg}`, /invalid_grant/i.test(msg) ? 'invalid_grant' : null)
    }
  }
  const drive = new DriveClient({ getToken }, { fetchImpl, sharedDriveId: conn.shared_drive_id ?? c.GOOGLE_SHARED_DRIVE_ID ?? null })
  return { drive, conn }
}
