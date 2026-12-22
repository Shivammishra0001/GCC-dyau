import type { Config } from '../../config.js'
import { withTransaction, type Db, type Queryable } from '../../db/pool.js'
import { conflict, notFound } from '../../lib/errors.js'
import { logActivity } from '../activity.js'
import { cosine, embeddingsConfigured, embedTexts, jobEmbeddingText, semanticScore, upsertEmbedding } from '../embeddings.js'
import { getExtraction, heuristicStructure, type Structured } from '../extraction.js'
import { resolveAiProvider } from '../llm.js'
import { notify } from '../notifications.js'
import { enqueue } from '../queue.js'
import { analyseJob, deterministicEvaluation, EVALUATION_VERSION, getJobWeights, llmEvaluation } from '../screening.js'
import { sourceById, SOURCES } from './connectors.js'
import { criteriaSchema } from './criteria.js'
import { SourceError, type ConnectionStatus, type NormalizedProfile, type SearchCriteria, type SourceContext } from './types.js'

/**
 * Sourcing runs: QUEUED → SEARCHING → NORMALIZING → MATCHING → READY_FOR_REVIEW | PARTIALLY_COMPLETED | FAILED | CANCELLED
 * (COMPLETED when a recruiter closes the review). Runs are queue jobs; progress and per-source errors live on the run
 * row, profiles and matches are written as they arrive, and cancellation is checked between steps.
 */
export type RunStatus = 'queued' | 'searching' | 'normalizing' | 'matching' | 'ready_for_review' | 'completed' | 'partially_completed' | 'failed' | 'cancelled'
export type SourceProgress = { status: 'pending' | 'running' | 'done' | 'partial' | 'skipped' | 'failed'; found: number; error: string | null; detail?: string | null; started_at?: string; finished_at?: string }
export const MATCH_STATUSES = ['discovered', 'reviewed', 'shortlisted', 'contact_approved', 'contacted', 'interested', 'applied', 'not_interested', 'archived'] as const
export type MatchStatus = (typeof MATCH_STATUSES)[number]

const ctxOf = (db: Queryable, config: Config, fetchImpl: typeof fetch = fetch): SourceContext => ({ db, config, fetchImpl })
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

// ---------------------------------------------------------------------------------------------------------------
// Sources
// ---------------------------------------------------------------------------------------------------------------
const statusCache = new Map<string, { at: number; status: ConnectionStatus }>()
export async function sourceStatuses(db: Queryable, config: Config, opts: { fresh?: boolean; fetchImpl?: typeof fetch } = {}) {
  const rows = await db.query<{ id: string; enabled: boolean; settings: Record<string, unknown>; last_sync_at: string | null; last_checked_at: string | null }>('SELECT id, enabled, settings, last_sync_at, last_checked_at FROM sourcing_sources')
  const out = []
  for (const s of SOURCES) {
    const row = rows.rows.find((r) => r.id === s.id)
    const cached = statusCache.get(s.id)
    let status = cached && !opts.fresh && Date.now() - cached.at < 10 * 60_000 ? cached.status : null
    if (!status) {
      status = await s.checkConnection(ctxOf(db, config, opts.fetchImpl)).catch((e) => ({ status: 'unavailable' as const, detail: (e as Error).message.slice(0, 200), requires: [], checkedAt: new Date().toISOString() }))
      statusCache.set(s.id, { at: Date.now(), status })
      await db.query('INSERT INTO sourcing_sources (id, last_checked_at, last_status, last_detail) VALUES ($1, now(), $2, $3) ON CONFLICT (id) DO UPDATE SET last_checked_at = now(), last_status = EXCLUDED.last_status, last_detail = EXCLUDED.last_detail', [s.id, status.status, status.detail])
    }
    out.push({ id: s.id, name: s.name, kind: s.kind, capabilities: s.capabilities, usageRestrictions: s.usageRestrictions, setupHelp: s.setupHelp, enabled: row?.enabled ?? true, settings: row?.settings ?? {}, lastSyncAt: row?.last_sync_at ?? null, ...status, operational: status.status === 'connected' && (row?.enabled ?? true) })
  }
  return out
}
export async function setSourceEnabled(db: Queryable, id: string, enabled: boolean) {
  if (!sourceById(id)) throw notFound('Unknown source')
  await db.query('INSERT INTO sourcing_sources (id, enabled) VALUES ($1, $2) ON CONFLICT (id) DO UPDATE SET enabled = EXCLUDED.enabled, updated_at = now()', [id, enabled])
}

// ---------------------------------------------------------------------------------------------------------------
// Runs
// ---------------------------------------------------------------------------------------------------------------
export type RunInput = { jobId: string; sources: string[]; criteria: SearchCriteria; maxResults: number; requestedBy: string | null; scheduleId?: string | null }

