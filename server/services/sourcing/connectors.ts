import { createHash } from 'node:crypto'
import type { Config } from '../../config.js'
import { embeddingsConfigured, embedTexts, rankCandidates } from '../embeddings.js'
import { hasTerm } from '../extraction.js'
import { SourceError, now, type CandidateSearchResult, type CandidateSource, type ConnectionStatus, type NormalizedProfile, type SearchRequest, type SourceContext } from './types.js'

/**
 * Source connectors. Two work today against our own data (candidate database; consented talent pool), one is a
 * generic connector for any provider that grants licensed API access (documented contract in docs/SOURCING.md), and
 * three are honest placeholders for platforms whose candidate search is only available through partner programmes.
 * None of them scrape web pages, replay sessions or evade rate limits.
 */
const ok = (detail: string): ConnectionStatus => ({ status: 'connected', detail, requires: [], checkedAt: now() })
const needs = (status: ConnectionStatus['status'], detail: string, requires: string[] = []): ConnectionStatus => ({ status, detail, requires, checkedAt: now() })
const sha = (s: string) => createHash('sha256').update(s).digest('hex')
export const stripContacts = (t: string) => t.replace(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi, '').replace(/\+?\d[\d\s().-]{8,}\d/g, '').replace(/https?:\/\/\S+/gi, '')

/** Text a profile is matched on; identical for every source so similarity is comparable. */
export function profileText(p: Omit<NormalizedProfile, 'profile_text' | 'retrieved_at' | 'source' | 'external_id'> & { raw?: string | null }) {
  return [p.headline ? `Headline: ${p.headline}` : '', p.location ? `Location: ${p.location}` : '', p.experience_years != null ? `Experience: ${p.experience_years} years` : '', p.skills.length ? `Skills: ${p.skills.join(', ')}` : '', p.certifications.length ? `Certifications: ${p.certifications.join(', ')}` : '', p.education.length ? `Education: ${p.education.join('; ')}` : '', p.professional_summary ?? '', stripContacts(p.raw ?? '').slice(0, 6_000)].filter(Boolean).join('\n')
}

const criteriaText = (r: SearchRequest) => [r.titles.join(', '), r.mandatory.join(', '), r.preferred.join(', '), r.synonyms.join(', '), r.certifications.join(', ')].filter(Boolean).join('\n')
const locationMatches = (loc: string | null, want: SearchRequest['locations']) => {
  if (!loc) return null // unknown — never exclude, let the evaluation flag it
  const l = loc.toLowerCase()
  const parts = [want.city, want.state, want.country].filter(Boolean) as string[]
  if (!parts.length) return true
  return parts.some((p) => l.includes(p.toLowerCase()))
}

type CandRow = { id: string; full_name: string; headline: string | null; location: string | null; email: string; updated_at: string; resume_id: string | null; raw_text: string | null; structured: { skills?: string[]; certifications?: string[]; education?: { institution?: string; degree?: string }[]; totalExperienceYears?: number | null } | null; extraction_at: string | null }

