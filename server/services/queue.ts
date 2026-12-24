import { hostname } from 'node:os'
import type { Db, Queryable } from '../db/pool.js'

/**
 * PostgreSQL-backed background queue (no extra infrastructure).
 *  - enqueue() is idempotent on `idempotencyKey` (duplicate keys are ignored and return the existing id)
 *  - the worker claims one job at a time with FOR UPDATE SKIP LOCKED, so several API instances can run workers safely
 *  - failures retry with exponential backoff up to max_attempts, then become `dead` and visible in the admin
 *  - handlers must be idempotent: a job can run twice if a worker dies mid-run (lock expires after LOCK_TTL)
 */
export type JobType = 'process_application' | 'evaluate_application' | 'send_email' | 'calendar_sync' | 'interview_reminder' | 'extract_job_description' | 'embed_resumes' | 'sourcing_run' | 'sourcing_scheduler' | 'process_submission' | 'upload_resume' | 'import_batch' | 'import_resume' | 'storage_reconcile' | 'delete_candidate' | 'talent_maintenance' | 'commercial_reminders'
export type JobHandler = (payload: Record<string, unknown>, ctx: { jobId: number; attempt: number }) => Promise<unknown>

/** A job still 'running' after this long is treated as abandoned (worker crashed) and claimed again. Must exceed the longest handler (AI_TIMEOUT_MS). */
const LOCK_TTL_MIN = 10
const backoffSeconds = (attempt: number) => Math.min(3600, 30 * 2 ** (attempt - 1))

export async function enqueue(db: Queryable, type: JobType, payload: Record<string, unknown>, opts: { idempotencyKey?: string; runAt?: Date; maxAttempts?: number } = {}) {
  const r = await db.query<{ id: number }>(
    `INSERT INTO background_jobs (type, payload, idempotency_key, run_at, max_attempts)
     VALUES ($1, $2, $3, COALESCE($4, now()), COALESCE($5, 5))
     ON CONFLICT (idempotency_key) DO UPDATE SET idempotency_key = EXCLUDED.idempotency_key
     RETURNING id`,
    [type, JSON.stringify(payload), opts.idempotencyKey ?? null, opts.runAt ?? null, opts.maxAttempts ?? null],
  )
  return r.rows[0].id
}

export async function cancelByKeyPrefix(db: Queryable, prefix: string) {
  await db.query(`UPDATE background_jobs SET status = 'cancelled' WHERE idempotency_key LIKE $1 AND status IN ('queued','failed')`, [`${prefix}%`])
}

export async function retryJob(db: Queryable, id: number) {
  await db.query(`UPDATE background_jobs SET status = 'queued', run_at = now(), attempts = 0, last_error = NULL WHERE id = $1 AND status IN ('failed','dead','cancelled')`, [id])
}

export async function listJobs(db: Queryable, f: { status?: string; type?: string; limit: number; offset: number }) {
  const where: string[] = []
  const params: unknown[] = []
  if (f.status) { params.push(f.status); where.push(`status = $${params.length}`) }
  if (f.type) { params.push(f.type); where.push(`type = $${params.length}`) }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : ''
  const total = await db.query<{ count: string }>(`SELECT count(*) FROM background_jobs ${w}`, params)
  params.push(f.limit, f.offset)
  const rows = await db.query(`SELECT id, type, status, attempts, max_attempts, run_at, locked_at, last_error, idempotency_key, payload, result, created_at, updated_at FROM background_jobs ${w} ORDER BY created_at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`, params)
  return { items: rows.rows, total: Number(total.rows[0].count) }
}

export async function queueStats(db: Queryable) {
  const r = await db.query(`SELECT status, count(*)::int AS count FROM background_jobs GROUP BY status`)
  return Object.fromEntries(r.rows.map((x: { status: string; count: number }) => [x.status, x.count])) as Record<string, number>
}

export class Worker {
  private timer: NodeJS.Timeout | null = null
  private running = false
  private readonly id = `${hostname()}:${process.pid}`
  private readonly db: Db
  private readonly handlers: Partial<Record<JobType, JobHandler>>
  private readonly pollMs: number
  private readonly log: (m: string) => void
  private readonly lockTtlMin: number
  constructor(db: Db, handlers: Partial<Record<JobType, JobHandler>>, pollMs = 2000, log: (m: string) => void = () => {}, lockTtlMin = LOCK_TTL_MIN) {
    this.db = db
    this.handlers = handlers
    this.pollMs = pollMs
    this.log = log
    this.lockTtlMin = Math.max(LOCK_TTL_MIN, lockTtlMin)
  }

  start() {
    if (this.timer) return
    this.log(`worker ${this.id} started`)
    const tick = async () => {
      if (this.running) return
      this.running = true
      try {
        let n = 0
        while (n < 5 && (await this.runOne())) n++
      } catch (e) {
        this.log(`worker tick error: ${(e as Error).message}`)
      } finally {
        this.running = false
      }
    }
    this.timer = setInterval(tick, this.pollMs)
    void tick()
  }

  stop() {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  /** Claims and runs a single ready job. Returns false when the queue is empty. */
  async runOne(): Promise<boolean> {
    const claimed = await this.db.query<{ id: number; type: JobType; payload: Record<string, unknown>; attempts: number; max_attempts: number }>(
      `UPDATE background_jobs SET status = 'running', locked_at = now(), locked_by = $1, attempts = attempts + 1
       WHERE id = (
         SELECT id FROM background_jobs
         WHERE (status IN ('queued','failed') AND run_at <= now())
            OR (status = 'running' AND locked_at < now() - ($2 || ' minutes')::interval)
         ORDER BY run_at ASC LIMIT 1 FOR UPDATE SKIP LOCKED
       ) RETURNING id, type, payload, attempts, max_attempts`,
      [this.id, String(this.lockTtlMin)],
    )
    const job = claimed.rows[0]
    if (!job) return false
    const handler = this.handlers[job.type]
    try {
      if (!handler) throw new Error(`no handler registered for ${job.type}`)
      const result = await handler(job.payload, { jobId: job.id, attempt: job.attempts })
      await this.db.query(`UPDATE background_jobs SET status = 'succeeded', result = $2, locked_at = NULL, locked_by = NULL, last_error = NULL WHERE id = $1`, [job.id, result === undefined ? null : JSON.stringify(result)])
    } catch (e) {
      const msg = (e as Error).message?.slice(0, 2000) ?? String(e)
      const dead = job.attempts >= job.max_attempts
      await this.db.query(
        `UPDATE background_jobs SET status = $2, last_error = $3, locked_at = NULL, locked_by = NULL, run_at = now() + ($4 || ' seconds')::interval WHERE id = $1`,
        [job.id, dead ? 'dead' : 'failed', msg, String(dead ? 0 : backoffSeconds(job.attempts))],
      )
      this.log(`job ${job.id} (${job.type}) ${dead ? 'DEAD' : 'failed'} attempt ${job.attempts}: ${msg}`)
    }
    return true
  }
}
