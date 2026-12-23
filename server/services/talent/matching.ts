import type { Config } from '../../config.js'
import type { Queryable } from '../../db/pool.js'
import { notFound } from '../../lib/errors.js'
import { cosine, embeddingsConfigured, getEmbedding, jobEmbeddingText, semanticScore, upsertEmbedding } from '../embeddings.js'
import { analyseJob, type Requirements } from '../screening.js'
import { canonicalSkill } from './aiExtraction.js'
import { candidateFilters, compileFilters, type CandidateFilters } from './candidates.js'

/**
 * JD ↔ candidate matching for the Talent Data Bank. Every score is decomposed into dimensions with the evidence that
 * produced it (which skill matched where, the years computed, the semantic similarity when an embedding exists).
 * Nothing here changes a candidate's status — recruiters act on the ranking explicitly.
 */
export type DimensionKey = 'mandatory_skills' | 'preferred_skills' | 'experience' | 'semantic' | 'location' | 'title'
export type Evidence = { requirement: string; status: 'matched' | 'partial' | 'missing' | 'unverified'; evidence: string | null }
export type Dimension = { key: DimensionKey; label: string; score: number; weight: number; evidence: Evidence[]; available: boolean }
export type CandidateMatch = {
  candidate: { id: string; reference: string | null; full_name: string; email: string; current_designation: string | null; current_company: string | null; total_experience_years: string | null; location: string | null; country: string | null; candidate_status: string; notice_period: string | null; top_skills: string[] }
  overall: number; dimensions: Dimension[]; applied: { id: string; status: string } | null; resume_id: string | null
}
const WEIGHTS: Record<DimensionKey, number> = { mandatory_skills: 0.4, preferred_skills: 0.15, experience: 0.2, semantic: 0.15, location: 0.05, title: 0.05 }
const LABELS: Record<DimensionKey, string> = { mandatory_skills: 'Required skills', preferred_skills: 'Preferred skills', experience: 'Experience', semantic: 'CV relevance', location: 'Location', title: 'Role title' }
const SCAN_LIMIT = 400

type JobRow = { id: string; title: string; slug: string; status: string; location: string; category: string | null; description: string; responsibilities: string | null; required_skills: string[]; preferred_skills: string[]; min_experience_years: string | null; technologies: string[]; education: string[]; department: string | null; summary?: string | null }
type CandRow = { id: string; reference: string | null; full_name: string; email: string; current_designation: string | null; current_company: string | null; total_experience_years: string | null; location: string | null; city: string | null; country: string | null; preferred_location: string | null; candidate_status: string; notice_period: string | null; skills: string[]; skill_sources: Record<string, string>; titles: string[]; resume_id: string | null; raw_text: string | null; vector: number[] | null; application_id: string | null; application_status: string | null }