/** Candidates in our own database that have a parsed CV. Ranked by bge-m3 when available, otherwise by keyword hits. */
class TalentDatabaseSource implements CandidateSource {
  id = 'talent_db'
  name = 'Talent candidate database'
  kind = 'internal' as const
  capabilities = { search: true, newProfilesSince: true, locationFilter: true, experienceFilter: true }
  usageRestrictions = 'Applicants and registered candidates of this platform. Use for the roles they applied or registered for and related opportunities; honour deletion requests.'
  setupHelp = 'Works out of the box. Semantic ranking needs AI_EMBED_MODEL (bge-m3); otherwise keyword ranking is used.'
  protected consentedOnly = false
  async checkConnection(ctx: SourceContext) {
    const r = await ctx.db.query<{ n: string }>(`SELECT count(*) AS n FROM candidates c WHERE EXISTS (SELECT 1 FROM resumes r JOIN resume_extractions x ON x.resume_id = r.id AND x.status = 'completed' WHERE r.candidate_id = c.id)${this.consentedOnly ? ' AND ' + CONSENTED : ''}`)
    const n = Number(r.rows[0].n)
    if (n === 0) return needs('unavailable', this.consentedOnly ? 'No one has registered their interest with a CV yet.' : 'No candidates with a parsed CV yet; profiles appear as applications arrive.', [])
    return ok(`${n} candidate${n === 1 ? '' : 's'} with a parsed CV${embeddingsConfigured(ctx.config) ? ', semantic ranking on' : ', keyword ranking (set AI_EMBED_MODEL for semantic)'}.`)
  }
  async searchCandidates(ctx: SourceContext, req: SearchRequest): Promise<CandidateSearchResult> {
    const warnings: string[] = []
    const limit = Math.min(req.limit, 200)
    const scan = Math.min(2000, limit * 10)
    let ordered: string[] = []
    if (embeddingsConfigured(ctx.config)) {
      try {
        const { vectors } = await embedTexts(ctx.config, [criteriaText(req)], ctx.fetchImpl)
        ordered = (await rankCandidates(ctx.db, ctx.config, vectors[0], { jobId: req.jobId, limit: scan, scan })).map((c) => c.candidate_id)
      } catch (e) { warnings.push(`semantic ranking unavailable (${(e as Error).message.slice(0, 120)}); keyword ranking used`) }
    }
    const rows = await ctx.db.query<CandRow>(
      `SELECT c.id, c.full_name, c.headline, c.location, c.email::text AS email, c.updated_at, r.id AS resume_id, x.raw_text, x.structured, x.updated_at AS extraction_at
       FROM candidates c
       JOIN LATERAL (SELECT r.id FROM resumes r JOIN resume_extractions x ON x.resume_id = r.id AND x.status = 'completed' WHERE r.candidate_id = c.id ORDER BY r.uploaded_at DESC LIMIT 1) r ON true
       JOIN resume_extractions x ON x.resume_id = r.id
       WHERE ($1::timestamptz IS NULL OR c.updated_at > $1)${this.consentedOnly ? ' AND ' + CONSENTED : ''}
       ORDER BY c.updated_at DESC LIMIT $2`,
      [req.since ?? null, scan],
    )
    const terms = [...req.mandatory, ...req.preferred, ...req.synonyms, ...req.titles].map((t) => t.toLowerCase()).filter(Boolean)
    const scored = rows.rows.map((c) => {
      const text = `${c.headline ?? ''}\n${c.raw_text ?? ''}`.toLowerCase()
      const hits = terms.filter((t) => hasTerm(text, t)).length
      const mandatoryHits = req.mandatory.filter((t) => hasTerm(text, t)).length
      const semRank = ordered.indexOf(c.id)
      return { c, hits, mandatoryHits, semRank: semRank < 0 ? Number.MAX_SAFE_INTEGER : semRank }
    })
    const filtered = scored.filter(({ c }) => {
      const yrs = c.structured?.totalExperienceYears ?? null
      if (yrs != null && req.experience.min != null && yrs < req.experience.min - 0.5) return false
      if (yrs != null && req.experience.max != null && yrs > req.experience.max + 0.5) return false
      return locationMatches(c.location, req.locations) !== false
    }).filter((s) => ordered.length ? s.semRank !== Number.MAX_SAFE_INTEGER || s.hits > 0 : s.hits > 0 || terms.length === 0)
    filtered.sort((a, b) => (b.mandatoryHits - a.mandatoryHits) || (ordered.length ? a.semRank - b.semRank : b.hits - a.hits))
    const profiles = filtered.slice(0, limit).map(({ c }) => this.toProfile(c))
    return { profiles, nextCursor: null, total: filtered.length, partial: false, warnings }
  }
  async getProfile(ctx: SourceContext, externalId: string) {
    const r = await ctx.db.query<CandRow>(`SELECT c.id, c.full_name, c.headline, c.location, c.email::text AS email, c.updated_at, r.id AS resume_id, x.raw_text, x.structured, x.updated_at AS extraction_at FROM candidates c LEFT JOIN LATERAL (SELECT r.id FROM resumes r WHERE r.candidate_id = c.id ORDER BY r.uploaded_at DESC LIMIT 1) r ON true LEFT JOIN resume_extractions x ON x.resume_id = r.id WHERE c.id::text = $1`, [externalId])
    return r.rows[0] ? this.toProfile(r.rows[0]) : null
  }
  protected toProfile(c: CandRow): NormalizedProfile {
    const s = c.structured
    const base = { profile_url: `/admin/candidates/${c.id}`, name: c.full_name, headline: c.headline, location: c.location, experience_years: s?.totalExperienceYears ?? null, skills: s?.skills ?? [], education: (s?.education ?? []).map((e) => [e.degree, e.institution].filter(Boolean).join(', ')).filter(Boolean), certifications: s?.certifications ?? [], professional_summary: null, source_updated_at: c.extraction_at ?? c.updated_at }
    return { source: this.id, external_id: c.id, ...base, profile_text: profileText({ ...base, raw: c.raw_text }), retrieved_at: now(), candidate_id: c.id, resume_id: c.resume_id, email_hash: sha(c.email.toLowerCase()), usage_restrictions: this.usageRestrictions }
  }
}
/** Candidates who registered their interest through the public "Register your interest" form (explicit opt-in). */
const CONSENTED = `EXISTS (SELECT 1 FROM contact_enquiries e WHERE e.email = c.email::text AND e.audience = 'candidate' AND (e.context = 'register-interest' OR e.resume_id IS NOT NULL))`
class TalentPoolSource extends TalentDatabaseSource {
  override id = 'talent_pool'
  override name = 'Talent consented talent pool'
  override usageRestrictions = 'People who registered their interest with us and asked to be contacted about suitable roles.'
  override setupHelp = 'Works out of the box; filled by the public "Register your interest" form.'
  protected override consentedOnly = true
  protected override toProfile(c: CandRow) { return { ...super.toProfile(c), source: this.id, usage_restrictions: this.usageRestrictions } }
}

