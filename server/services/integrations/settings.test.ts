import { describe, expect, it } from 'vitest'
import { loadConfig } from '../../config.js'
import type { Queryable } from '../../db/pool.js'
import { createStorage } from '../../storage/index.js'
import { MemorySettingsStore, SettingsManager } from './settings.js'

const baseEnv = { DATABASE_URL: 'postgresql://x', SESSION_SECRET: 's'.repeat(32), AI_BASE_URL: 'http://127.0.0.1:11434', AI_MODEL: 'qwen3:8b', EMAIL_PROVIDER: 'none' }
const db = { query: async (sql: string) => (/count\(\*\)/.test(sql) ? { rows: [{ n: '0', failed: '0', resumes: '0', docs: '0' }], rowCount: 1 } : { rows: [], rowCount: 0 }) } as unknown as Queryable
const noFetch = (async () => { throw new Error('offline') }) as typeof fetch
const host = (env = baseEnv) => { const config = loadConfig(env); return { config, db, storage: createStorage(config) } }
const make = async (env: Record<string, string> = baseEnv, store = new MemorySettingsStore()) => { const h = host(env); const m = new SettingsManager(h, env, store, { fetchImpl: noFetch }); await m.init(); return { m, h, store } }

describe('integration settings', () => {
  it('dashboard values override the environment and are reported with their source; secrets are never returned', async () => {
    const { m, h, store } = await make()
    const { changed } = await m.save('ai', { AI_MODEL: 'qwen2.5:7b', AI_API_KEY: 'hf_secret_123' }, 'admin-1')
    expect(changed.sort()).toEqual(['AI_API_KEY', 'AI_MODEL'])
    expect(h.config.AI_MODEL).toBe('qwen2.5:7b') // applied in place, no restart
    expect(h.config.AI_API_KEY).toBe('hf_secret_123')
    const stored = store.rows.get('AI_API_KEY')!
    expect(stored.is_secret).toBe(true)
    expect(stored.value_enc).not.toContain('hf_secret_123') // encrypted at rest
    const view = (await m.describe()).integrations.find((i) => i.id === 'ai')!
    const f = Object.fromEntries(view.fields.map((x) => [x.key, x]))
    expect(f.AI_MODEL).toMatchObject({ source: 'dashboard', set: true, value: 'qwen2.5:7b' })
    expect(f.AI_BASE_URL).toMatchObject({ source: 'environment', set: true, value: 'http://127.0.0.1:11434' })
    expect(f.AI_PROVIDER).toMatchObject({ source: 'default', set: true, value: 'auto' })
    expect(f.AI_API_KEY).toMatchObject({ source: 'dashboard', set: true, value: null })
    expect(JSON.stringify(view)).not.toContain('hf_secret_123')
    expect(view.lastChangedBy).toBe('admin-1')
  })
  it('an empty secret keeps the stored one, null clears it, and clearing a text value falls back to the environment', async () => {
    const { m, h } = await make()
    await m.save('ai', { AI_API_KEY: 'k1', AI_MODEL: 'other' }, null)
    await m.save('ai', { AI_API_KEY: '' }, null)
    expect(h.config.AI_API_KEY).toBe('k1')
    await m.save('ai', { AI_API_KEY: null, AI_MODEL: '' }, null)
    expect(h.config.AI_API_KEY).toBeUndefined()
    expect(h.config.AI_MODEL).toBe('qwen3:8b') // environment again
    expect(m.sourceOf('AI_MODEL')).toBe('environment')
  })
  it('validates with the same rules as the environment and never applies an invalid set', async () => {
    const { m, h } = await make()
    await expect(m.save('ai', { AI_TIMEOUT_MS: 'soon' }, null)).rejects.toThrow(/must be a number/)
    await expect(m.save('ai', { AI_BASE_URL: 'localhost:11434' }, null)).rejects.toThrow(/http/)
    await expect(m.save('email', { ADMIN_NOTIFY_EMAIL: 'nope' }, null)).rejects.toThrow(/email/)
    await expect(m.save('email', { EMAIL_PROVIDER: 'sendgrid' }, null)).rejects.toThrow(/not an option/)
    await expect(m.save('storage', { RESUME_STORAGE_PROVIDER: 's3' }, null)).rejects.toThrow(/requires RESUME_STORAGE_BUCKET/)
    await expect(m.save('ai', { EMAIL_FROM: 'x' }, null)).rejects.toThrow(/does not belong/)
    expect(h.config.RESUME_STORAGE_PROVIDER).toBe('local')
  })
  it('rebuilds the storage client when storage settings change and resets back to the environment', async () => {
    const { m, h } = await make()
    const before = h.storage
    await m.save('storage', { RESUME_STORAGE_PROVIDER: 'db' }, null)
    expect(h.config.RESUME_STORAGE_PROVIDER).toBe('db')
    expect(h.storage).not.toBe(before)
    const { changed } = await m.reset('storage', null)
    expect(changed).toEqual(['RESUME_STORAGE_PROVIDER'])
    expect(h.config.RESUME_STORAGE_PROVIDER).toBe('local')
  })
  it('INTEGRATION_SETTINGS=env ignores stored values and refuses dashboard writes', async () => {
    const store = new MemorySettingsStore()
    const a = await make(baseEnv, store)
    await a.m.save('ai', { AI_MODEL: 'from-dashboard' }, null)
    const b = await make({ ...baseEnv, INTEGRATION_SETTINGS: 'env' }, store)
    expect(b.m.mode).toBe('env')
    expect(b.h.config.AI_MODEL).toBe('qwen3:8b')
    await expect(b.m.save('ai', { AI_MODEL: 'x' }, null)).rejects.toThrow(/locked/)
    await expect(b.m.reset('ai', null)).rejects.toThrow(/locked/)
  })
  it('another process picks up changes through the version counter', async () => {
    const store = new MemorySettingsStore()
    const a = await make(baseEnv, store)
    const b = await make(baseEnv, store)
    await a.m.save('ai', { AI_MODEL: 'shared' }, null)
    expect(b.h.config.AI_MODEL).toBe('qwen3:8b')
    await b.m.init() // what watch() does when the version differs
    expect(b.h.config.AI_MODEL).toBe('shared')
  })
  it('ignores rows encrypted with a different key instead of crashing', async () => {
    const store = new MemorySettingsStore()
    const a = await make({ ...baseEnv, TOKEN_ENCRYPTION_KEY: 'key-one' }, store)
    await a.m.save('ai', { AI_MODEL: 'enc' }, null)
    const b = await make({ ...baseEnv, TOKEN_ENCRYPTION_KEY: 'key-two' }, store)
    expect(b.h.config.AI_MODEL).toBe('qwen3:8b')
  })
  it('records a real check result per integration and never reports connected without a successful call', async () => {
    const { m } = await make()
    const r = await m.check('ai', null)
    expect(r.status).toBe('error')
    expect(r.detail).toMatch(/Cannot reach Ollama/)
    const all = await m.checkAll(null)
    expect(all.email.status).toBe('not_configured')
    expect(all.google.status).toBe('not_configured')
    expect(all.storage.status).toBe('connected') // local directory probe is real
    expect(all.linkedin.status).toBe('not_configured')
    expect((await m.describe()).integrations.find((i) => i.id === 'ai')?.checks[0]?.ok).toBe(false)
  })
})