const tokens = (s: string) => s.toLowerCase().split(/[^a-z0-9+#.]+/).filter((t) => t.length > 2 && !STOP.has(t))
const STOP = new Set(['and', 'the', 'for', 'with', 'senior', 'junior', 'lead', 'head', 'manager', 'specialist', 'officer', 'executive', 'assistant', 'associate', 'consultant', 'analyst', 'engineer', 'director'])
const ROLE_WORDS = new Set(['senior', 'junior', 'lead', 'head', 'manager', 'specialist', 'officer', 'executive', 'assistant', 'associate', 'consultant', 'analyst', 'engineer', 'director'])

function skillDimension(key: DimensionKey, wanted: string[], c: CandRow): Dimension {
  if (!wanted.length) return { key, label: LABELS[key], score: 0, weight: WEIGHTS[key], evidence: [], available: false }
  const have = new Set(c.skills.map(canonicalSkill))
  const text = (c.raw_text ?? '').toLowerCase()
  const evidence: Evidence[] = wanted.map((w) => {
    const k = canonicalSkill(w)
    if (have.has(k)) return { requirement: w, status: 'matched', evidence: `listed as a skill (${c.skill_sources[k] ?? 'profile'})` }
    if (k.length >= 3 && text.includes(k)) return { requirement: w, status: 'partial', evidence: 'mentioned in the CV text, not listed as a skill' }
    return { requirement: w, status: 'missing', evidence: null }
  })
  const pts = evidence.reduce((s, e) => s + (e.status === 'matched' ? 1 : e.status === 'partial' ? 0.5 : 0), 0)
  return { key, label: LABELS[key], score: Math.round((pts / wanted.length) * 100), weight: WEIGHTS[key], evidence, available: true }
}

function experienceDimension(req: Requirements, c: CandRow): Dimension {
  const key: DimensionKey = 'experience'
  const min = req.minExperienceYears
  const yrs = c.total_experience_years == null ? null : Number(c.total_experience_years)
  if (min == null) return { key, label: LABELS[key], score: 0, weight: WEIGHTS[key], evidence: [{ requirement: 'Minimum experience', status: 'unverified', evidence: 'the job does not state a minimum' }], available: false }
  if (yrs == null) return { key, label: LABELS[key], score: 0, weight: WEIGHTS[key], evidence: [{ requirement: `${min}+ years`, status: 'unverified', evidence: 'candidate experience not stated or computed' }], available: true }
  const ratio = Math.min(1, yrs / Math.max(0.5, min))
  return { key, label: LABELS[key], score: Math.round(ratio * 100), weight: WEIGHTS[key], evidence: [{ requirement: `${min}+ years`, status: ratio >= 1 ? 'matched' : ratio >= 0.6 ? 'partial' : 'missing', evidence: `${yrs} years on record` }], available: true }
}

function locationDimension(job: JobRow, c: CandRow): Dimension {
  const key: DimensionKey = 'location'
  const want = tokens(job.location)
  if (!want.length) return { key, label: LABELS[key], score: 0, weight: WEIGHTS[key], evidence: [], available: false }
  const mine = [c.location, c.city, c.country].filter(Boolean).join(' ').toLowerCase()
  const pref = (c.preferred_location ?? '').toLowerCase()
  const hit = want.some((t) => mine.includes(t))
  const prefHit = want.some((t) => pref.includes(t))
  const status: Evidence['status'] = hit ? 'matched' : prefHit ? 'partial' : mine ? 'missing' : 'unverified'
  return { key, label: LABELS[key], score: hit ? 100 : prefHit ? 70 : 0, weight: WEIGHTS[key], evidence: [{ requirement: job.location, status, evidence: hit ? `based in ${c.location ?? c.city ?? c.country}` : prefHit ? `prefers ${c.preferred_location}` : mine ? `based in ${c.location ?? c.city ?? c.country}` : 'location not stated' }], available: true }
}

function titleDimension(job: JobRow, c: CandRow): Dimension {
  const key: DimensionKey = 'title'
  const want = job.title.toLowerCase().split(/[^a-z0-9+#.]+/).filter((t) => t.length > 2 && !ROLE_WORDS.has(t))
  if (!want.length) return { key, label: LABELS[key], score: 0, weight: WEIGHTS[key], evidence: [], available: false }
  const titles = [c.current_designation, ...c.titles].filter((t): t is string => Boolean(t)).map((t) => t.toLowerCase())
  let best = 0; let bestTitle: string | null = null
  for (const t of titles) { const n = want.filter((w) => t.includes(w)).length / want.length; if (n > best) { best = n; bestTitle = t } }
  return { key, label: LABELS[key], score: Math.round(best * 100), weight: WEIGHTS[key], evidence: [{ requirement: job.title, status: best >= 0.99 ? 'matched' : best > 0 ? 'partial' : titles.length ? 'missing' : 'unverified', evidence: bestTitle ? `held "${bestTitle}"` : titles.length ? `titles: ${titles.slice(0, 3).join(', ')}` : 'no titles on record' }], available: true }
}

function semanticDimension(jobVec: number[] | null, c: CandRow): Dimension {
  const key: DimensionKey = 'semantic'
  if (!jobVec || !c.vector) return { key, label: LABELS[key], score: 0, weight: WEIGHTS[key], evidence: [{ requirement: 'CV similarity', status: 'unverified', evidence: jobVec ? 'CV not embedded yet' : 'no embedding model configured' }], available: false }
  const cos = cosine(jobVec, c.vector)
  const score = semanticScore(cos)
  return { key, label: LABELS[key], score, weight: WEIGHTS[key], evidence: [{ requirement: 'CV similarity', status: score >= 60 ? 'matched' : score >= 35 ? 'partial' : 'missing', evidence: `cosine ${cos.toFixed(3)} against the job description` }], available: true }
}

export function scoreCandidate(job: JobRow, req: Requirements, jobVec: number[] | null, c: CandRow): CandidateMatch {
  const dims = [skillDimension('mandatory_skills', req.mandatorySkills, c), skillDimension('preferred_skills', req.preferredSkills, c), experienceDimension(req, c), semanticDimension(jobVec, c), locationDimension(job, c), titleDimension(job, c)]
  const usable = dims.filter((d) => d.available)
  const wsum = usable.reduce((s, d) => s + d.weight, 0) || 1
  const overall = Math.round(usable.reduce((s, d) => s + d.score * d.weight, 0) / wsum)
  return {
    candidate: { id: c.id, reference: c.reference, full_name: c.full_name, email: c.email, current_designation: c.current_designation, current_company: c.current_company, total_experience_years: c.total_experience_years, location: c.location, country: c.country, candidate_status: c.candidate_status, notice_period: c.notice_period, top_skills: c.skills.slice(0, 8) },
    overall, dimensions: dims, applied: c.application_id ? { id: c.application_id, status: c.application_status ?? 'submitted' } : null, resume_id: c.resume_id,
  }
}

async function loadJob(db: Queryable, jobId: string) {
  const job = (await db.query<JobRow>('SELECT * FROM jobs WHERE id = $1', [jobId])).rows[0]
  if (!job) throw notFound('Job not found')
  return job
}

async function jobVector(db: Queryable, config: Config, job: JobRow, fetchImpl: typeof fetch) {
  if (!embeddingsConfigured(config)) return null
  try { return (await getEmbedding(db, config, 'job', job.id)) ?? (await upsertEmbedding(db, config, 'job', job.id, jobEmbeddingText(job), fetchImpl)) } catch { return null }
}

const CAND_SELECT = (where: string, jobParam: string, embedParam: string, limitParam: string) => `
  SELECT c.id, c.reference, c.full_name, c.email::text AS email, c.current_designation, c.current_company, c.total_experience_years, c.location, c.city, c.country, c.preferred_location, c.candidate_status, c.notice_period,
         COALESCE((SELECT array_agg(cs.skill ORDER BY cs.source DESC, cs.skill) FROM candidate_skills cs WHERE cs.candidate_id = c.id), '{}') AS skills,
         COALESCE((SELECT jsonb_object_agg(cs.skill, cs.source) FROM candidate_skills cs WHERE cs.candidate_id = c.id), '{}'::jsonb) AS skill_sources,
         COALESCE((SELECT array_agg(ce.title) FROM candidate_experience ce WHERE ce.candidate_id = c.id AND ce.title IS NOT NULL), '{}') AS titles,
         r.id AS resume_id, left(e.raw_text, 60000) AS raw_text, emb.vector,
         a.id AS application_id, a.status::text AS application_status
  FROM candidates c
  LEFT JOIN LATERAL (SELECT id FROM resumes x WHERE x.candidate_id = c.id AND x.is_current AND x.storage_status NOT IN ('deleted') ORDER BY uploaded_at DESC LIMIT 1) r ON true
  LEFT JOIN resume_extractions e ON e.resume_id = r.id
  LEFT JOIN LATERAL (SELECT vector FROM embeddings v WHERE v.entity_type = 'resume' AND v.entity_id = r.id AND v.model = ${embedParam} LIMIT 1) emb ON true
  LEFT JOIN LATERAL (SELECT id, status FROM applications ap WHERE ap.candidate_id = c.id AND ap.job_id = ${jobParam} ORDER BY submitted_at DESC LIMIT 1) a ON true
  WHERE ${where}
  ORDER BY c.updated_at DESC LIMIT ${limitParam}`

/** Ranks data-bank candidates for a job. Optional filters narrow the pool first (same validated schema as search). */
export async function matchCandidatesForJob(db: Queryable, config: Config, jobId: string, filters: Partial<CandidateFilters> = {}, opts: { limit?: number } = {}, fetchImpl: typeof fetch = fetch) {
  const job = await loadJob(db, jobId)
  const req = analyseJob({ ...job, min_experience_years: job.min_experience_years == null ? null : Number(job.min_experience_years) })
  const vec = await jobVector(db, config, job, fetchImpl)
  const f = candidateFilters.parse({ ...filters, page: 1, limit: 100 })
  const { where, params, whereParamCount } = compileFilters(f, 3)
  const sql = CAND_SELECT(where, '$1', '$2', `$${whereParamCount + 3}`)
  const rows = (await db.query<CandRow>(sql, [jobId, config.AI_EMBED_MODEL ?? '', ...params.slice(0, whereParamCount), SCAN_LIMIT])).rows
  const matches = rows.map((c) => scoreCandidate(job, req, vec, c)).sort((a, b) => b.overall - a.overall).slice(0, opts.limit ?? 50)
  return { job: { id: job.id, title: job.title, slug: job.slug, status: job.status, location: job.location }, requirements: req, scanned: rows.length, semantic: Boolean(vec), matches }
}

/** The reverse view: which open jobs fit one candidate. */
export async function matchJobsForCandidate(db: Queryable, config: Config, candidateId: string, fetchImpl: typeof fetch = fetch) {
  const jobs = (await db.query<JobRow>(`SELECT * FROM jobs WHERE status IN ('published', 'paused') ORDER BY created_at DESC LIMIT 100`)).rows
  const sql = CAND_SELECT('c.id = $3', '$1', '$2', '1')
  const out: { job: { id: string; title: string; slug: string; status: string; location: string }; overall: number; dimensions: Dimension[]; applied: { id: string; status: string } | null }[] = []
  for (const job of jobs) {
    const c = (await db.query<CandRow>(sql, [job.id, config.AI_EMBED_MODEL ?? '', candidateId])).rows[0]
    if (!c) throw notFound('Candidate not found')
    const req = analyseJob({ ...job, min_experience_years: job.min_experience_years == null ? null : Number(job.min_experience_years) })
    const m = scoreCandidate(job, req, await jobVector(db, config, job, fetchImpl), c)
    out.push({ job: { id: job.id, title: job.title, slug: job.slug, status: job.status, location: job.location }, overall: m.overall, dimensions: m.dimensions, applied: m.applied })
  }
  return out.sort((a, b) => b.overall - a.overall)
}
