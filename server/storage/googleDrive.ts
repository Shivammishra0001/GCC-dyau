/**
 * Minimal Google Drive API v3 client over `fetch`. Only the calls the Talent Data Bank needs: folders, multipart
 * upload with appProperties, metadata, download, trash/delete, list and quota. Written against the REST API (not the
 * googleapis Drive wrapper) so every request can be exercised with a fake HTTP server in unit tests and so no file
 * byte ever passes through a third-party abstraction we cannot inspect.
 *
 * Auth is injected: `getToken()` returns a bearer token (the OAuth2 client in services/talent/driveConnection.ts
 * refreshes it and persists rotations). Shared drives are supported with `supportsAllDrives` on every call.
 */
export type DriveAuth = { getToken(): Promise<string> }
export type DriveFile = {
  id: string
  name: string
  mimeType: string
  size?: string
  md5Checksum?: string
  parents?: string[]
  trashed?: boolean
  appProperties?: Record<string, string>
  createdTime?: string
  modifiedTime?: string
}
export type DriveAbout = { user: { emailAddress?: string; displayName?: string }; storageQuota: { limit?: string; usage?: string; usageInDrive?: string } }

export const FOLDER_MIME = 'application/vnd.google-apps.folder'
const FILE_FIELDS = 'id,name,mimeType,size,md5Checksum,parents,trashed,appProperties,createdTime,modifiedTime'

export class DriveError extends Error {
  status: number
  reason: string | null
  constructor(status: number, message: string, reason: string | null = null) {
    super(message)
    this.name = 'DriveError'
    this.status = status
    this.reason = reason
  }
  /** Token invalid / revoked / consent withdrawn: the connection must be re-authorised by an administrator. */
  get authFailure() { return this.status === 401 || this.reason === 'invalid_grant' }
}