/**
 * Any provider that grants licensed, authenticated candidate-search access through a JSON API. Contract (see
 * docs/SOURCING.md): GET {url}/health → 200; POST {url}/search {titles, mandatory, preferred, synonyms, certifications,
 * locations, experience, limit, cursor, since} → { profiles: [...], next_cursor, total }. 401/403 stop the run for this
 * source; 429 is honoured with Retry-After; 5xx/timeouts are retried a bounded number of times.
 */
class LicensedFeedSource implements CandidateSource {
  id = 'licensed_feed'
  name = 'Licensed candidate feed'
  kind = 'external' as const
  capabilities = { search: true, newProfilesSince: true, locationFilter: true, experienceFilter: true }
  usageRestrictions = 'Per the provider agreement; profile links point to the provider. Do not export or share outside the agreed use.'
  setupHelp = 'Set SOURCING_FEED_URL, SOURCING_FEED_TOKEN (and optionally SOURCING_FEED_NAME) for a provider that implements the documented search contract.'
  private conf(c: Config) { return { url: (c.SOURCING_FEED_URL ?? '').replace(/\/+$/, ''), token: c.SOURCING_FEED_TOKEN ?? '', name: c.SOURCING_FEED_NAME ?? 'Licensed candidate feed' } }
  async checkConnection(ctx: SourceContext) {
    const { url, token } = this.conf(ctx.config)
    if (!url || !token) return needs('authorization_required', 'No licensed feed configured. Add the provider URL and access token under Integrations → Licensed candidate feed.', ['SOURCING_FEED_URL', 'SOURCING_FEED_TOKEN'])
    try {
      const r = await this.call(ctx, `${url}/health`, { method: 'GET' })
      return r.ok ? ok(`${this.conf(ctx.config).name} responded (${url}).`) : needs(r.status === 401 || r.status === 403 ? 'authorization_required' : 'unavailable', `Provider answered ${r.status} on /health.`, ['SOURCING_FEED_TOKEN'])
    } catch (e) {
      return needs('unavailable', `Provider not reachable: ${(e as Error).message.slice(0, 160)}`, [])
    }
  }
  private async call(ctx: SourceContext, url: string, init: RequestInit) {
    const ctrl = new AbortController()
    const t = setTimeout(() => ctrl.abort(), Math.min(ctx.config.AI_TIMEOUT_MS, 30_000))
    try {
      return await ctx.fetchImpl(url, { ...init, headers: { authorization: `Bearer ${this.conf(ctx.config).token}`, 'content-type': 'application/json', accept: 'application/json', ...(init.headers ?? {}) }, signal: ctrl.signal })
    } catch (e) {
      if ((e as Error).name === 'AbortError') throw new SourceError('timeout', 'provider did not answer within 30 s')
      throw new SourceError('unavailable', (e as Error).message)
    } finally { clearTimeout(t) }
  }
  async searchCandidates(ctx: SourceContext, req: SearchRequest): Promise<CandidateSearchResult> {
    const { url } = this.conf(ctx.config)
    if (!url) throw new SourceError('permission', 'licensed feed not configured')
    const r = await this.call(ctx, `${url}/search`, { method: 'POST', body: JSON.stringify({ titles: req.titles, mandatory: req.mandatory, preferred: req.preferred, synonyms: req.synonyms, certifications: req.certifications, locations: req.locations, experience: req.experience, limit: Math.min(req.limit, 100), cursor: req.cursor ?? null, since: req.since ?? null }) })
    if (r.status === 401 || r.status === 403) throw new SourceError('permission', `provider refused the request (${r.status}); check the token and the licence scope`)
    if (r.status === 429) throw new SourceError('rate_limit', 'provider rate limit reached', Number(r.headers.get('retry-after') ?? 5) * 1000)
    if (r.status >= 500) throw new SourceError('unavailable', `provider error ${r.status}`)
    if (!r.ok) throw new SourceError('invalid', `provider answered ${r.status}`)
    let body: { profiles?: unknown[]; next_cursor?: string | null; total?: number | null }
    try { body = (await r.json()) as typeof body } catch { throw new SourceError('invalid', 'provider returned invalid JSON') }
    const warnings: string[] = []
    const profiles: NormalizedProfile[] = []
    for (const raw of body.profiles ?? []) {
      const p = normalizeExternal(this.id, raw, this.usageRestrictions)
      if (p) profiles.push(p); else warnings.push('a profile without an id or name was skipped')
    }
    return { profiles, nextCursor: body.next_cursor ?? null, total: body.total ?? null, partial: false, warnings }
  }
  async getProfile(ctx: SourceContext, externalId: string) {
    const { url } = this.conf(ctx.config)
    if (!url) return null
    const r = await this.call(ctx, `${url}/profiles/${encodeURIComponent(externalId)}`, { method: 'GET' })
    if (!r.ok) return null
    return normalizeExternal(this.id, await r.json(), this.usageRestrictions)
  }
}

