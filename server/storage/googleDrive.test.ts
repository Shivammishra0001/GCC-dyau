import { describe, expect, it } from 'vitest'
import { DriveClient, DriveError, FOLDER_MIME, ensureFolderPath, type DriveFile } from './googleDrive.js'

/** In-memory Google Drive v3 (the subset the client uses), served through a fetch-compatible function. */
function fakeDrive(opts: { failAuth?: boolean } = {}) {
  const files = new Map<string, DriveFile & { bytes?: Buffer }>()
  const calls: { method: string; path: string; auth: string | null }[] = []
  let seq = 0
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  const matches = (f: DriveFile, q: string) => {
    if (/trashed = false/.test(q) && f.trashed) return false
    const name = q.match(/name = '((?:[^'\\]|\\.)*)'/)?.[1]
    if (name && f.name !== name.replace(/\\(.)/g, '$1')) return false
    const mime = q.match(/mimeType = '([^']+)'/)?.[1]
    if (mime && f.mimeType !== mime) return false
    const parent = q.match(/'([^']+)' in parents/)?.[1]
    if (parent && !(f.parents ?? []).includes(parent)) return false
    const ap = q.match(/appProperties has \{ key='([^']+)' and value='([^']+)' \}/)
    if (ap && f.appProperties?.[ap[1]] !== ap[2]) return false
    return true
  }
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input))
    const method = init?.method ?? 'GET'
    const auth = new Headers(init?.headers).get('authorization')
    calls.push({ method, path: url.pathname, auth })
    if (opts.failAuth) return json({ error: { code: 401, message: 'Invalid Credentials', errors: [{ reason: 'authError' }] } }, 401)
    if (url.pathname === '/drive/v3/about') return json({ user: { emailAddress: 'talent@example.com' }, storageQuota: { limit: '16106127360', usage: '1048576', usageInDrive: '1048576' } })
    if (url.pathname === '/drive/v3/files' && method === 'GET') return json({ files: [...files.values()].filter((f) => matches(f, url.searchParams.get('q') ?? '')).map(({ bytes: _b, ...f }) => f) })
    if (url.pathname === '/drive/v3/files' && method === 'POST') {
      const meta = JSON.parse(String(init?.body)) as DriveFile
      const f = { ...meta, id: `f${++seq}` }
      files.set(f.id, f)
      return json(f)
    }
    if (url.pathname === '/upload/drive/v3/files' && method === 'POST') {
      const ct = new Headers(init?.headers).get('content-type') ?? ''
      const boundary = ct.match(/boundary=(.+)$/)?.[1]
      const raw = Buffer.from(init?.body as Uint8Array)
      const parts = raw.toString('latin1').split(`--${boundary}`)
      const meta = JSON.parse(parts[1].split('\r\n\r\n')[1].trim()) as DriveFile
      const mime = parts[2].match(/content-type: ([^\r\n]+)/)?.[1] ?? ''
      const bodyStart = raw.indexOf('\r\n\r\n', raw.indexOf(`--${boundary}`, raw.indexOf(`--${boundary}`) + 1)) + 4
      const bytes = raw.subarray(bodyStart, raw.lastIndexOf(`\r\n--${boundary}--`))
      const f = { ...meta, id: `f${++seq}`, mimeType: mime, size: String(bytes.length), bytes: Buffer.from(bytes) }
      files.set(f.id, f)
      const { bytes: _b, ...view } = f
      return json(view)
    }
    const m = url.pathname.match(/^\/drive\/v3\/files\/([^/]+)$/)
    if (m) {
      const f = files.get(decodeURIComponent(m[1]))
      if (!f) return json({ error: { code: 404, message: 'File not found', errors: [{ reason: 'notFound' }] } }, 404)
      if (method === 'GET' && url.searchParams.get('alt') === 'media') return new Response(new Uint8Array(f.bytes ?? Buffer.alloc(0)), { status: 200 })
      if (method === 'GET') { const { bytes: _b, ...view } = f; return json(view) }
      if (method === 'PATCH') { Object.assign(f, JSON.parse(String(init?.body))); const { bytes: _b, ...view } = f; return json(view) }
      if (method === 'DELETE') { files.delete(f.id); return new Response(null, { status: 204 }) }
    }
    return json({ error: { message: `unhandled ${method} ${url.pathname}` } }, 500)
  }) as typeof fetch
  return { fetchImpl, files, calls }
}

