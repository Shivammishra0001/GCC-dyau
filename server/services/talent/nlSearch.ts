import { z } from 'zod'
import type { Config } from '../../config.js'
import type { Queryable } from '../../db/pool.js'
import { embeddingsConfigured, embedTexts, rankCandidates } from '../embeddings.js'
import { aiConfigured, resolveAiProvider, structuredCompletion } from '../llm.js'
import { CANDIDATE_STATUSES, candidateFilters, type CandidateFilters } from './candidates.js'

/**
 * Natural-language search. The model's only job is to translate a recruiter's sentence into the validated
 * `candidateFilters` schema — it never writes SQL and never sees candidate data. The compiled filters are returned
 * so the recruiter can see (and correct) exactly what was searched. Without an AI backend a transparent
 * heuristic does the same translation for the common phrasings.
 */
const NOTICE = ['immediate', '15_days', '30_days', '60_days', '90_days', 'more_than_90_days'] as const

// Nullable + bounded on purpose: grammar-constrained local models must be able to say "not stated".
const nlSchema = z.object({
  keywords: z.string().max(200).nullable(),
  skillsAll: z.array(z.string().max(60)).max(12).nullable(),
  skillsAny: z.array(z.string().max(60)).max(12).nullable(),
  minExperienceYears: z.number().min(0).max(60).nullable(),
  maxExperienceYears: z.number().min(0).max(60).nullable(),
  location: z.string().max(80).nullable(),
  country: z.string().max(80).nullable(),
  designation: z.string().max(120).nullable(),
  company: z.string().max(120).nullable(),
  industry: z.string().max(80).nullable(),
  education: z.string().max(120).nullable(),
  certification: z.string().max(120).nullable(),
  noticePeriod: z.array(z.enum(NOTICE)).max(6).nullable(),
  status: z.array(z.enum(CANDIDATE_STATUSES)).max(12).nullable(),
  notes: z.array(z.string().max(200)).max(5).nullable(),
})
type NlOut = z.infer<typeof nlSchema>

const SYSTEM = `You convert a recruiter's search request into structured candidate filters for a recruitment database.
Rules:
- Use ONLY what the request states or clearly implies. Everything else must be null.
- skillsAll = skills the request requires together; skillsAny = alternatives ("Workday or SAP").
- Experience: "5+ years" -> minExperienceYears 5; "3-7 years" -> min 3, max 7; "senior" alone is NOT a number.
- location = city or emirate/region mentioned (e.g. "Dubai"); country only when a country is named (e.g. "UAE", "Saudi Arabia").
- designation = job title words (e.g. "payroll specialist"); company = an employer the candidate worked at.
- noticePeriod: map "immediately available"/"immediate joiner" -> ["immediate"]; "within a month" -> ["immediate","15_days","30_days"].
- keywords = any remaining meaningful words not captured elsewhere, or null.
- notes: short remarks about anything you could not express as a filter (max 5).
Return JSON only.`

export type NlSearchResult = { filters: CandidateFilters; source: 'ai' | 'heuristic'; model: string | null; notes: string[]; original: string }

export async function translateQuery(config: Config, text: string, fetchImpl: typeof fetch = fetch): Promise<NlSearchResult> {
  const original = text.trim().slice(0, 500)
  if (!original) return { filters: candidateFilters.parse({}), source: 'heuristic', model: null, notes: ['Empty request'], original }
  if (aiConfigured(config)) {
    try {
      const provider = resolveAiProvider(config)
      const { parsed, model } = await structuredCompletion<NlOut>(config, provider, { name: 'talent_search_filters', system: SYSTEM, prompt: `Recruiter request:\n"""${original}"""`, schema: nlSchema, maxOutputTokens: 600, clean: cleanNl, effort: 'low' }, fetchImpl)
      const { out, dropped } = guardAgainstInvention(parsed, original)
      const filters = candidateFilters.parse(toFilters(out))
      return { filters, source: 'ai', model, notes: [...(parsed.notes ?? []), ...dropped.map((d) => `Ignored a filter the request did not mention (${d}).`)], original }
    } catch (e) {
      const h = heuristicTranslate(original)
      return { ...h, notes: [`AI translation unavailable (${(e as Error).message.slice(0, 120)}); used rule-based parsing`, ...h.notes] }
    }
  }
  return heuristicTranslate(original)
}

