import { createHash } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3'
import type { Config } from '../config.js'
import type { Queryable } from '../db/pool.js'
import { randomHex } from '../lib/ids.js'

export type StoredFile = { key: string; provider: 'local' | 'db' | 's3'; sha256: string }

/**
 * Resume storage abstraction. Keys are random identifiers (never the original filename) and
 * files are never placed under a web-served directory.
 *  - local: private directory on disk (development; ephemeral on most PaaS hosts)
 *  - db:    BYTEA in resume_blobs (survives PaaS redeploys; costs DB storage and memory per read — fine ≤ 10 MB files, modest volumes)
 *  - s3:    any S3-compatible bucket (DigitalOcean Spaces, AWS S3) with private ACL; reads are streamed through the API so no public URL ever exists
 */
export type StoredKind = 'resume' | 'job_document'
export interface ResumeStorage {
  /** `kind` selects the blob table (db) / key prefix (s3); `ownerId` is the resume or job_document row id. */
  put(buffer: Buffer, ext: string, db: Queryable, ownerId: string, kind?: StoredKind): Promise<StoredFile>
  get(key: string, db: Queryable): Promise<Buffer>
  remove(key: string, db: Queryable): Promise<void>
}

export const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex')

class LocalStorage implements ResumeStorage {
  private dir: string
  constructor(dir: string) {
    this.dir = dir
  }
  private resolve(key: string) {
    const p = path.resolve(this.dir, key)
    if (!p.startsWith(path.resolve(this.dir) + path.sep)) throw new Error('invalid storage key')
    return p
  }
  async put(buffer: Buffer, ext: string) {
    await mkdir(this.dir, { recursive: true })
    const key = `${randomHex(16)}${ext}`
    await writeFile(this.resolve(key), buffer, { mode: 0o600 })
    return { key, provider: 'local' as const, sha256: sha256(buffer) }
  }
  get(key: string) {
    return readFile(this.resolve(key))
  }
  async remove(key: string) {
    await rm(this.resolve(key), { force: true })
  }
}

/** Keys: `db:<resumeId>.pdf` → resume_blobs, `dbdoc:<documentId>.pdf` → job_document_blobs. */
const blobTable = (key: string) => (key.startsWith('dbdoc:') ? { table: 'job_document_blobs', col: 'document_id', id: key.slice(6) } : { table: 'resume_blobs', col: 'resume_id', id: key.slice(3) })
class DbStorage implements ResumeStorage {
  async put(buffer: Buffer, ext: string, db: Queryable, ownerId: string, kind: StoredKind = 'resume') {
    const key = `${kind === 'job_document' ? 'dbdoc' : 'db'}:${ownerId}${ext}`
    const t = blobTable(key)
    await db.query(`INSERT INTO ${t.table} (${t.col}, data) VALUES ($1, $2)`, [ownerId, buffer])
    return { key, provider: 'db' as const, sha256: sha256(buffer) }
  }
  async get(key: string, db: Queryable) {
    const t = blobTable(key)
    const r = await db.query<{ data: Buffer }>(`SELECT data FROM ${t.table} WHERE ${t.col} = $1`, [t.id.replace(/\.[a-z0-9]+$/i, '')])
    if (!r.rows[0]) throw new Error('blob missing')
    return r.rows[0].data
  }
  async remove(key: string, db: Queryable) {
    const t = blobTable(key)
    await db.query(`DELETE FROM ${t.table} WHERE ${t.col} = $1`, [t.id.replace(/\.[a-z0-9]+$/i, '')])
  }
}

class S3Storage implements ResumeStorage {
  private client: S3Client
  private bucket: string
  constructor(bucket: string, region: string | undefined, endpoint: string | undefined, accessKeyId: string, secretAccessKey: string) {
    this.bucket = bucket
    this.client = new S3Client({ region: region ?? 'us-east-1', endpoint, forcePathStyle: Boolean(endpoint), credentials: { accessKeyId, secretAccessKey } })
  }
  async put(buffer: Buffer, ext: string, _db: Queryable, _ownerId: string, kind: StoredKind = 'resume') {
    const key = `${kind === 'job_document' ? 'job-documents' : 'resumes'}/${randomHex(16)}${ext}`
    await this.client.send(new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: buffer, ACL: 'private', ServerSideEncryption: 'AES256' }))
    return { key, provider: 's3' as const, sha256: sha256(buffer) }
  }
  async get(key: string) {
    const r = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }))
    return Buffer.from(await r.Body!.transformToByteArray())
  }
  async remove(key: string) {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }))
  }
}

export function createStorage(config: Config): ResumeStorage {
  switch (config.RESUME_STORAGE_PROVIDER) {
    case 'db':
      return new DbStorage()
    case 's3':
      return new S3Storage(config.RESUME_STORAGE_BUCKET!, config.RESUME_STORAGE_REGION, config.RESUME_STORAGE_ENDPOINT, config.RESUME_STORAGE_ACCESS_KEY!, config.RESUME_STORAGE_SECRET_KEY!)
    default:
      return new LocalStorage(config.RESUME_STORAGE_DIR)
  }
}
