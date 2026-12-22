import { describe, expect, it } from 'vitest'
import { loadConfig } from '../../config.js'
import { normalizeExternal, SOURCES, sourceById } from './connectors.js'
import { heuristicCriteria, validateAgainstJob, generateCriteria } from './criteria.js'
import { SourceError, type SearchRequest } from './types.js'

const cfg = (extra: Record<string, string> = {}) => loadConfig({ DATABASE_URL: 'postgresql://x', SESSION_SECRET: 's'.repeat(32), ...extra })
const db = { query: async () => ({ rows: [], rowCount: 0 }) } as unknown as import('../../db/pool.js').Queryable
const job = { id: 'j1', title: 'Oracle Fusion Finance Consultant', description: 'Implement Oracle Fusion Financials: General Ledger, Accounts Payable and Accounts Receivable for GCC clients. Oracle certification preferred.', summary: null, required_skills: ['Oracle Fusion Financials', 'General Ledger', 'Accounts Payable'], preferred_skills: ['Accounts Receivable'], technologies: [], certifications: [], min_experience_years: '5', max_experience_years: null, location: 'Kuala Lumpur', country: 'Malaysia' }
const req = (over: Partial<SearchRequest> = {}): SearchRequest => ({ jobId: 'j1', limit: 10, titles: ['x'], mandatory: [], preferred: [], synonyms: [], certifications: [], locations: { country: null, state: null, city: null }, experience: { min: null, max: null }, ...over })

describe('search criteria', () => {
  it('starts from the job record and never widens mandatory requirements beyond the JD', () => {
    const base = heuristicCriteria(job)
    expect(base.mandatory).toEqual(['Oracle Fusion Financials', 'General Ledger', 'Accounts Payable'])
    expect(base.locations).toEqual({ country: 'Malaysia', state: null, city: 'Kuala Lumpur' })
    expect(base.experience.min).toBe(5)
    const jd = `${job.title}\n${job.description}`
    const v = validateAgainstJob({ titles: ['Oracle Financials Consultant'], mandatory: ['Accounts Receivable', 'SAP FICO'], preferred: ['Fixed Assets'], synonyms: ['AP', 'AR'], certifications: ['Oracle Cloud certification', 'PMP'], locations: { country: null, state: 'Selangor', city: null }, experience: { min: 3, max: 10 } }, base, jd)
    expect(v.criteria.mandatory).toEqual(['Oracle Fusion Financials', 'General Ledger', 'Accounts Payable', 'Accounts Receivable']) // stated in the JD → allowed
    expect(v.criteria.preferred).toContain('SAP FICO') // not in the JD → demoted
    expect(v.notes.some((n) => /SAP FICO/.test(n))).toBe(true)
    expect(v.criteria.certifications).toEqual(['Oracle Cloud certification']) // PMP dropped
    expect(v.criteria.experience).toEqual({ min: 5, max: 10 }) // job minimum wins
    expect(v.criteria.locations).toEqual({ country: 'Malaysia', state: 'Selangor', city: 'Kuala Lumpur' })
  })
  it('falls back to the job record when no model is configured or the model fails', async () => {
    const off = await generateCriteria(cfg(), job)
    expect(off.source).toBe('heuristic')
    const failing = await generateCriteria(cfg({ AI_BASE_URL: 'http://127.0.0.1:11434', AI_MODEL: 'qwen3:8b' }), job, (async () => { throw new Error('ECONNREFUSED') }) as typeof fetch)
    expect(failing.source).toBe('heuristic')
    expect(failing.notes[0]).toMatch(/ECONNREFUSED/)
  })
  it('uses the chat model as untrusted-data extraction and validates its reply', async () => {
    const reply = { titles: ['Oracle Fusion Finance Consultant', 'Oracle Cloud Financials Consultant'], mandatory: ['General Ledger', 'Treasury'], preferred: [], synonyms: ['GL', 'AP'], certifications: [], locations: { country: 'Malaysia', state: null, city: null }, experience: { min: 5, max: null } }
    let seen: Record<string, unknown> | null = null
    const r = await generateCriteria(cfg({ AI_BASE_URL: 'http://127.0.0.1:11434', AI_MODEL: 'qwen3:8b' }), job, (async (_u: unknown, init?: RequestInit) => { seen = JSON.parse(String(init?.body)); return new Response(JSON.stringify({ model: 'qwen3:8b', message: { content: JSON.stringify(reply) }, done: true, done_reason: 'stop' }) + '\n') }) as typeof fetch)
    expect((seen!.messages as { content: string }[])[1].content).toContain('<job_description untrusted="true">')
    expect(r.source).toBe('model')
    expect(r.criteria.titles).toContain('Oracle Cloud Financials Consultant')
    expect(r.criteria.mandatory).not.toContain('Treasury')
    expect(r.criteria.preferred).toContain('Treasury')
    expect(r.criteria.synonyms).toEqual(['GL', 'AP'])
  })
})

