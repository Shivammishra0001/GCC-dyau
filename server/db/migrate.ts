import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Pool } from 'pg'

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'migrations')

/**
 * Minimal forward-only SQL migration runner. Each file runs once inside a transaction and is
 * recorded in schema_migrations. Files are applied in filename order (0001_, 0002_ ...).
 */
export async function runMigrations(pool: Pool, log: (m: string) => void = () => {}) {
  await pool.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())')
  const applied = new Set((await pool.query<{ name: string }>('SELECT name FROM schema_migrations')).rows.map((r) => r.name))
  const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort()
  for (const file of files) {
    if (applied.has(file)) continue
    const sql = await readFile(path.join(dir, file), 'utf8')
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      await client.query(sql)
      await client.query('INSERT INTO schema_migrations(name) VALUES ($1)', [file])
      await client.query('COMMIT')
      log(`applied ${file}`)
    } catch (e) {
      await client.query('ROLLBACK')
      throw new Error(`migration ${file} failed: ${(e as Error).message}`)
    } finally {
      client.release()
    }
  }
  return files.filter((f) => !applied.has(f))
}
