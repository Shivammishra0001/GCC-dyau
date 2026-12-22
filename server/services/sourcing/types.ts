import type { Config } from '../../config.js'
import type { Queryable } from '../../db/pool.js'

/**
 * Contract every candidate source implements. A source is only ever used after `checkConnection` returned
 * `connected`; the engine treats any other status as "skip this source and say why". Nothing here can bypass
 * a provider's permissions: there are no browser automations, no proxy pools, no credential replay.
 */
export type ConnectionState = 'connected' | 'not_connected' | 'authorization_required' | 'unavailable' | 'not_supported'
export type ConnectionStatus = {
  status: ConnectionState
  /** one human sentence the UI shows verbatim */
  detail: string
  /** environment variables / approvals needed before the source can work */
  requires: string[]
  checkedAt: string
}

export type SearchCriteria = {
  titles: string[]
  mandatory: string[]
  preferred: string[]
  synonyms: string[]
  certifications: string[]
  locations: { country: string | null; state: string | null; city: string | null }
  experience: { min: number | null; max: number | null }
}

export type SearchRequest = SearchCriteria & { jobId: string; limit: number; cursor?: string | null; since?: string | null }

/** One normalised profile. Only fields the source supplies are set; nothing is inferred or invented. */
export type NormalizedProfile = {
  source: string
  external_id: string
  profile_url: string | null
  name: string
  headline: string | null
  location: string | null
  experience_years: number | null
  skills: string[]
  education: string[]
  certifications: string[]
  professional_summary: string | null
  /** text used for matching; contact details stripped */
  profile_text: string
  source_updated_at: string | null
  retrieved_at: string
  /** internal sources: the candidate row this profile IS */
  candidate_id?: string | null
  resume_id?: string | null
  /** sha256 of the lower-cased email when the source supplies one (dedup only; the address itself is not stored) */
  email_hash?: string | null
  usage_restrictions?: string | null
}

export type CandidateSearchResult = { profiles: NormalizedProfile[]; nextCursor: string | null; total: number | null; partial: boolean; warnings: string[] }

export type SourceErrorKind = 'permission' | 'rate_limit' | 'timeout' | 'unavailable' | 'invalid'
export class SourceError extends Error {
  kind: SourceErrorKind
  retryAfterMs?: number
  constructor(kind: SourceErrorKind, message: string, retryAfterMs?: number) {
    super(message)
    this.kind = kind
    this.retryAfterMs = retryAfterMs
  }
}

export type SourceContext = { db: Queryable; config: Config; fetchImpl: typeof fetch }

export interface CandidateSource {
  id: string
  name: string
  kind: 'internal' | 'external'
  /** what the engine may ask of it */
  capabilities: { search: boolean; newProfilesSince: boolean; locationFilter: boolean; experienceFilter: boolean }
  /** shown to recruiters next to every profile from this source */
  usageRestrictions: string
  /** what an administrator has to provide before this source can be used */
  setupHelp: string
  checkConnection(ctx: SourceContext): Promise<ConnectionStatus>
  searchCandidates(ctx: SourceContext, req: SearchRequest): Promise<CandidateSearchResult>
  getProfile(ctx: SourceContext, externalId: string): Promise<NormalizedProfile | null>
}

export const now = () => new Date().toISOString()