describe('profile normalisation', () => {
  it('keeps only supplied fields, validates links and never invents data', () => {
    const p = normalizeExternal('licensed_feed', { id: 'abc', name: 'A Person', url: 'https://provider.example/p/abc', skills: ['Oracle Fusion', 7, ''], experience_years: '6', updated_at: '2026-11-01', email: 'A@Example.com' }, 'terms')!
    expect(p.external_id).toBe('abc')
    expect(p.profile_url).toBe('https://provider.example/p/abc')
    expect(p.skills).toEqual(['Oracle Fusion'])
    expect(p.experience_years).toBe(6)
    expect(p.headline).toBeNull()
    expect(p.location).toBeNull()
    expect(p.source_updated_at).toBe('2026-11-01T00:00:00.000Z')
    expect(p.email_hash).toHaveLength(64)
    expect(JSON.stringify(p)).not.toContain('Example.com')
    expect(normalizeExternal('licensed_feed', { id: 'x', name: 'B', url: 'javascript:alert(1)' }, 't')!.profile_url).toBeNull()
    expect(normalizeExternal('licensed_feed', { id: 'x', name: 'B', url: 'http://insecure.example/p' }, 't')!.profile_url).toBeNull()
    expect(normalizeExternal('licensed_feed', { name: 'no id' }, 't')).toBeNull()
    expect(normalizeExternal('licensed_feed', 'garbage', 't')).toBeNull()
  })
})

describe('source connectors', () => {
  it('registers the six sources and reports partner-only platforms honestly', async () => {
    expect(SOURCES.map((s) => s.id)).toEqual(['talent_db', 'talent_pool', 'licensed_feed', 'linkedin', 'indeed', 'naukri'])
    const ctx = { db, config: cfg(), fetchImpl: fetch }
    expect((await sourceById('indeed')!.checkConnection(ctx)).status).toBe('not_supported')
    const li = await sourceById('linkedin')!.checkConnection(ctx)
    expect(li.status).toBe('authorization_required')
    expect(li.requires).toEqual(['LINKEDIN_TALENT_CLIENT_ID', 'LINKEDIN_TALENT_CLIENT_SECRET'])
    expect((await sourceById('linkedin')!.checkConnection({ ...ctx, config: cfg({ LINKEDIN_TALENT_CLIENT_ID: 'a', LINKEDIN_TALENT_CLIENT_SECRET: 'b' }) })).status).toBe('not_supported')
    await expect(sourceById('linkedin')!.searchCandidates(ctx, req())).rejects.toThrow(/not an authorized source/)
    expect((await sourceById('naukri')!.checkConnection(ctx)).requires).toEqual(['NAUKRI_API_KEY'])
  })
  it('licensed feed: unconfigured → authorization required; health, search, 401, 429 with Retry-After, 5xx, timeout, bad JSON', async () => {
    const feed = sourceById('licensed_feed')!
    const base = { db, fetchImpl: fetch }
    expect((await feed.checkConnection({ ...base, config: cfg() })).status).toBe('authorization_required')
    const c = cfg({ SOURCING_FEED_URL: 'https://feed.example/v1', SOURCING_FEED_TOKEN: 't0k', SOURCING_FEED_NAME: 'Acme Talent Feed' })
    const calls: { url: string; auth: string; body: unknown }[] = []
    const fake = (handler: (url: string) => Response) => (async (url: string | URL | Request, init?: RequestInit) => { calls.push({ url: String(url), auth: (init?.headers as Record<string, string> | undefined)?.authorization ?? '', body: init?.body ? JSON.parse(String(init.body)) : null }); return handler(String(url)) }) as typeof fetch
    expect((await feed.checkConnection({ ...base, config: c, fetchImpl: fake(() => new Response('ok')) })).status).toBe('connected')
    expect(calls[0].url).toBe('https://feed.example/v1/health')
    expect(calls[0].auth).toBe('Bearer t0k')
    expect((await feed.checkConnection({ ...base, config: c, fetchImpl: fake(() => new Response('no', { status: 401 })) })).status).toBe('authorization_required')
    expect((await feed.checkConnection({ ...base, config: c, fetchImpl: fake(() => new Response('down', { status: 503 })) })).status).toBe('unavailable')
    const r = await feed.searchCandidates({ ...base, config: c, fetchImpl: fake(() => new Response(JSON.stringify({ profiles: [{ id: 'p1', name: 'One', url: 'https://feed.example/p/1', skills: ['GL'] }, { name: 'missing id' }], next_cursor: 'c2', total: 2 }))) }, req({ mandatory: ['General Ledger'], limit: 10 }))
    expect(r.profiles).toHaveLength(1)
    expect(r.profiles[0].profile_url).toBe('https://feed.example/p/1')
    expect(r.nextCursor).toBe('c2')
    expect(r.warnings).toHaveLength(1)
    expect((calls.at(-1)!.body as { mandatory: string[] }).mandatory).toEqual(['General Ledger'])
    const kind = async (res: () => Response) => { try { await feed.searchCandidates({ ...base, config: c, fetchImpl: fake(res) }, req()); return 'ok' } catch (e) { return `${(e as SourceError).kind}${(e as SourceError).retryAfterMs ? ':' + (e as SourceError).retryAfterMs : ''}` } }
    expect(await kind(() => new Response('x', { status: 403 }))).toBe('permission')
    expect(await kind(() => new Response('x', { status: 429, headers: { 'retry-after': '7' } }))).toBe('rate_limit:7000')
    expect(await kind(() => new Response('x', { status: 502 }))).toBe('unavailable')
    expect(await kind(() => new Response('not json', { status: 200 }))).toBe('invalid')
    const slow = cfg({ SOURCING_FEED_URL: 'https://feed.example/v1', SOURCING_FEED_TOKEN: 't', AI_TIMEOUT_MS: '30' })
    await expect(feed.searchCandidates({ ...base, config: slow, fetchImpl: ((_u: unknown, init?: RequestInit) => new Promise((_res, rej) => init?.signal?.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' }))))) as typeof fetch }, req())).rejects.toThrow(/did not answer/)
  })
})
