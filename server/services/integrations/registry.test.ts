import { describe, expect, it } from 'vitest'
import { configKeys, loadConfig } from '../../config.js'
import type { Queryable } from '../../db/pool.js'
import { integrationById, INTEGRATIONS, MANAGED_KEYS } from './registry.js'

const cfg = (extra: Record<string, string> = {}) => loadConfig({ DATABASE_URL: 'postgresql://x', SESSION_SECRET: 's'.repeat(32), ...extra })
const db = { query: async () => ({ rows: [{ n: '2', failed: '1', resumes: '0', docs: '0' }], rowCount: 1 }) } as unknown as Queryable
const fake = (routes: Record<string, { status: number; body?: unknown }>) => (async (url: string | URL | Request) => {
  const u = String(url)
  const hit = Object.entries(routes).find(([k]) => u.includes(k))
  if (!hit) throw new Error(`unexpected ${u}`)
  return new Response(JSON.stringify(hit[1].body ?? {}), { status: hit[1].status, headers: { 'content-type': 'application/json' } })
}) as typeof fetch
const check = (id: string, c: ReturnType<typeof cfg>, fetchImpl: typeof fetch) => integrationById(id)!.check({ config: c, db, fetchImpl })

describe('integration registry', () => {
  it('every field maps onto a configuration key the environment also accepts', () => {
    for (const k of MANAGED_KEYS) expect(configKeys, k).toContain(k)
    expect(INTEGRATIONS.map((i) => i.id)).toEqual(['ai', 'email', 'google', 'storage', 'google_drive', 'sourcing_feed', 'linkedin', 'naukri'])
  })
  it('Ollama: reports installed and missing models per role', async () => {
    const c = cfg({ AI_BASE_URL: 'http://127.0.0.1:11434', AI_MODEL: 'qwen3:8b', AI_EMBED_MODEL: 'bge-m3', AI_LIGHT_MODEL: 'qwen2.5:1.5b' })
    const ok = await check('ai', c, fake({ '/api/tags': { status: 200, body: { models: [{ name: 'qwen3:8b' }, { name: 'bge-m3:latest' }, { name: 'qwen2.5:1.5b' }] } } }))
    expect(ok.status).toBe('connected')
    expect(ok.checks.map((x) => x.ok)).toEqual([true, true, true, true])
    const missing = await check('ai', c, fake({ '/api/tags': { status: 200, body: { models: [{ name: 'qwen3:8b' }] } } }))
    expect(missing.status).toBe('error')
    expect(missing.checks.find((x) => x.name === 'Embedding model')?.detail).toMatch(/ollama pull bge-m3/)
    const down = await check('ai', c, (async () => { throw new Error('ECONNREFUSED') }) as typeof fetch)
    expect(down.status).toBe('error')
    expect(down.detail).toMatch(/Cannot reach Ollama/)
  })
  it('Anthropic: a rejected key is an error, an accepted key lists the model', async () => {
    const c = cfg({ ANTHROPIC_API_KEY: 'sk-ant-x' })
    expect((await check('ai', c, fake({ '/v1/models': { status: 401 } }))).status).toBe('error')
    const ok = await check('ai', c, fake({ '/v1/models': { status: 200, body: { data: [{ id: 'claude-opus-5-5' }] } } }))
    expect(ok.status).toBe('connected')
    expect(ok.checks.find((x) => x.name === 'Embeddings')?.ok).toBe(false) // informational: no embeddings on Anthropic
  })
  it('Resend: validates the key and the sender domain', async () => {
    const c = cfg({ EMAIL_PROVIDER: 'resend', EMAIL_PROVIDER_API_KEY: 're_x', EMAIL_FROM: 'Dyau <talent@dyau.ai>' })
    expect((await check('email', c, fake({ '/domains': { status: 401 } }))).detail).toMatch(/rejected/)
    const unverified = await check('email', c, fake({ '/domains': { status: 200, body: { data: [{ name: 'other.com', status: 'verified' }] } } }))
    expect(unverified.status).toBe('error')
    expect(unverified.checks.find((x) => x.name === 'Sender domain')?.detail).toMatch(/dyau.ai is not added/)
    const ok = await check('email', c, fake({ '/domains': { status: 200, body: { data: [{ name: 'dyau.ai', status: 'verified' }] } } }))
    expect(ok.status).toBe('connected')
    expect((await check('email', cfg(), fake({}))).status).toBe('not_configured')
  })
  it('Google: distinguishes an invalid client from a valid one without a user login', async () => {
    const c = cfg({ GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'sec' })
    const bad = await check('google', c, fake({ '/token': { status: 401, body: { error: 'invalid_client', error_description: 'The OAuth client was not found.' } } }))
    expect(bad.status).toBe('error')
    expect(bad.detail).toMatch(/not found/)
    const ok = await check('google', c, fake({ '/token': { status: 400, body: { error: 'invalid_grant' } } }))
    expect(ok.status).toBe('connected')
    expect(ok.checks.find((x) => x.name === 'Connected calendars')?.detail).toMatch(/2 interviewer/)
  })
  it('sourcing providers reuse the Scraping connector checks: missing credentials → not configured, rejected → error, partner without contract → not supported', async () => {
    expect((await check('sourcing_feed', cfg(), fake({}))).status).toBe('not_configured')
    const c = cfg({ SOURCING_FEED_URL: 'https://feed.example', SOURCING_FEED_TOKEN: 't' })
    expect((await check('sourcing_feed', c, fake({ '/health': { status: 401 } }))).status).toBe('error')
    expect((await check('sourcing_feed', c, fake({ '/health': { status: 200 } }))).status).toBe('connected')
    expect((await check('linkedin', cfg(), fake({}))).status).toBe('not_configured')
    expect((await check('linkedin', cfg({ LINKEDIN_TALENT_CLIENT_ID: 'a', LINKEDIN_TALENT_CLIENT_SECRET: 'b' }), fake({}))).status).toBe('not_supported')
  })
})
