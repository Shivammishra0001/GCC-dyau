import { describe, expect, it } from 'vitest'
import { loadConfig } from '../config.js'
import type { Queryable } from '../db/pool.js'
import { createStorage, providerForKey, sha256 } from './index.js'

const cfg = (extra: Record<string, string>) => loadConfig({ DATABASE_URL: 'postgresql://x', SESSION_SECRET: 's'.repeat(32), ...extra })

/** Records every SQL statement; serves resume_blobs reads from what was inserted. */
function fakeDb() {
  const blobs = new Map<string, Buffer>()
  const sql: { text: string; params: unknown[] }[] = []
  const db = {
    query: async (text: string, params: unknown[] = []) => {
      sql.push({ text, params })
      if (/INSERT INTO resume_blobs/.test(text)) { blobs.set(String(params[0]), params[1] as Buffer); return { rows: [], rowCount: 1 } }
      if (/SELECT data FROM resume_blobs/.test(text)) { const b = blobs.get(String(params[0])); return { rows: b ? [{ data: b }] : [], rowCount: b ? 1 : 0 } }
      if (/DELETE FROM resume_blobs/.test(text)) { blobs.delete(String(params[0])); return { rows: [], rowCount: 1 } }
      if (/FROM storage_connections/.test(text)) return { rows: [], rowCount: 0 }
      return { rows: [], rowCount: 0 }
    },
  } as unknown as Queryable
  return { db, blobs, sql }
}

describe('storage router', () => {
  it('maps keys to the provider that wrote them regardless of the current primary', () => {
    expect(providerForKey('db:abc.pdf')).toBe('db')
    expect(providerForKey('dbdoc:abc.pdf')).toBe('db')
    expect(providerForKey('gdrive:1AbC_xyz')).toBe('google_drive')
    expect(providerForKey('resumes/0123abcd.pdf')).toBe('s3')
    expect(providerForKey('job-documents/0123abcd.docx')).toBe('s3')
    expect(providerForKey('0123abcd.pdf')).toBe('local')
  })

  it('google_drive stages CVs in resume_blobs and flags them for the background upload', async () => {
    const { db, blobs } = fakeDb()
    const storage = createStorage(cfg({ RESUME_STORAGE_PROVIDER: 'google_drive' }))
    const buf = Buffer.from('%PDF-1.4 hello')
    const out = await storage.put(buf, '.pdf', db, 'resume-1')
    expect(out).toEqual({ key: 'db:resume-1.pdf', provider: 'db', sha256: sha256(buf), staged: true })
    expect(blobs.get('resume-1')).toEqual(buf)
    // the staged copy is readable through the router while the upload is pending
    expect(await storage.get('db:resume-1.pdf', db)).toEqual(buf)
  })

  it('google_drive keeps uploaded job descriptions in the database (not staged, not sent to Drive)', async () => {
    const { db } = fakeDb()
    const storage = createStorage(cfg({ RESUME_STORAGE_PROVIDER: 'google_drive' }))
    const out = await storage.put(Buffer.from('%PDF-1.4 jd'), '.pdf', db, 'doc-1', 'job_document')
    expect(out.key).toBe('dbdoc:doc-1.pdf')
    expect(out.staged).toBeUndefined()
  })

  it('reading a Drive key without a connection fails with a clear, non-fatal error', async () => {
    const { db } = fakeDb()
    const storage = createStorage(cfg({ RESUME_STORAGE_PROVIDER: 'google_drive', GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret' }))
    await expect(storage.get('gdrive:file-1', db)).rejects.toThrow(/Google Drive is not connected/)
  })

  it('a db primary can still read Drive-prefixed keys via the router (provider switch keeps old files reachable)', async () => {
    const { db } = fakeDb()
    const storage = createStorage(cfg({ RESUME_STORAGE_PROVIDER: 'db', GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret' }))
    await expect(storage.get('gdrive:file-1', db)).rejects.toThrow(/not connected/)
    await expect(storage.get('resumes/abc.pdf', db)).rejects.toThrow(/S3 bucket/)
  })
})