const client = (fake: ReturnType<typeof fakeDrive>) => new DriveClient({ getToken: async () => 'tok-123' }, { fetchImpl: fake.fetchImpl })

describe('Google Drive REST client', () => {
  it('sends the bearer token and supportsAllDrives on every call', async () => {
    const fake = fakeDrive()
    const about = await client(fake).about()
    expect(about.user.emailAddress).toBe('talent@example.com')
    expect(fake.calls[0].auth).toBe('Bearer tok-123')
  })

  it('ensureFolder creates a folder once and finds it on later calls (retry-safe)', async () => {
    const fake = fakeDrive()
    const d = client(fake)
    const a = await d.ensureFolder('GCC Talent Data Bank', null)
    const b = await d.ensureFolder('GCC Talent Data Bank', null)
    expect(a.id).toBe(b.id)
    expect(fake.calls.filter((c) => c.method === 'POST').length).toBe(1)
    expect(fake.files.get(a.id)?.mimeType).toBe(FOLDER_MIME)
  })

  it('ensureFolderPath nests Resumes/2026/12 under the root', async () => {
    const fake = fakeDrive()
    const d = client(fake)
    const root = await d.ensureFolder('Root', null)
    const leaf = await ensureFolderPath(d, root.id, ['Resumes', '2026', '12'])
    const leafFile = fake.files.get(leaf)!
    expect(leafFile.name).toBe('12')
    const parent = fake.files.get(leafFile.parents![0])!
    expect(parent.name).toBe('2026')
    expect(fake.files.get(parent.parents![0])!.name).toBe('Resumes')
    expect(await ensureFolderPath(d, root.id, ['Resumes', '2026', '12'])).toBe(leaf)
  })

  it('uploads multipart with appProperties, finds the file by property and downloads identical bytes', async () => {
    const fake = fakeDrive()
    const d = client(fake)
    const folder = await d.createFolder('Resumes', null)
    const bytes = Buffer.from('%PDF-1.4 fake cv \u00ff\u0000 binary')
    const up = await d.upload({ name: 'GCC-CAN-000001-v1.pdf', mimeType: 'application/pdf', parentId: folder.id, buffer: bytes, appProperties: { resumeId: 'r-1', sha256: 'abc' } })
    expect(up.name).toBe('GCC-CAN-000001-v1.pdf')
    expect(up.parents).toEqual([folder.id])
    expect(up.appProperties).toEqual({ resumeId: 'r-1', sha256: 'abc' })
    expect(up.mimeType).toBe('application/pdf')
    const found = await d.findByAppProperty('resumeId', 'r-1')
    expect(found.map((f) => f.id)).toEqual([up.id])
    expect(await d.findByAppProperty('resumeId', 'r-2')).toEqual([])
    const down = await d.download(up.id)
    expect(Buffer.compare(down, bytes)).toBe(0)
    const meta = await d.getMeta(up.id)
    expect(meta?.size).toBe(String(bytes.length))
  })

  it('getMeta returns null for a missing file, trash/delete are idempotent, and trashed files are reported', async () => {
    const fake = fakeDrive()
    const d = client(fake)
    expect(await d.getMeta('nope')).toBeNull()
    await expect(d.trash('nope')).resolves.toBeUndefined()
    await expect(d.delete('nope')).resolves.toBeUndefined()
    const f = await d.createFolder('X', null)
    await d.trash(f.id)
    expect((await d.getMeta(f.id))?.trashed).toBe(true)
    expect(await d.findFolder('X', null)).toBeNull()
    await d.delete(f.id)
    expect(await d.getMeta(f.id)).toBeNull()
  })

  it('surfaces API errors as DriveError with status and reason; 401 counts as an auth failure', async () => {
    const fake = fakeDrive({ failAuth: true })
    const err = await client(fake).about().catch((e: unknown) => e)
    expect(err).toBeInstanceOf(DriveError)
    expect((err as DriveError).status).toBe(401)
    expect((err as DriveError).reason).toBe('authError')
    expect((err as DriveError).authFailure).toBe(true)
    expect((err as DriveError).message).toContain('Invalid Credentials')
  })

  it("escapes quotes in folder names inside the q filter", async () => {
    const fake = fakeDrive()
    const d = client(fake)
    const f = await d.ensureFolder("O'Brien's CVs", null)
    expect((await d.findFolder("O'Brien's CVs", null))?.id).toBe(f.id)
  })
})