function cleanNl(json: unknown) {
  if (!json || typeof json !== 'object') return json
  const o = { ...(json as Record<string, unknown>) }
  for (const k of Object.keys(nlSchema.shape)) if (!(k in o)) o[k] = null
  for (const k of ['skillsAll', 'skillsAny', 'noticePeriod', 'status', 'notes']) if (Array.isArray(o[k])) { const arr = (o[k] as unknown[]).filter((x) => typeof x === 'string' && x.trim()); o[k] = arr.length ? arr : null }
  for (const k of ['minExperienceYears', 'maxExperienceYears']) if (typeof o[k] === 'string') { const n = Number.parseFloat(o[k] as string); o[k] = Number.isFinite(n) ? n : null }
  for (const k of ['keywords', 'location', 'country', 'designation', 'company', 'industry', 'education', 'certification']) if (typeof o[k] === 'string' && !(o[k] as string).trim()) o[k] = null
  if (Array.isArray(o.status)) o.status = (o.status as string[]).filter((s) => (CANDIDATE_STATUSES as readonly string[]).includes(s))
  if (Array.isArray(o.noticePeriod)) o.noticePeriod = (o.noticePeriod as string[]).filter((s) => (NOTICE as readonly string[]).includes(s))
  return o
}

/**
 * Small models sometimes add a plausible filter the recruiter never asked for (e.g. "immediate" availability).
 * Every value the model returns must be traceable to the request text, otherwise it is dropped and reported.
 */