/** Platforms whose candidate search is only available through partner programmes. They never return data until an approved integration exists. */
class PartnerOnlySource implements CandidateSource {
  kind = 'external' as const
  capabilities = { search: false, newProfilesSince: false, locationFilter: false, experienceFilter: false }
  id: string
  name: string
  usageRestrictions: string
  setupHelp: string
  private requires: string[]
  private supported: boolean
  constructor(id: string, name: string, usageRestrictions: string, setupHelp: string, requires: string[], supported: boolean) {
    this.id = id; this.name = name; this.usageRestrictions = usageRestrictions; this.setupHelp = setupHelp; this.requires = requires; this.supported = supported
  }
  async checkConnection(ctx: SourceContext): Promise<ConnectionStatus> {
    if (!this.supported) return needs('not_supported', this.setupHelp, [])
    const configured = this.requires.every((k) => Boolean((ctx.config as unknown as Record<string, string | undefined>)[k]))
    if (!configured) return needs('authorization_required', this.setupHelp, this.requires)
    return needs('not_supported', `${this.name}: credentials are present, but this build has no approved API contract for candidate search. Provide the partner API specification to enable it.`, [])
  }
  async searchCandidates(): Promise<CandidateSearchResult> { throw new SourceError('permission', `${this.name} is not an authorized source in this deployment`) }
  async getProfile() { return null }
}