/** Escapes a value for use inside a Drive `q` string literal. */
const q = (s: string) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`

export class DriveClient {
  private readonly auth: DriveAuth
  private readonly fetchImpl: typeof fetch
  private readonly base: string
  private readonly sharedDriveId: string | undefined
  constructor(auth: DriveAuth, opts: { fetchImpl?: typeof fetch; baseUrl?: string; sharedDriveId?: string | null } = {}) {
    this.auth = auth
    this.fetchImpl = opts.fetchImpl ?? fetch
    this.base = (opts.baseUrl ?? 'https://www.googleapis.com').replace(/\/$/, '')
    this.sharedDriveId = opts.sharedDriveId ?? undefined
  }

  private async request<T>(path: string, init: RequestInit & { query?: Record<string, string | undefined>; raw?: boolean; timeoutMs?: number } = {}): Promise<T> {
    const url = new URL(`${this.base}${path}`)
    url.searchParams.set('supportsAllDrives', 'true')
    for (const [k, v] of Object.entries(init.query ?? {})) if (v !== undefined) url.searchParams.set(k, v)
    const token = await this.auth.getToken()
    const headers = new Headers(init.headers)
    headers.set('authorization', `Bearer ${token}`)
    const res = await this.fetchImpl(url, { ...init, headers, signal: AbortSignal.timeout(init.timeoutMs ?? 60_000) })
    if (!res.ok) {
      const text = await res.text().catch(() => '')
      let reason: string | null = null
      let message = text.slice(0, 300)
      try {
        const j = JSON.parse(text) as { error?: { message?: string; errors?: { reason?: string }[]; status?: string } | string; error_description?: string }
        if (typeof j.error === 'string') { reason = j.error; message = j.error_description ?? j.error }
        else if (j.error) { message = j.error.message ?? message; reason = j.error.errors?.[0]?.reason ?? j.error.status ?? null }
      } catch { /* non-JSON body */ }
      throw new DriveError(res.status, `Google Drive ${res.status}: ${message || res.statusText}`, reason)
    }
    if (init.raw) return Buffer.from(await res.arrayBuffer()) as unknown as T
    if (res.status === 204) return undefined as T
    return (await res.json()) as T
  }

  /** Account and quota for the connected Google account. */
  about() { return this.request<DriveAbout>('/drive/v3/about', { query: { fields: 'user(emailAddress,displayName),storageQuota(limit,usage,usageInDrive)' } }) }

  /** Lists non-trashed children of a folder (one page). */
  async list(parentId: string, opts: { pageToken?: string; pageSize?: number; extraQ?: string } = {}) {
    const query = [`${q(parentId)} in parents`, 'trashed = false', opts.extraQ].filter(Boolean).join(' and ')
    return this.request<{ files: DriveFile[]; nextPageToken?: string }>('/drive/v3/files', {
      query: { q: query, fields: `nextPageToken,files(${FILE_FIELDS})`, pageSize: String(opts.pageSize ?? 100), pageToken: opts.pageToken, includeItemsFromAllDrives: 'true', ...this.corpora() },
    })
  }

  private corpora(): Record<string, string | undefined> {
    return this.sharedDriveId ? { corpora: 'drive', driveId: this.sharedDriveId } : {}
  }

  async findFolder(name: string, parentId: string | null) {
    const parts = [`name = ${q(name)}`, `mimeType = ${q(FOLDER_MIME)}`, 'trashed = false', parentId ? `${q(parentId)} in parents` : null].filter(Boolean)
    const r = await this.request<{ files: DriveFile[] }>('/drive/v3/files', { query: { q: parts.join(' and '), fields: `files(${FILE_FIELDS})`, pageSize: '10', includeItemsFromAllDrives: 'true', ...this.corpora() } })
    return r.files[0] ?? null
  }

  createFolder(name: string, parentId: string | null) {
    const parents = parentId ? [parentId] : this.sharedDriveId ? [this.sharedDriveId] : undefined
    return this.request<DriveFile>('/drive/v3/files', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, mimeType: FOLDER_MIME, parents }), query: { fields: FILE_FIELDS } })
  }

  /** Finds or creates a folder; safe to call repeatedly (a retried job must not create a second folder). */
  async ensureFolder(name: string, parentId: string | null) {
    return (await this.findFolder(name, parentId)) ?? (await this.createFolder(name, parentId))
  }

  /** Files carrying an appProperty, e.g. `resumeId` — the retry-safe way to detect an upload that already completed. */
  async findByAppProperty(key: string, value: string) {
    const r = await this.request<{ files: DriveFile[] }>('/drive/v3/files', {
      query: { q: `appProperties has { key=${q(key)} and value=${q(value)} } and trashed = false`, fields: `files(${FILE_FIELDS})`, pageSize: '10', includeItemsFromAllDrives: 'true', ...this.corpora() },
    })
    return r.files
  }

  /** Multipart upload (metadata + bytes in one request; fine for files ≤ a few MB, which CVs are). */
  upload(input: { name: string; mimeType: string; parentId: string; buffer: Buffer; appProperties?: Record<string, string>; description?: string }) {
    const boundary = `gcc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
    const meta = JSON.stringify({ name: input.name, parents: [input.parentId], appProperties: input.appProperties, description: input.description })
    const body = Buffer.concat([
      Buffer.from(`--${boundary}\r\ncontent-type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\ncontent-type: ${input.mimeType}\r\n\r\n`, 'utf8'),
      input.buffer,
      Buffer.from(`\r\n--${boundary}--`, 'utf8'),
    ])
    return this.request<DriveFile>('/upload/drive/v3/files', { method: 'POST', headers: { 'content-type': `multipart/related; boundary=${boundary}`, 'content-length': String(body.length) }, body, query: { uploadType: 'multipart', fields: FILE_FIELDS }, timeoutMs: 120_000 })
  }

  /** Metadata, or null when the file no longer exists (404). Trashed files are returned with `trashed: true`. */
  async getMeta(id: string): Promise<DriveFile | null> {
    try {
      return await this.request<DriveFile>(`/drive/v3/files/${encodeURIComponent(id)}`, { query: { fields: FILE_FIELDS } })
    } catch (e) {
      if (e instanceof DriveError && e.status === 404) return null
      throw e
    }
  }

  download(id: string) { return this.request<Buffer>(`/drive/v3/files/${encodeURIComponent(id)}`, { query: { alt: 'media' }, raw: true, timeoutMs: 120_000 }) }

  /** Moves a file to the Drive bin (recoverable for 30 days). Idempotent: an already-missing file is not an error. */
  async trash(id: string) {
    try {
      await this.request<DriveFile>(`/drive/v3/files/${encodeURIComponent(id)}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ trashed: true }), query: { fields: 'id,trashed' } })
    } catch (e) {
      if (!(e instanceof DriveError && e.status === 404)) throw e
    }
  }

  /** Permanent deletion (used for right-to-erasure requests). Idempotent on 404. */
  async delete(id: string) {
    try {
      await this.request<void>(`/drive/v3/files/${encodeURIComponent(id)}`, { method: 'DELETE' })
    } catch (e) {
      if (!(e instanceof DriveError && e.status === 404)) throw e
    }
  }

  /** Moves a file to another folder (archive / restore). */
  move(id: string, fromParent: string, toParent: string) {
    return this.request<DriveFile>(`/drive/v3/files/${encodeURIComponent(id)}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: '{}', query: { addParents: toParent, removeParents: fromParent, fields: FILE_FIELDS } })
  }
}

/** Walks a folder path (creating missing segments) and returns the id of the last one. */
export async function ensureFolderPath(drive: DriveClient, rootId: string | null, segments: string[]) {
  let parent = rootId
  for (const name of segments) parent = (await drive.ensureFolder(name, parent)).id
  if (!parent) throw new Error('ensureFolderPath needs at least one segment or a root id')
  return parent
}