export async function createRun(db: Queryable, input: RunInput) {
  const job = await db.query<{ id: string; status: string; title: string }>('SELECT id, status, title FROM jobs WHERE id = $1', [input.jobId])
  if (!job.rows[0]) throw notFound('Job not found')
  const sources = input.sources.filter((s) => sourceById(s))
  if (!sources.length) throw conflict('Select at least one known candidate source.')
  const criteria = criteriaSchema.parse(input.criteria)
  const r = await db.query<{ id: string }>(
    `INSERT INTO sourcing_runs (job_id, schedule_id, sources, criteria, max_results, requested_by, progress) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
    [input.jobId, input.scheduleId ?? null, sources, JSON.stringify(criteria), input.maxResults, input.requestedBy, JSON.stringify(Object.fromEntries(sources.map((s) => [s, { status: 'pending', found: 0, error: null }])))],
  )
  const id = r.rows[0].id
  await enqueue(db, 'sourcing_run', { runId: id }, { idempotencyKey: `sourcing:${id}`, maxAttempts: 2 })
  await logActivity(db, { actorType: input.requestedBy ? 'admin' : 'system', actorId: input.requestedBy, action: 'sourcing.run_requested', entityType: 'sourcing_run', entityId: id, details: { jobId: input.jobId, jobTitle: job.rows[0].title, sources, maxResults: input.maxResults, scheduleId: input.scheduleId ?? null } })
  return getRun(db, id)
}

export async function getRun(db: Queryable, id: string) {
  const r = await db.query(`SELECT r.*, j.title AS job_title, j.slug AS job_slug, u.email AS requested_by_email,
    (SELECT count(*) FROM sourcing_matches m WHERE m.run_id = r.id AND m.status IN ('shortlisted','contact_approved','contacted','interested','applied'))::int AS shortlisted
    FROM sourcing_runs r JOIN jobs j ON j.id = r.job_id LEFT JOIN admin_users u ON u.id = r.requested_by WHERE r.id = $1`, [id])
  if (!r.rows[0]) throw notFound('Sourcing run not found')
  return r.rows[0] as { id: string; job_id: string; status: RunStatus; sources: string[]; criteria: SearchCriteria; max_results: number; progress: Record<string, SourceProgress>; discovered: number; evaluated: number; new_matches: number; error: string | null; requested_by: string | null; started_at: string | null; finished_at: string | null; cancel_requested_at: string | null; created_at: string; updated_at: string; job_title: string; job_slug: string; requested_by_email: string | null; shortlisted: number; schedule_id: string | null }
}

export async function listRuns(db: Queryable, f: { status?: string; jobId?: string; limit: number; offset: number }) {
  const params: unknown[] = []
  const where: string[] = []
  if (f.status) { params.push(f.status); where.push(`r.status = $${params.length}`) }
  if (f.jobId) { params.push(f.jobId); where.push(`r.job_id = $${params.length}`) }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : ''
  const total = await db.query<{ count: string }>(`SELECT count(*) FROM sourcing_runs r ${w}`, params)
  params.push(f.limit, f.offset)
  const rows = await db.query(`SELECT r.id, r.job_id, r.status, r.sources, r.max_results, r.discovered, r.evaluated, r.new_matches, r.error, r.started_at, r.finished_at, r.created_at, r.schedule_id, j.title AS job_title, u.email AS requested_by_email,
    (SELECT count(*) FROM sourcing_matches m WHERE m.run_id = r.id AND m.status IN ('shortlisted','contact_approved','contacted','interested','applied'))::int AS shortlisted
    FROM sourcing_runs r JOIN jobs j ON j.id = r.job_id LEFT JOIN admin_users u ON u.id = r.requested_by ${w} ORDER BY r.created_at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`, params)
  return { items: rows.rows, total: Number(total.rows[0].count) }
}

export async function cancelRun(db: Queryable, id: string, adminId: string) {
  const run = await getRun(db, id)
  if (['ready_for_review', 'completed', 'partially_completed', 'failed', 'cancelled'].includes(run.status)) throw conflict(`This run already finished (${run.status}).`)
  await db.query(`UPDATE sourcing_runs SET cancel_requested_at = now(), status = CASE WHEN status = 'queued' THEN 'cancelled' ELSE status END, finished_at = CASE WHEN status = 'queued' THEN now() ELSE finished_at END WHERE id = $1`, [id])
  await logActivity(db, { actorType: 'admin', actorId: adminId, action: 'sourcing.run_cancelled', entityType: 'sourcing_run', entityId: id })
  return getRun(db, id)
}
export async function completeRun(db: Queryable, id: string, adminId: string) {
  const run = await getRun(db, id)
  if (!['ready_for_review', 'partially_completed'].includes(run.status)) throw conflict('Only a run that is ready for review can be marked reviewed.')
  await db.query(`UPDATE sourcing_runs SET status = 'completed' WHERE id = $1`, [id])
  await logActivity(db, { actorType: 'admin', actorId: adminId, action: 'sourcing.run_completed', entityType: 'sourcing_run', entityId: id })
  return getRun(db, id)
}

const isCancelled = async (db: Queryable, runId: string) => Boolean((await db.query<{ c: string | null }>('SELECT cancel_requested_at AS c FROM sourcing_runs WHERE id = $1', [runId])).rows[0]?.c)
const setStatus = (db: Queryable, runId: string, status: RunStatus) => db.query('UPDATE sourcing_runs SET status = $2 WHERE id = $1', [runId, status])
const saveProgress = (db: Queryable, runId: string, source: string, p: SourceProgress) => db.query(`UPDATE sourcing_runs SET progress = progress || jsonb_build_object($2::text, $3::jsonb) WHERE id = $1`, [runId, source, JSON.stringify(p)])

/** Background handler. Idempotent: a finished run is not re-run. */
export async function runSourcing(pool: Db, config: Config, runId: string, fetchImpl: typeof fetch = fetch) {
  const run = await getRun(pool, runId)
  if (!['queued', 'searching', 'normalizing', 'matching'].includes(run.status)) return { skipped: run.status }
  if (run.cancel_requested_at) { await finish(pool, runId, 'cancelled'); return { cancelled: true } }
  await pool.query(`UPDATE sourcing_runs SET status = 'searching', started_at = coalesce(started_at, now()) WHERE id = $1`, [runId])
  const ctx = ctxOf(pool, config, fetchImpl)
  const job = await pool.query('SELECT * FROM jobs WHERE id = $1', [run.job_id])
  if (!job.rows[0]) { await finish(pool, runId, 'failed', 'job no longer exists'); return { failed: true } }

  // ---- SEARCHING: every selected source, independently ----
  const perSource = run.max_results
  let anyOk = false, anyFailed = false
  for (const sid of run.sources) {
    if (await isCancelled(pool, runId)) { await finish(pool, runId, 'cancelled'); return { cancelled: true } }
    const src = sourceById(sid)
    const started_at = new Date().toISOString()
    if (!src) { await saveProgress(pool, runId, sid, { status: 'skipped', found: 0, error: 'unknown source', started_at }); continue }
    const enabled = await pool.query<{ enabled: boolean }>('SELECT enabled FROM sourcing_sources WHERE id = $1', [sid])
    if (enabled.rows[0] && !enabled.rows[0].enabled) { await saveProgress(pool, runId, sid, { status: 'skipped', found: 0, error: 'source disabled by an administrator', started_at }); continue }
    const conn = await src.checkConnection(ctx).catch((e) => ({ status: 'unavailable' as const, detail: (e as Error).message, requires: [], checkedAt: '' }))
    if (conn.status !== 'connected') { await saveProgress(pool, runId, sid, { status: 'skipped', found: 0, error: `${conn.status.replace(/_/g, ' ')}: ${conn.detail}`, started_at }); anyFailed = true; continue }
    await saveProgress(pool, runId, sid, { status: 'running', found: 0, error: null, started_at })
    let found = 0, cursor: string | null = null, partial = false, error: string | null = null
    const warnings: string[] = []
    for (let page = 0; page < 20 && found < perSource; page++) {
      if (await isCancelled(pool, runId)) { await finish(pool, runId, 'cancelled'); return { cancelled: true } }
      let result
      try {
        result = await withRetry(() => src.searchCandidates(ctx, { ...run.criteria, jobId: run.job_id, limit: Math.min(100, perSource - found), cursor }))
      } catch (e) {
        const err = e as SourceError
        error = `${err.kind ?? 'error'}: ${err.message.slice(0, 300)}`
        partial = found > 0
        break
      }
      warnings.push(...result.warnings)
      for (const p of result.profiles) {
        if (found >= perSource) break
        await storeProfileMatch(pool, runId, run.job_id, p, config)
        found++
      }
      await pool.query('UPDATE sourcing_runs SET discovered = (SELECT count(*) FROM sourcing_matches WHERE run_id = $1) WHERE id = $1', [runId])
      if (!result.nextCursor || result.partial) { partial = partial || result.partial; break }
      cursor = result.nextCursor
    }
    if (error && !partial) { anyFailed = true; await saveProgress(pool, runId, sid, { status: 'failed', found, error, started_at, finished_at: new Date().toISOString() }) }
    else {
      anyOk = true
      if (error) anyFailed = true
      await saveProgress(pool, runId, sid, { status: error ? 'partial' : 'done', found, error, detail: warnings.length ? warnings.slice(0, 3).join(' · ') : null, started_at, finished_at: new Date().toISOString() })
      await pool.query('UPDATE sourcing_sources SET last_sync_at = now() WHERE id = $1', [sid])
    }
  }
  if (!anyOk) { await finish(pool, runId, 'failed', 'No source returned results. See the per-source messages.'); return { failed: true } }

  // ---- NORMALIZING: duplicates across sources (hard identifiers only) ----
  await setStatus(pool, runId, 'normalizing')
  await dedupeRun(pool, runId)

  // ---- MATCHING: semantic signal + the existing explainable evaluation ----
  await setStatus(pool, runId, 'matching')
  const j = job.rows[0]
  const req = analyseJob(j)
  const weights = await getJobWeights(pool, j)
  let jobVec: number[] | null = null
  if (embeddingsConfigured(config)) jobVec = await upsertEmbedding(pool, config, 'job', j.id, jobEmbeddingText(j), fetchImpl).catch(() => null)
  const matches = await pool.query<{ id: string; profile_id: string; profile_text: string | null; resume_id: string | null; name: string }>(`SELECT m.id, m.profile_id, p.profile_text, p.resume_id, p.name FROM sourcing_matches m JOIN sourced_profiles p ON p.id = m.profile_id WHERE m.run_id = $1 AND m.duplicate_of IS NULL AND m.evaluation IS NULL ORDER BY m.created_at`, [runId])
  let evaluated = 0
  for (const m of matches.rows) {
    if (await isCancelled(pool, runId)) { await finish(pool, runId, 'cancelled'); return { cancelled: true } }
    try {
      let text = m.profile_text ?? ''
      let structured: Structured | null = null
      if (m.resume_id) { const ex = await getExtraction(pool, m.resume_id); if (ex?.status === 'completed') { text = ex.raw_text || text; structured = ex.structured } }
      structured ??= heuristicStructure(text, [...j.required_skills, ...j.preferred_skills])
      let semantic: { model: string; cosine: number; score: number; version: string } | null = null
      if (jobVec && text.trim()) {
        try { const { vectors } = await embedTexts(config, [text.slice(0, 8_000)], fetchImpl); const c = cosine(jobVec, vectors[0]); semantic = { model: config.AI_EMBED_MODEL!, cosine: Math.round(c * 1000) / 1000, score: semanticScore(c), version: '2026.12.01-1' } } catch (e) { console.error('[sourcing] semantic', (e as Error).message) }
      }
      const base = deterministicEvaluation(text, structured, req, weights)
      let result: typeof base & { semantic?: typeof semantic } = base
      let provider = 'deterministic', model: string | null = null, evalError: string | null = null
      if (text.trim() && resolveAiProvider(config).kind !== 'none' && resolveAiProvider(config).model) {
        try { const llm = await llmEvaluation(config, text, structured, req, j, weights); result = llm.parsed; provider = resolveAiProvider(config).kind; model = llm.model } catch (e) { evalError = `${resolveAiProvider(config).label}: ${(e as Error).message.slice(0, 300)} — rule-based result stored instead.` }
      }
      if (semantic) result = { ...result, semantic }
      const prior = await pool.query<{ n: string }>('SELECT count(*) AS n FROM sourcing_matches m WHERE m.profile_id = $1 AND m.job_id = $2 AND m.run_id <> $3', [m.profile_id, j.id, runId])
      await pool.query(`UPDATE sourcing_matches SET evaluation = $2, provider = $3, model = $4, evaluation_version = $5, overall_score = $6, semantic = $7, evaluation_error = $8, is_new = $9 WHERE id = $1`, [m.id, JSON.stringify(result), provider, model, EVALUATION_VERSION, result.overallScore, semantic ? JSON.stringify(semantic) : null, evalError, Number(prior.rows[0].n) === 0])
      evaluated++
      await pool.query('UPDATE sourcing_runs SET evaluated = $2 WHERE id = $1', [runId, evaluated])
    } catch (e) {
      await pool.query('UPDATE sourcing_matches SET evaluation_error = $2 WHERE id = $1', [m.id, (e as Error).message.slice(0, 300)])
    }
  }
  const newCount = await pool.query<{ n: string }>('SELECT count(*) AS n FROM sourcing_matches WHERE run_id = $1 AND is_new AND duplicate_of IS NULL', [runId])
  await pool.query('UPDATE sourcing_runs SET new_matches = $2 WHERE id = $1', [runId, Number(newCount.rows[0].n)])
  const final: RunStatus = anyFailed ? 'partially_completed' : 'ready_for_review'
  await finish(pool, runId, final)
  const fresh = await getRun(pool, runId)
  await notify(pool, { type: 'sourcing', title: `Sourcing run ${final === 'ready_for_review' ? 'ready for review' : 'finished with some sources failing'}: ${fresh.job_title}`, body: `${fresh.discovered} profile(s) found, ${fresh.evaluated} evaluated, ${fresh.new_matches} new.`, link: `/admin/scraping?tab=results&run=${runId}` })
  await logActivity(pool, { actorType: 'system', actorId: null, action: `sourcing.run_${final}`, entityType: 'sourcing_run', entityId: runId, details: { discovered: fresh.discovered, evaluated: fresh.evaluated, new: fresh.new_matches } })
  return { status: final, discovered: fresh.discovered, evaluated }
}

async function finish(db: Queryable, runId: string, status: RunStatus, error?: string) {
  await db.query('UPDATE sourcing_runs SET status = $2, error = coalesce($3, error), finished_at = now() WHERE id = $1', [runId, status, error ?? null])
}

/** Transient provider problems are retried a bounded number of times; permission problems never are. */
async function withRetry<T>(fn: () => Promise<T>, attempts = 3): Promise<T> {
  let last: unknown
  for (let i = 0; i < attempts; i++) {
    try { return await fn() } catch (e) {
      last = e
      const err = e as SourceError
      if (!(err instanceof SourceError) || err.kind === 'permission' || err.kind === 'invalid') throw e
      if (i === attempts - 1) throw e
      await sleep(Math.min(err.retryAfterMs ?? 1000 * (i + 1), 10_000))
    }
  }
  throw last
}

/** Upsert the profile (keyed by source + external id) and attach it to the run once. Content hash avoids pointless rewrites. */
async function storeProfileMatch(pool: Db, runId: string, jobId: string, p: NormalizedProfile, config: Config) {
  const retentionDays = config.SOURCING_RETENTION_DAYS
  const content = JSON.stringify({ n: p.name, h: p.headline, l: p.location, e: p.experience_years, s: p.skills, ed: p.education, c: p.certifications, sum: p.professional_summary, t: p.profile_text })
  const sha = (await import('node:crypto')).createHash('sha256').update(content).digest('hex')
  await withTransaction(pool, async (tx) => {
    const r = await tx.query<{ id: string }>(
      `INSERT INTO sourced_profiles (source_id, external_id, candidate_id, resume_id, profile_url, name, headline, location, experience_years, skills, education, certifications, professional_summary, profile_text, email_hash, content_sha, source_updated_at, retrieved_at, retention_until, usage_restrictions)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,now(),$18,$19)
       ON CONFLICT (source_id, external_id) DO UPDATE SET candidate_id = EXCLUDED.candidate_id, resume_id = EXCLUDED.resume_id, profile_url = EXCLUDED.profile_url, name = EXCLUDED.name, headline = EXCLUDED.headline, location = EXCLUDED.location, experience_years = EXCLUDED.experience_years, skills = EXCLUDED.skills, education = EXCLUDED.education, certifications = EXCLUDED.certifications, professional_summary = EXCLUDED.professional_summary, profile_text = EXCLUDED.profile_text, email_hash = EXCLUDED.email_hash, content_sha = EXCLUDED.content_sha, source_updated_at = EXCLUDED.source_updated_at, retrieved_at = now(), retention_until = EXCLUDED.retention_until
       RETURNING id`,
      [p.source, p.external_id, p.candidate_id ?? null, p.resume_id ?? null, p.profile_url, p.name.slice(0, 160), p.headline, p.location, p.experience_years, p.skills.slice(0, 60), p.education.slice(0, 10), p.certifications.slice(0, 15), p.professional_summary, p.profile_text.slice(0, 20_000), p.email_hash ?? null, sha, p.source_updated_at, p.candidate_id ? null : new Date(Date.now() + retentionDays * 86_400_000).toISOString(), p.usage_restrictions ?? null],
    )
    await tx.query('INSERT INTO sourcing_matches (run_id, job_id, profile_id) VALUES ($1,$2,$3) ON CONFLICT (run_id, profile_id) DO NOTHING', [runId, jobId, r.rows[0].id])
  })
}

/** Same candidate / same hashed email across sources → duplicate (first kept). Name-only coincidences are flagged for a human, never merged. */
export async function dedupeRun(db: Queryable, runId: string) {
  const rows = await db.query<{ id: string; profile_id: string; source_id: string; candidate_id: string | null; email_hash: string | null; name: string; headline: string | null; skills: string[] }>(`SELECT m.id, m.profile_id, p.source_id, p.candidate_id, p.email_hash, p.name, p.headline, p.skills FROM sourcing_matches m JOIN sourced_profiles p ON p.id = m.profile_id WHERE m.run_id = $1 ORDER BY m.created_at`, [runId])
  const seenCandidate = new Map<string, string>()
  const seenEmail = new Map<string, string>()
  const seenName = new Map<string, { id: string; source: string; headline: string | null; skills: string[] }>()
  let duplicates = 0, ambiguous = 0
  for (const r of rows.rows) {
    const keyC = r.candidate_id, keyE = r.email_hash
    const dupOf = (keyC && seenCandidate.get(keyC)) || (keyE && seenEmail.get(keyE)) || null
    if (dupOf) { await db.query('UPDATE sourcing_matches SET duplicate_of = $2 WHERE id = $1', [r.id, dupOf]); duplicates++; continue }
    if (keyC) seenCandidate.set(keyC, r.id)
    if (keyE) seenEmail.set(keyE, r.id)
    const nameKey = r.name.toLowerCase().replace(/[^a-z\s]/g, '').replace(/\s+/g, ' ').trim()
    const prev = seenName.get(nameKey)
    if (prev && prev.source !== r.source_id) {
      const overlap = r.skills.filter((s) => prev.skills.map((x) => x.toLowerCase()).includes(s.toLowerCase())).length
      const sameHeadline = Boolean(prev.headline && r.headline && prev.headline.toLowerCase() === r.headline.toLowerCase())
      if (sameHeadline || overlap >= 3) { await db.query('UPDATE sourcing_matches SET needs_identity_review = true, identity_note = $2 WHERE id = $1', [r.id, `Same name as another result from ${prev.source}${sameHeadline ? ' with the same headline' : ` sharing ${overlap} skills`}. Confirm whether this is the same person before contacting.`]); ambiguous++ }
    } else if (!prev) seenName.set(nameKey, { id: r.id, source: r.source_id, headline: r.headline, skills: r.skills })
  }
  return { duplicates, ambiguous }
}

// ---------------------------------------------------------------------------------------------------------------
// Results, reviews, shortlist
// ---------------------------------------------------------------------------------------------------------------
const matchCols = `m.id, m.run_id, m.job_id, m.status, m.is_new, m.duplicate_of, m.needs_identity_review, m.identity_note, m.semantic, m.provider, m.model, m.evaluation_version, m.overall_score, m.evaluation_error, m.assigned_recruiter_id, m.reviewed_by, m.reviewed_at, m.shortlisted_at, m.note, m.created_at, m.updated_at,
  p.id AS profile_id, p.source_id, p.external_id, p.candidate_id, p.resume_id, p.profile_url, p.name, p.headline, p.location, p.experience_years, p.skills, p.education, p.certifications, p.professional_summary, p.source_updated_at, p.retrieved_at, p.retention_until, p.usage_restrictions,
  j.title AS job_title, ru.email AS assigned_recruiter_email, rv.email AS reviewed_by_email,
  EXISTS (SELECT 1 FROM applications a WHERE a.candidate_id = p.candidate_id AND a.job_id = m.job_id) AS has_applied`
const matchFrom = `FROM sourcing_matches m JOIN sourced_profiles p ON p.id = m.profile_id JOIN jobs j ON j.id = m.job_id LEFT JOIN admin_users ru ON ru.id = m.assigned_recruiter_id LEFT JOIN admin_users rv ON rv.id = m.reviewed_by`

export async function listMatches(db: Queryable, f: { runId?: string; jobId?: string; status?: string | string[]; source?: string; minScore?: number; q?: string; includeDuplicates?: boolean; limit: number; offset: number }) {
  const params: unknown[] = []
  const where: string[] = []
  if (f.runId) { params.push(f.runId); where.push(`m.run_id = $${params.length}`) }
  if (f.jobId) { params.push(f.jobId); where.push(`m.job_id = $${params.length}`) }
  if (f.status) { params.push(Array.isArray(f.status) ? f.status : [f.status]); where.push(`m.status = ANY($${params.length}::text[])`) }
  if (f.source) { params.push(f.source); where.push(`p.source_id = $${params.length}`) }
  if (f.minScore != null) { params.push(f.minScore); where.push(`m.overall_score >= $${params.length}`) }
  if (f.q) { params.push(`%${f.q.toLowerCase()}%`); where.push(`(lower(p.name) LIKE $${params.length} OR lower(coalesce(p.headline,'')) LIKE $${params.length} OR lower(coalesce(p.location,'')) LIKE $${params.length})`) }
  if (!f.includeDuplicates) where.push('m.duplicate_of IS NULL')
  const w = where.length ? `WHERE ${where.join(' AND ')}` : ''
  const total = await db.query<{ count: string }>(`SELECT count(*) ${matchFrom} ${w}`, params)
  params.push(f.limit, f.offset)
  const rows = await db.query(`SELECT ${matchCols} ${matchFrom} ${w} ORDER BY m.overall_score DESC NULLS LAST, m.created_at LIMIT $${params.length - 1} OFFSET $${params.length}`, params)
  return { items: rows.rows, total: Number(total.rows[0].count) }
}

export async function getMatch(db: Queryable, id: string) {
  const r = await db.query(`SELECT ${matchCols}, m.evaluation ${matchFrom} WHERE m.id = $1`, [id])
  if (!r.rows[0]) throw notFound('Match not found')
  const reviews = await db.query(`SELECT s.id, s.action, s.from_status, s.to_status, s.note, s.created_at, u.email AS reviewer_email FROM sourcing_reviews s LEFT JOIN admin_users u ON u.id = s.reviewer_id WHERE s.match_id = $1 ORDER BY s.created_at DESC`, [id])
  const other = await db.query(`SELECT m.id, m.run_id, m.status, m.overall_score, r.created_at FROM sourcing_matches m JOIN sourcing_runs r ON r.id = m.run_id WHERE m.profile_id = $2 AND m.job_id = (SELECT job_id FROM sourcing_matches WHERE id = $1) AND m.id <> $1 ORDER BY r.created_at DESC LIMIT 10`, [id, r.rows[0].profile_id])
  return { ...r.rows[0], reviews: reviews.rows, previous_matches: other.rows }
}

/** Recruiter actions. Every transition is explicit; APPLIED is never set here — it comes from a real application. */
export type ReviewAction = 'reviewed' | 'shortlisted' | 'contact_approved' | 'contacted' | 'interested' | 'not_interested' | 'archived' | 'note' | 'assign' | 'identity_confirmed'
const transitions: Record<ReviewAction, MatchStatus[]> = {
  reviewed: ['discovered'],
  shortlisted: ['discovered', 'reviewed', 'archived', 'not_interested'],
  contact_approved: ['shortlisted'],
  contacted: ['contact_approved'],
  interested: ['contacted'],
  not_interested: ['shortlisted', 'contact_approved', 'contacted'],
  archived: ['discovered', 'reviewed', 'shortlisted', 'contact_approved', 'contacted', 'interested', 'not_interested'],
  note: [...MATCH_STATUSES],
  assign: [...MATCH_STATUSES],
  identity_confirmed: [...MATCH_STATUSES],
}
const target: Partial<Record<ReviewAction, MatchStatus>> = { reviewed: 'reviewed', shortlisted: 'shortlisted', contact_approved: 'contact_approved', contacted: 'contacted', interested: 'interested', not_interested: 'not_interested', archived: 'archived' }

export async function reviewMatch(pool: Db, id: string, adminId: string, input: { action: ReviewAction; note?: string | null; recruiterId?: string | null }) {
  return withTransaction(pool, async (tx) => {
    const cur = await tx.query<{ status: MatchStatus; needs_identity_review: boolean; duplicate_of: string | null; job_id: string; name: string }>('SELECT m.status, m.needs_identity_review, m.duplicate_of, m.job_id, p.name FROM sourcing_matches m JOIN sourced_profiles p ON p.id = m.profile_id WHERE m.id = $1 FOR UPDATE', [id])
    const m = cur.rows[0]
    if (!m) throw notFound('Match not found')
    if (m.duplicate_of) throw conflict('This result is a duplicate of another profile in the run; review the original instead.')
    if (!transitions[input.action].includes(m.status)) throw conflict(`Cannot ${input.action.replace(/_/g, ' ')} a profile that is ${m.status.replace(/_/g, ' ')}.`)
    if ((input.action === 'contact_approved' || input.action === 'contacted') && m.needs_identity_review) throw conflict('Confirm the identity of this profile first (it shares a name with another result).')
    const to = target[input.action] ?? m.status
    const sets: string[] = ['reviewed_by = $2', 'reviewed_at = now()']
    const params: unknown[] = [id, adminId]
    if (to !== m.status) { params.push(to); sets.push(`status = $${params.length}`) }
    if (input.action === 'shortlisted') sets.push('shortlisted_at = now()')
    if (input.note) { params.push(input.note.slice(0, 2000)); sets.push(`note = $${params.length}`) }
    if (input.action === 'assign') { params.push(input.recruiterId ?? null); sets.push(`assigned_recruiter_id = $${params.length}`) }
    if (input.action === 'identity_confirmed') sets.push('needs_identity_review = false')
    await tx.query(`UPDATE sourcing_matches SET ${sets.join(', ')} WHERE id = $1`, params)
    await tx.query('INSERT INTO sourcing_reviews (match_id, reviewer_id, action, from_status, to_status, note) VALUES ($1,$2,$3,$4,$5,$6)', [id, adminId, input.action, m.status, to, input.note ?? null])
    await logActivity(tx, { actorType: 'admin', actorId: adminId, action: `sourcing.${input.action}`, entityType: 'sourcing_match', entityId: id, details: { jobId: m.job_id, name: m.name, from: m.status, to } })
    return getMatch(tx, id)
  })
}

/** Sourced people who applied through the real application flow are marked APPLIED (the only way to reach that state). */
export async function syncAppliedMatches(db: Queryable) {
  const r = await db.query(`UPDATE sourcing_matches m SET status = 'applied' FROM sourced_profiles p WHERE p.id = m.profile_id AND p.candidate_id IS NOT NULL AND m.status IN ('shortlisted','contact_approved','contacted','interested') AND EXISTS (SELECT 1 FROM applications a WHERE a.candidate_id = p.candidate_id AND a.job_id = m.job_id)`)
  return r.rowCount ?? 0
}

export async function overview(db: Queryable) {
  const r = await db.query<Record<string, string>>(`SELECT
    (SELECT count(*) FROM sourcing_runs) AS runs,
    (SELECT count(*) FROM sourcing_runs WHERE status IN ('queued','searching','normalizing','matching')) AS active,
    (SELECT count(*) FROM sourcing_runs WHERE status = 'failed') AS failed,
    (SELECT count(*) FROM sourcing_runs WHERE status = 'partially_completed') AS partial,
    (SELECT count(*) FROM sourced_profiles) AS profiles,
    (SELECT count(*) FROM sourcing_matches WHERE evaluation IS NOT NULL) AS evaluated,
    (SELECT count(*) FROM sourcing_matches WHERE status IN ('shortlisted','contact_approved','contacted','interested','applied')) AS shortlisted,
    (SELECT count(*) FROM sourcing_matches WHERE is_new AND status = 'discovered' AND duplicate_of IS NULL) AS new_matches,
    (SELECT count(*) FROM sourcing_matches WHERE needs_identity_review) AS identity_review,
    (SELECT max(finished_at) FROM sourcing_runs WHERE status IN ('ready_for_review','completed','partially_completed')) AS last_success_at,
    (SELECT count(*) FROM sourcing_schedules WHERE enabled) AS schedules`)
  const o = r.rows[0]
  return { runs: +o.runs, active: +o.active, failed: +o.failed, partial: +o.partial, profiles: +o.profiles, evaluated: +o.evaluated, shortlisted: +o.shortlisted, newMatches: +o.new_matches, identityReview: +o.identity_review, lastSuccessAt: o.last_success_at ?? null, schedules: +o.schedules }
}

// ---------------------------------------------------------------------------------------------------------------
// Schedules
// ---------------------------------------------------------------------------------------------------------------
export type Frequency = 'manual' | 'daily' | 'weekly' | 'on_new'
const nextRun = (f: Frequency, from = new Date()) => (f === 'manual' ? null : new Date(from.getTime() + (f === 'weekly' ? 7 : 1) * 86_400_000).toISOString())

export async function listSchedules(db: Queryable) {
  const r = await db.query(`SELECT s.*, j.title AS job_title, j.status AS job_status, u.email AS created_by_email, (SELECT count(*) FROM sourcing_runs r WHERE r.schedule_id = s.id)::int AS runs FROM sourcing_schedules s JOIN jobs j ON j.id = s.job_id LEFT JOIN admin_users u ON u.id = s.created_by ORDER BY s.created_at DESC`)
  return r.rows
}
export async function saveSchedule(db: Queryable, input: { id?: string; jobId: string; frequency: Frequency; sources: string[]; criteria: SearchCriteria; maxResults: number; enabled: boolean }, adminId: string) {
  const criteria = criteriaSchema.parse(input.criteria)
  if (input.id) {
    const r = await db.query(`UPDATE sourcing_schedules SET job_id = $2, frequency = $3, sources = $4, criteria = $5, max_results = $6, enabled = $7, next_run_at = CASE WHEN $7 AND next_run_at IS NULL THEN $8::timestamptz ELSE next_run_at END WHERE id = $1 RETURNING *`, [input.id, input.jobId, input.frequency, input.sources, JSON.stringify(criteria), input.maxResults, input.enabled, nextRun(input.frequency)])
    if (!r.rows[0]) throw notFound('Schedule not found')
    await logActivity(db, { actorType: 'admin', actorId: adminId, action: 'sourcing.schedule_updated', entityType: 'sourcing_schedule', entityId: input.id })
    return r.rows[0]
  }
  const r = await db.query(`INSERT INTO sourcing_schedules (job_id, frequency, sources, criteria, max_results, enabled, next_run_at, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`, [input.jobId, input.frequency, input.sources, JSON.stringify(criteria), input.maxResults, input.enabled, input.enabled ? nextRun(input.frequency) : null, adminId])
  await logActivity(db, { actorType: 'admin', actorId: adminId, action: 'sourcing.schedule_created', entityType: 'sourcing_schedule', entityId: r.rows[0].id, details: { jobId: input.jobId, frequency: input.frequency } })
  return r.rows[0]
}
export async function deleteSchedule(db: Queryable, id: string, adminId: string) {
  const r = await db.query('DELETE FROM sourcing_schedules WHERE id = $1', [id])
  if (!r.rowCount) throw notFound('Schedule not found')
  await logActivity(db, { actorType: 'admin', actorId: adminId, action: 'sourcing.schedule_deleted', entityType: 'sourcing_schedule', entityId: id })
}

/** Worker tick: start a run for every due, enabled schedule whose job is still live. Profiles already seen are marked not-new, never duplicated. */
export async function tickSchedules(db: Queryable) {
  const due = await db.query<{ id: string; job_id: string; frequency: Frequency; sources: string[]; criteria: SearchCriteria; max_results: number; created_by: string | null; job_status: string }>(`SELECT s.id, s.job_id, s.frequency, s.sources, s.criteria, s.max_results, s.created_by, j.status AS job_status FROM sourcing_schedules s JOIN jobs j ON j.id = s.job_id WHERE s.enabled AND s.frequency <> 'manual' AND s.next_run_at IS NOT NULL AND s.next_run_at <= now() AND NOT EXISTS (SELECT 1 FROM sourcing_runs r WHERE r.schedule_id = s.id AND r.status IN ('queued','searching','normalizing','matching'))`)
  let started = 0
  for (const s of due.rows) {
    if (s.job_status !== 'published') { await db.query('UPDATE sourcing_schedules SET enabled = false WHERE id = $1', [s.id]); continue }
    await createRun(db, { jobId: s.job_id, sources: s.sources, criteria: s.criteria, maxResults: s.max_results, requestedBy: s.created_by, scheduleId: s.id })
    await db.query('UPDATE sourcing_schedules SET last_run_at = now(), next_run_at = $2 WHERE id = $1', [s.id, nextRun(s.frequency)])
    started++
  }
  const applied = await syncAppliedMatches(db)
  const expired = await db.query(`DELETE FROM sourced_profiles WHERE retention_until IS NOT NULL AND retention_until < now() AND NOT EXISTS (SELECT 1 FROM sourcing_matches m WHERE m.profile_id = sourced_profiles.id AND m.status IN ('shortlisted','contact_approved','contacted','interested','applied'))`)
  return { due: due.rows.length, started, applied, expired: expired.rowCount ?? 0 }
}
