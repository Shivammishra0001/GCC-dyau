import { createHash } from 'node:crypto'
import type { Config } from '../config.js'
import type { Queryable } from '../db/pool.js'
import { resolveAiProvider } from './llm.js'
import type { Structured } from './extraction.js'

/**
 * Text embeddings (bge-m3 through Ollama, or any OpenAI-compatible /embeddings endpoint) for semantic matching:
 *  - job ↔ resume similarity shown next to the rule-based / model screening (a separate, documented signal — it never
 *    changes the overall score and never decides anything),
 *  - "candidates similar to this job" discovery across every stored resume,
 *  - semantic candidate search for recruiters.
 * Vectors live in the `embeddings` table keyed by (entity, model, content hash) so unchanged text is never re-embedded.
 */
export const EMBEDDING_VERSION = '2026.12.01-1'

export const embeddingsConfigured = (c: Config) => Boolean(c.AI_EMBED_MODEL) && resolveAiProvider(c).kind !== 'none' && resolveAiProvider(c).kind !== 'anthropic'

const sha = (t: string) => createHash('sha256').update(t).digest('hex')

/** Embeds texts with the configured backend. Ollama's native /api/embed is used when the base URL is Ollama; otherwise the OpenAI-compatible /embeddings route. */
export async function embedTexts(config: Config, texts: string[], fetchImpl: typeof fetch = fetch): Promise<{ model: string; vectors: number[][] }> {
  const provider = resolveAiProvider(config)
  const model = config.AI_EMBED_MODEL
  if (!model || provider.kind === 'none' || provider.kind === 'anthropic') throw new Error('No embedding model configured (set AI_EMBED_MODEL / OLLAMA_EMBED_MODEL, e.g. bge-m3)')
  const input = texts.map((t) => t.slice(0, 8_000)) // bge-m3 handles 8k tokens; keep requests bounded
  const ctrl = new AbortController()
  const t = setTimeout(() => ctrl.abort(), config.AI_TIMEOUT_MS)
  try {
    if (provider.kind === 'ollama') {
      const r = await fetchImpl(`${provider.baseUrl}/api/embed`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model, input, keep_alive: '10m' }), signal: ctrl.signal })
      if (!r.ok) throw new Error(`Ollama embed ${r.status}: ${(await r.text()).slice(0, 200)}`)
      const j = (await r.json()) as { model?: string; embeddings?: number[][]; error?: string }
      if (j.error) throw new Error(`Ollama embed: ${j.error}`)
      if (!j.embeddings || j.embeddings.length !== input.length) throw new Error('Ollama embed returned an unexpected number of vectors')
      return { model: j.model ?? model, vectors: j.embeddings }
    }
    const headers: Record<string, string> = { 'content-type': 'application/json', ...(config.AI_API_KEY ? { authorization: `Bearer ${config.AI_API_KEY}` } : {}) }
    const r = await fetchImpl(`${provider.baseUrl}/embeddings`, { method: 'POST', headers, body: JSON.stringify({ model, input }), signal: ctrl.signal })
    if (!r.ok) throw new Error(`${provider.label} embeddings ${r.status}: ${(await r.text()).slice(0, 200)}`)
    const j = (await r.json()) as { model?: string; data?: { index: number; embedding: number[] }[]; error?: { message?: string } }
    if (j.error) throw new Error(`${provider.label} embeddings: ${j.error.message}`)
    if (!j.data || j.data.length !== input.length) throw new Error('embeddings endpoint returned an unexpected number of vectors')
    return { model: j.model ?? model, vectors: [...j.data].sort((a, b) => a.index - b.index).map((d) => d.embedding) }
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw new Error(`embedding request timed out after ${Math.round(config.AI_TIMEOUT_MS / 1000)}s`)
    throw e
  } finally { clearTimeout(t) }
}

export function cosine(a: number[], b: number[]) {
  if (a.length !== b.length || !a.length) return 0
  let dot = 0, na = 0, nb = 0
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i] }
  return na && nb ? dot / Math.sqrt(na * nb) : 0
}

/**
 * Rubric: cosine similarity between a job's requirement text and a resume, rescaled so that bge-m3's typical range for
 * unrelated (≈0.35) … strongly related (≈0.80) professional texts maps onto 0–100. It is a monotonic rescaling for
 * ranking and triage, not a probability of hiring success. Documented in docs/AI_MODELS.md.
 */
export const semanticScore = (cos: number) => Math.round(Math.max(0, Math.min(1, (cos - 0.35) / 0.45)) * 100)