/** Validates and normalises one external record; returns null when the source did not supply an id and a name. Never fills gaps. */
export function normalizeExternal(source: string, raw: unknown, usageRestrictions: string): NormalizedProfile | null {
  if (!raw || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  const str = (v: unknown, max = 300) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null)
  const list = (v: unknown, max = 40) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x.trim()).map((x) => String(x).trim().slice(0, 120)).slice(0, max) : [])
  const id = str(o.id ?? o.external_id, 200)
  const name = str(o.name ?? o.full_name, 160)
  if (!id || !name) return null
  const url = str(o.url ?? o.profile_url, 500)
  const profile_url = url && /^https:\/\/[^\s]+$/i.test(url) ? url : null
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(60, v)) : typeof v === 'string' && v.trim() && !Number.isNaN(Number(v)) ? Math.max(0, Math.min(60, Number(v))) : null)
  const dateStr = (v: unknown) => { const d = typeof v === 'string' ? new Date(v) : null; return d && !Number.isNaN(d.getTime()) ? d.toISOString() : null }
  const email = str(o.email, 200)
  const base = { profile_url, name, headline: str(o.headline), location: str(o.location, 160), experience_years: num(o.experience_years), skills: list(o.skills), education: list(o.education, 10), certifications: list(o.certifications, 15), professional_summary: str(o.summary ?? o.professional_summary, 2000), source_updated_at: dateStr(o.updated_at ?? o.source_updated_at) }
  return { source, external_id: id, ...base, profile_text: profileText(base), retrieved_at: now(), candidate_id: null, resume_id: null, email_hash: email ? sha(email.toLowerCase()) : null, usage_restrictions: usageRestrictions }
}

export const SOURCES: CandidateSource[] = [
  new TalentDatabaseSource(),
  new TalentPoolSource(),
  new LicensedFeedSource(),
  new PartnerOnlySource('linkedin', 'LinkedIn (Talent Solutions)', 'LinkedIn member data may only be used under the Talent Solutions partner agreement.', 'Candidate search on LinkedIn requires an approved LinkedIn Talent Solutions / Recruiter System Connect integration (partner programme). A recruiter licence alone does not grant API access. Once approved, configure LINKEDIN_TALENT_CLIENT_ID and LINKEDIN_TALENT_CLIENT_SECRET and provide the API contract.', ['LINKEDIN_TALENT_CLIENT_ID', 'LINKEDIN_TALENT_CLIENT_SECRET'], true),
  new PartnerOnlySource('indeed', 'Indeed', 'Not available.', 'Indeed does not offer an API for searching candidate profiles (the Indeed Resume Search API was discontinued) and forbids automated scraping of its site. Use Indeed Apply / job posting integrations instead; this source cannot be enabled.', [], false),
  new PartnerOnlySource('naukri', 'Naukri (RMS / Resdex)', 'Naukri candidate data may only be used under a Resdex licence and its data-use terms.', 'Naukri candidate search requires a Resdex / RMS API licence from Info Edge. Configure NAUKRI_API_KEY after the licence is issued and provide the API contract.', ['NAUKRI_API_KEY'], true),
]
export const sourceById = (id: string) => SOURCES.find((s) => s.id === id)
