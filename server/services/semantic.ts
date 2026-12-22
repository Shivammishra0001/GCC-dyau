import type { Config } from '../config.js'
import type { Db, Queryable } from '../db/pool.js'
import { notFound } from '../lib/errors.js'
import { cosine, embeddingsConfigured, embedTexts, getEmbedding, jobEmbeddingText, rankCandidates, resumeEmbeddingText, semanticScore, upsertEmbedding, type SimilarCandidate } from './embeddings.js'
import { getExtraction, type Structured } from './extraction.js'
import { enqueue } from './queue.js'

/**
 * Semantic-matching use cases on top of services/embeddings.ts:
 *  - attach a job↔resume similarity to each screening evaluation (shown separately from the score),
 *  - candidates similar to a job (discovery across all indexed resumes),
 *  - free-text semantic candidate search,
 *  - a background backfill that indexes resumes screened before embeddings were enabled.
 */
export type SemanticSignal = { model: string; cosine: number; score: number; version: string }

async function jobVector(db: Queryable, config: Config, jobId: string) {
  const r = await db.query('SELECT id, title, category, department, required_skills, preferred_skills, technologies, min_experience_years, education, responsibilities, description, summary FROM jobs WHERE id = $1', [jobId])
  if (!r.rows[0]) throw notFound('Job not found')
  return upsertEmbedding(db, config, 'job', jobId, jobEmbeddingText(r.rows[0]))
}

/** Computed before the evaluation row is written, so a stored evaluation is complete the moment ai_status turns 'completed'. */
export async function computeSemanticSignal(pool: Db, config: Config, applicationId: string, input: { text: string; structured: Structured | null; resumeId: string | null }): Promise<SemanticSignal | null> {
  if (!embeddingsConfigured(config) || !input.resumeId || !input.text.trim()) return null
  const app = await pool.query<{ job_id: string }>('SELECT job_id FROM applications WHERE id = $1', [applicationId])
  if (!app.rows[0]) return null
  const [jv, rv] = await Promise.all([jobVector(pool, config, app.rows[0].job_id), upsertEmbedding(pool, config, 'resume', input.resumeId, resumeEmbeddingText(input.text, input.structured))])
  const cos = cosine(jv, rv)
  return { model: config.AI_EMBED_MODEL!, cosine: Math.round(cos * 1000) / 1000, score: semanticScore(cos), version: '2026.12.01-1' }
}

export async function similarCandidatesForJob(db: Queryable, config: Config, jobId: string, limit = 20): Promise<{ model: string; indexed: number; items: SimilarCandidate[] }> {
  const v = await jobVector(db, config, jobId)
  const indexed = await db.query<{ count: string }>(`SELECT count(*) FROM embeddings WHERE entity_type = 'resume' AND model = $1`, [config.AI_EMBED_MODEL ?? ''])
  return { model: config.AI_EMBED_MODEL!, indexed: Number(indexed.rows[0].count), items: await rankCandidates(db, config, v, { jobId, limit }) }
}

export async function semanticCandidateSearch(db: Queryable, config: Config, query: string, limit = 20) {
  const { vectors, model } = await embedTexts(config, [query])
  const indexed = await db.query<{ count: string }>(`SELECT count(*) FROM embeddings WHERE entity_type = 'resume' AND model = $1`, [config.AI_EMBED_MODEL ?? ''])
  return { model, indexed: Number(indexed.rows[0].count), items: await rankCandidates(db, config, vectors[0], { limit }) }
}

/** Queue one background pass that embeds every resume with a completed text extraction but no vector for the current model. */
export async function queueResumeBackfill(db: Queryable) {
  const pending = await db.query<{ count: string }>(`SELECT count(*) FROM resume_extractions x WHERE x.status = 'completed' AND NOT EXISTS (SELECT 1 FROM embeddings e WHERE e.entity_type = 'resume' AND e.entity_id = x.resume_id)`)
  const job = await enqueue(db, 'embed_resumes', { requestedAt: new Date().toISOString() }, { idempotencyKey: `embed_resumes:${new Date().toISOString().slice(0, 13)}`, maxAttempts: 2 })
  return { pending: Number(pending.rows[0].count), queued: Boolean(job) }
}

export async function embedResumesBackfill(pool: Db, config: Config) {
  if (!embeddingsConfigured(config)) return { skipped: 'embeddings not configured' }
  const rows = await pool.query<{ resume_id: string }>(`SELECT x.resume_id FROM resume_extractions x WHERE x.status = 'completed' AND NOT EXISTS (SELECT 1 FROM embeddings e WHERE e.entity_type = 'resume' AND e.entity_id = x.resume_id AND e.model = $1) ORDER BY x.created_at DESC LIMIT 500`, [config.AI_EMBED_MODEL])
  let done = 0
  for (const { resume_id } of rows.rows) {
    const ex = await getExtraction(pool, resume_id)
    if (!ex || !ex.raw_text.trim()) continue
    await upsertEmbedding(pool, config, 'resume', resume_id, resumeEmbeddingText(ex.raw_text, ex.structured ?? null))
    done++
  }
  return { embedded: done, remaining: Math.max(0, rows.rows.length - done) }
}

export { getEmbedding }