/** Text that represents a job for matching: title, skills, requirements and the first part of the description. */
export function jobEmbeddingText(j: { title: string; category?: string | null; department?: string | null; required_skills?: string[] | null; preferred_skills?: string[] | null; technologies?: string[] | null; min_experience_years?: unknown; education?: string[] | null; responsibilities?: string | null; description?: string | null; summary?: string | null }) {
  return [
    `Job title: ${j.title}`,
    j.category ? `Category: ${j.category}` : '',
    j.department ? `Department: ${j.department}` : '',
    j.required_skills?.length ? `Required skills: ${j.required_skills.join(', ')}` : '',
    j.preferred_skills?.length ? `Preferred skills: ${j.preferred_skills.join(', ')}` : '',
    j.technologies?.length ? `Technologies: ${j.technologies.join(', ')}` : '',
    j.min_experience_years != null ? `Minimum experience: ${j.min_experience_years} years` : '',
    j.education?.length ? `Education: ${j.education.join('; ')}` : '',
    j.summary ?? '',
    (j.responsibilities ?? '').slice(0, 2_000),
    (j.description ?? '').slice(0, 3_000),
  ].filter(Boolean).join('\n')
}

/** Text that represents a candidate: skills, experience summaries, education, then the raw resume (truncated). Contact details are left out. */
export function resumeEmbeddingText(rawText: string, s: Structured | null) {
  const parts = s ? [
    s.skills.length ? `Skills: ${s.skills.join(', ')}` : '',
    s.certifications.length ? `Certifications: ${s.certifications.join(', ')}` : '',
    s.totalExperienceYears != null ? `Experience: ${s.totalExperienceYears} years` : '',
    ...s.experience.map((e) => [e.title, e.company, e.summary].filter(Boolean).join(' — ')),
    ...s.education.map((e) => [e.degree, e.institution].filter(Boolean).join(', ')),
  ] : []
  return [...parts.filter(Boolean), rawText.replace(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi, '').replace(/\+?\d[\d\s().-]{8,}\d/g, '').slice(0, 5_000)].join('\n')
}

export type EntityType = 'job' | 'resume'

/** Embed and store unless the same text was embedded with the same model before. Returns the vector. */
export async function upsertEmbedding(db: Queryable, config: Config, entity: EntityType, entityId: string, text: string, fetchImpl: typeof fetch = fetch) {
  const model = config.AI_EMBED_MODEL!
  const hash = sha(text)
  const existing = await db.query<{ vector: number[] }>('SELECT vector FROM embeddings WHERE entity_type = $1 AND entity_id = $2 AND model = $3 AND content_sha = $4', [entity, entityId, model, hash])
  if (existing.rows[0]) return existing.rows[0].vector
  const { vectors } = await embedTexts(config, [text], fetchImpl)
  const v = vectors[0]
  await db.query(
    `INSERT INTO embeddings (entity_type, entity_id, model, dims, vector, content_sha, version) VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (entity_type, entity_id, model) DO UPDATE SET dims = EXCLUDED.dims, vector = EXCLUDED.vector, content_sha = EXCLUDED.content_sha, version = EXCLUDED.version, created_at = now()`,
    [entity, entityId, model, v.length, v, hash, EMBEDDING_VERSION],
  )
  return v
}

export async function getEmbedding(db: Queryable, config: Config, entity: EntityType, entityId: string) {
  const r = await db.query<{ vector: number[] }>('SELECT vector FROM embeddings WHERE entity_type = $1 AND entity_id = $2 AND model = $3', [entity, entityId, config.AI_EMBED_MODEL ?? ''])
  return r.rows[0]?.vector ?? null
}

export type SimilarCandidate = { candidate_id: string; full_name: string; email: string; headline: string | null; resume_id: string; cosine: number; score: number; applied: boolean }

/**
 * Ranks every candidate with an embedded resume against a vector (a job, or an ad-hoc query). Done in SQL-free JS on
 * purpose: volumes are modest and pgvector is not a dependency; the query is bounded to the newest `scan` resumes.
 */
export async function rankCandidates(db: Queryable, config: Config, vector: number[], opts: { jobId?: string | null; limit?: number; scan?: number } = {}): Promise<SimilarCandidate[]> {
  const r = await db.query<{ entity_id: string; vector: number[]; candidate_id: string; full_name: string; email: string; headline: string | null; applied: boolean }>(
    `SELECT e.entity_id, e.vector, c.id AS candidate_id, c.full_name, c.email::text AS email, c.headline,
            EXISTS (SELECT 1 FROM applications a WHERE a.candidate_id = c.id AND a.job_id = $2::uuid) AS applied
     FROM embeddings e JOIN resumes r ON r.id = e.entity_id::uuid JOIN candidates c ON c.id = r.candidate_id
     WHERE e.entity_type = 'resume' AND e.model = $1
     ORDER BY e.created_at DESC LIMIT $3`,
    [config.AI_EMBED_MODEL ?? '', opts.jobId ?? null, opts.scan ?? 2000],
  )
  const best = new Map<string, SimilarCandidate>()
  for (const row of r.rows) {
    const cos = cosine(vector, row.vector)
    const prev = best.get(row.candidate_id)
    if (!prev || prev.cosine < cos) best.set(row.candidate_id, { candidate_id: row.candidate_id, full_name: row.full_name, email: row.email, headline: row.headline, resume_id: row.entity_id, cosine: Math.round(cos * 1000) / 1000, score: semanticScore(cos), applied: row.applied })
  }
  return Array.from(best.values()).sort((a, b) => b.cosine - a.cosine).slice(0, opts.limit ?? 20)
}