export function guardAgainstInvention(n: NlOut, original: string): { out: NlOut; dropped: string[] } {
  const text = original.toLowerCase()
  const dropped: string[] = []
  const out: NlOut = { ...n }
  const mentions = (v: string) => { const words = v.toLowerCase().split(/[^a-z0-9+#.]+/).filter((w) => w.length > 1); return words.length > 0 && words.some((w) => text.includes(w)) }
  if (out.noticePeriod?.length && !/\b(immediate|immediately|notice|available|availability|join|joiner|within|days?|weeks?|month|asap)\b/.test(text)) { dropped.push('notice period'); out.noticePeriod = null }
  if (out.minExperienceYears != null && !/\d/.test(text)) { dropped.push('minimum experience'); out.minExperienceYears = null }
  if (out.maxExperienceYears != null && !/\d/.test(text)) { dropped.push('maximum experience'); out.maxExperienceYears = null }
  if (out.status?.length && !/\b(status|shortlist|shortlisted|hired|rejected|offer|interview|contacted|archived|hold|review)\b/.test(text)) { dropped.push('status'); out.status = null }
  for (const k of ['location', 'country', 'designation', 'company', 'industry', 'education', 'certification'] as const) if (out[k] && !mentions(out[k] as string)) { dropped.push(k); out[k] = null }
  for (const k of ['skillsAll', 'skillsAny'] as const) if (out[k]?.length) { const kept = (out[k] as string[]).filter(mentions); if (kept.length !== out[k]!.length) dropped.push(k === 'skillsAll' ? 'skills' : 'alternative skills'); out[k] = kept.length ? kept : null }
  return { out, dropped }
}

function toFilters(n: NlOut): Partial<CandidateFilters> {
  const f: Partial<CandidateFilters> = {}
  if (n.keywords) f.q = n.keywords
  if (n.skillsAll?.length) f.skills = n.skillsAll
  if (n.skillsAny?.length) f.anySkills = n.skillsAny
  if (n.minExperienceYears != null) f.minExperience = n.minExperienceYears
  if (n.maxExperienceYears != null) f.maxExperience = n.maxExperienceYears
  if (n.location) f.location = n.location
  if (n.country) f.country = n.country
  if (n.designation) f.designation = n.designation
  if (n.company) f.company = n.company
  if (n.industry) f.industry = n.industry
  if (n.education) f.education = n.education
  if (n.certification) f.certification = n.certification
  if (n.noticePeriod?.length) f.noticePeriod = n.noticePeriod
  if (n.status?.length) f.status = n.status
  f.sort = f.q ? 'relevance' : 'updated'
  return f
}

const GCC_PLACES = ['dubai', 'abu dhabi', 'sharjah', 'ajman', 'ras al khaimah', 'fujairah', 'riyadh', 'jeddah', 'dammam', 'khobar', 'doha', 'manama', 'muscat', 'kuwait city', 'kuwait', 'bahrain', 'qatar', 'oman', 'uae', 'united arab emirates', 'saudi arabia', 'ksa', 'saudi']
const COUNTRY_WORDS: Record<string, string> = { uae: 'UAE', 'united arab emirates': 'UAE', ksa: 'Saudi Arabia', 'saudi arabia': 'Saudi Arabia', saudi: 'Saudi Arabia', qatar: 'Qatar', bahrain: 'Bahrain', oman: 'Oman', kuwait: 'Kuwait' }

/** Rule-based translation used when no AI is configured (and as the fallback). Deliberately simple and visible. */
export function heuristicTranslate(text: string): NlSearchResult {
  const notes: string[] = []
  let rest = ` ${text.toLowerCase().replace(/\s+/g, ' ')} `
  const f: Partial<CandidateFilters> = {}
  const range = rest.match(/(\d{1,2})\s*(?:-|–|to)\s*(\d{1,2})\s*(?:\+\s*)?(?:years|yrs|year)/)
  const min = rest.match(/(?:at least|minimum|min\.?|over|more than|above)\s*(\d{1,2})\s*(?:\+\s*)?(?:years|yrs|year)|(\d{1,2})\s*\+\s*(?:years|yrs|year)|(\d{1,2})\s*(?:years|yrs|year)s?\s*(?:of)?\s*(?:experience|exp)/)
  if (range) { f.minExperience = Number(range[1]); f.maxExperience = Number(range[2]); rest = rest.replace(range[0], ' ') }
  else if (min) { f.minExperience = Number(min[1] ?? min[2] ?? min[3]); rest = rest.replace(min[0], ' ') }
  if (/\b(immediate(ly)? (available|joiner)|available immediately|immediate joiners?)\b/.test(rest)) { f.noticePeriod = ['immediate']; rest = rest.replace(/\b(immediate(ly)? (available|joiner)|available immediately|immediate joiners?)\b/g, ' ') }
  for (const place of GCC_PLACES) {
    const re = new RegExp(`\\b(?:in|based in|from|located in|living in)?\\s*${place}\\b`)
    if (re.test(rest)) {
      if (COUNTRY_WORDS[place]) f.country = COUNTRY_WORDS[place]; else f.location = place.replace(/\b\w/g, (c) => c.toUpperCase())
      rest = rest.replace(re, ' ')
      break
    }
  }
  const skillsMatch = rest.match(/\b(?:with|skilled in|experienced in|knows?|knowledge of|expertise in)\s+([a-z0-9 .+#/&-]+?)(?:\s+(?:and|in|for|who|that|,)\b|$)/)
  if (skillsMatch) { const skills = skillsMatch[1].split(/\s*(?:,|\/|\band\b|\bor\b)\s*/).map((s) => s.trim()).filter((s) => s.length >= 2 && s.length <= 40); if (skills.length) { f.skills = skills; rest = rest.replace(skillsMatch[0], ' ') } }
  const cleaned = rest.replace(/\b(candidates?|people|profiles?|someone|anyone|find|show|me|all|with|experience|who|are|is|a|an|the|looking for|search|need)\b/g, ' ').replace(/[^a-z0-9 .+#&-]/g, ' ').replace(/\s+/g, ' ').trim()
  if (cleaned) { f.q = cleaned; f.sort = 'relevance' }
  if (!Object.keys(f).length) notes.push('No filters recognised; try "payroll specialist in Dubai with 5+ years and Workday".')
  notes.push('Rule-based parsing (no AI backend configured). Review the filters before trusting the result.')
  return { filters: candidateFilters.parse(f), source: 'heuristic', model: null, notes, original: text }
}

export type SemanticHit = { candidate_id: string; score: number; cosine: number }
/** Meaning-based ranking of candidates whose CV is embedded; `[]` when no embedding model is configured. */
export async function semanticRank(db: Queryable, config: Config, text: string, limit = 50, fetchImpl: typeof fetch = fetch): Promise<SemanticHit[]> {
  if (!embeddingsConfigured(config) || !text.trim()) return []
  const { vectors } = await embedTexts(config, [text.slice(0, 2000)], fetchImpl)
  const ranked = await rankCandidates(db, config, vectors[0], { limit })
  return ranked.map((r) => ({ candidate_id: r.candidate_id, score: r.score, cosine: r.cosine }))
}
