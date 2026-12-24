import { describe, expect, test } from 'vitest'
import type { AppContext } from '../context.js'
import { featureKeys, featureMap, requireFeature, setFeature } from './features.js'

type Row = { key: string; enabled: boolean }
const fakeDb = (rows: Row[]) => {
  const calls: string[] = []
  const db = {
    calls,
    query: async (sql: string, params?: unknown[]) => {
      calls.push(sql)
      if (sql.startsWith('SELECT key, enabled')) return { rows, rowCount: rows.length }
      if (sql.startsWith('UPDATE feature_flags')) { const r = rows.find((x) => x.key === params?.[0]); if (r) r.enabled = params?.[1] as boolean; return { rows: [], rowCount: r ? 1 : 0 } }
      if (sql.includes('FROM feature_flags f')) return { rows: rows.map((r) => ({ ...r, description: '', updated_at: '', updated_by_email: null })), rowCount: rows.length }
      if (sql.startsWith('INSERT INTO activity_logs')) return { rows: [], rowCount: 1 }
      throw new Error(`unexpected sql: ${sql.slice(0, 40)}`)
    },
  }
  return db
}

describe('feature flags', () => {
  test('the key list matches the migration seed count', () => {
    expect(featureKeys).toHaveLength(15)
  })

  test('featureMap caches briefly and setFeature invalidates the cache', async () => {
    const db = fakeDb([{ key: 'payroll', enabled: false }])
    expect((await featureMap(db as never)).payroll).toBe(false)
    await featureMap(db as never)
    expect(db.calls.filter((c) => c.startsWith('SELECT key, enabled'))).toHaveLength(1)
    await setFeature(db as never, 'payroll', true, '00000000-0000-0000-0000-000000000000')
    expect((await featureMap(db as never)).payroll).toBe(true)
  })

  test('unknown keys are refused', async () => {
    const db = fakeDb([])
    await expect(setFeature(db as never, 'drop_table', true, 'x')).rejects.toMatchObject({ status: 404 })
  })

  test('requireFeature blocks a switched-off module with a 403 and lets an enabled one through', async () => {
    const db = fakeDb([{ key: 'payroll', enabled: false }, { key: 'clients', enabled: true }])
    const ctx = { db } as unknown as AppContext
    const outcome = async (key: 'payroll' | 'clients') => new Promise<unknown>((resolve) => requireFeature(ctx, key)({} as never, {} as never, (e?: unknown) => resolve(e)))
    expect(await outcome('payroll')).toMatchObject({ status: 403 })
    expect(await outcome('clients')).toBeUndefined()
  })
})
