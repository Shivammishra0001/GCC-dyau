import type { Config } from '../config.js'
import { withTransaction, type Db, type Queryable } from '../db/pool.js'
import { conflict, forbidden, notFound } from '../lib/errors.js'
import type { ResumeStorage } from '../storage/index.js'
import { logActivity } from './activity.js'
import { ensurePlacementForHire } from './attribution/attribution.js'
import type { ApplicationStatus } from './applications.js'
import { queueEmail } from './email.js'
import { extractText, getExtraction, heuristicStructure, saveExtraction, type Structured } from './extraction.js'
import { busyIntervals, deleteEvent, googleConfigured, isFree, suggestSlots, upsertEvent } from './google.js'
import { notify } from './notifications.js'
import { cancelByKeyPrefix, enqueue } from './queue.js'
import { readResume } from './resumes.js'
import { can, type Role } from './rbac.js'
import { computeSemanticSignal, type SemanticSignal } from './semantic.js'
import { ensureSubmissionForApplication } from './talent/submissions.js'
import { aiConfigured, analyseJob, deterministicEvaluation, getJobWeights, llmEvaluation, resolveAiProvider, saveEvaluation } from './screening.js'

/* ------------------------------------------------------------------ */
/* Pipeline stage rules (Kanban columns map 1:1 to application_status) */
/* ------------------------------------------------------------------ */
export const kanbanStages: ApplicationStatus[] = ['new', 'screening', 'reviewing', 'shortlisted', 'interviewing', 'interviewed', 'hired']
export const sideStages: ApplicationStatus[] = ['offered', 'rejected', 'withdrawn', 'on_hold']

/** Allowed manual transitions. 'shortlisted' is only reachable through an approval decision (decide()). */
const manual: Record<ApplicationStatus, ApplicationStatus[]> = {
  new: ['screening', 'reviewing', 'rejected', 'on_hold', 'withdrawn'],
  screening: ['reviewing', 'rejected', 'on_hold', 'withdrawn'],
  reviewing: ['rejected', 'on_hold', 'withdrawn'],
  shortlisted: ['interviewing', 'rejected', 'on_hold', 'withdrawn'],
  interviewing: ['interviewed', 'rejected', 'on_hold', 'withdrawn'],
  interviewed: ['offered', 'hired', 'interviewing', 'rejected', 'on_hold', 'withdrawn'],
  offered: ['hired', 'rejected', 'withdrawn'],
  hired: [],
  rejected: ['reviewing'],
  withdrawn: ['reviewing'],
  on_hold: ['reviewing', 'shortlisted', 'rejected'],
}

export function canTransition(from: ApplicationStatus, to: ApplicationStatus) {
  return manual[from]?.includes(to) ?? false
}

export function explainBlocked(from: ApplicationStatus, to: ApplicationStatus) {
  if (to === 'shortlisted' && from !== 'on_hold') return 'Candidates reach Shortlisted only through an Approve decision on the review panel.'
  if (to === 'interviewing' && from !== 'shortlisted' && from !== 'interviewed') return 'Schedule an interview from a shortlisted application; the stage updates automatically.'
  if (from === 'hired') return 'Hired applications are final.'
  return `Cannot move from ${from.replace('_', ' ')} to ${to.replace('_', ' ')}.`
}

export async function moveStage(pool: Db, id: string, to: ApplicationStatus, adminId: string, note?: string) {
  return withTransaction(pool, async (tx) => {
    const cur = await tx.query<{ status: ApplicationStatus }>('SELECT status FROM applications WHERE id = $1 FOR UPDATE', [id])
    if (!cur.rows[0]) throw notFound('Application not found')
    const from = cur.rows[0].status
    if (from === to) return { status: to }
    if (!canTransition(from, to)) throw conflict(explainBlocked(from, to))
    await tx.query('UPDATE applications SET status = $2::application_status, status_changed_at = now() WHERE id = $1', [id, to])
    await tx.query('INSERT INTO application_status_history (application_id, from_status, to_status, changed_by, note) VALUES ($1,$2::application_status,$3::application_status,$4,$5)', [id, from, to, adminId, note ?? null])
    await logActivity(tx, { actorType: 'admin', actorId: adminId, action: 'application.stage_moved', entityType: 'application', entityId: id, details: { from, to } })
    // a hire creates the placement record that carries sourcing/closing credit (BUSINESS_RULES R2.3); idempotent
    const placementId = to === 'hired' ? await ensurePlacementForHire(tx, id, adminId) : null
    return { status: to, placementId }
  })
}

/* ------------------------------------------------------------------ */
/* Automation settings                                                 */
/* ------------------------------------------------------------------ */
export type AutomationSettings = {
  autoScreening: boolean
  autoMoveToReview: boolean
  notifyRecruiterOnReview: boolean
  emailCandidateOnReceipt: boolean
  emailCandidateOnDecision: boolean
  reminderHours: number[]
  weights: { mandatorySkills: number; experience: number; preferredSkills: number; projects: number; certifications: number }
}
export const defaultAutomation: AutomationSettings = { autoScreening: true, autoMoveToReview: true, notifyRecruiterOnReview: true, emailCandidateOnReceipt: true, emailCandidateOnDecision: true, reminderHours: [24, 1], weights: { mandatorySkills: 0.4, experience: 0.3, preferredSkills: 0.15, projects: 0.1, certifications: 0.05 } }

export async function getAutomation(db: Queryable): Promise<AutomationSettings> {
  const r = await db.query<{ value: Partial<AutomationSettings> }>(`SELECT value FROM website_content WHERE key = 'automation.settings'`)
  return { ...defaultAutomation, ...(r.rows[0]?.value ?? {}), weights: { ...defaultAutomation.weights, ...(r.rows[0]?.value?.weights ?? {}) } }
}
export async function saveAutomation(db: Queryable, s: AutomationSettings, adminId: string) {
  await db.query(`INSERT INTO website_content (key, value, updated_by) VALUES ('automation.settings', $1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`, [JSON.stringify(s), adminId])
  await logActivity(db, { actorType: 'admin', actorId: adminId, action: 'automation.settings_saved', entityType: 'website_content' })
  return s
}

/* ------------------------------------------------------------------ */
/* Intake → processing → evaluation                                    */
/* ------------------------------------------------------------------ */
type AppRow = { id: string; job_id: string; candidate_id: string; status: ApplicationStatus; full_name: string; email: string; job_title: string; job_location: string; assigned_recruiter_id: string | null; job_recruiter_id: string | null; ai_screening_enabled: boolean }

async function loadApp(db: Queryable, id: string): Promise<AppRow> {
  const r = await db.query(`SELECT a.id, a.job_id, a.candidate_id, a.status, a.assigned_recruiter_id, c.full_name, c.email, j.title AS job_title, j.location AS job_location, j.assigned_recruiter_id AS job_recruiter_id, j.ai_screening_enabled
    FROM applications a JOIN candidates c ON c.id = a.candidate_id JOIN jobs j ON j.id = a.job_id WHERE a.id = $1`, [id])
  if (!r.rows[0]) throw notFound('Application not found')
  return r.rows[0]
}

/** Called right after a public submission commits. Queues the receipt email and the processing job. */
export async function onApplicationSubmitted(db: Queryable, config: Config, applicationId: string) {
  const s = await getAutomation(db)
  const app = await loadApp(db, applicationId)
  await db.query('UPDATE applications SET ai_status = $2, assigned_recruiter_id = COALESCE(assigned_recruiter_id, $3) WHERE id = $1', [applicationId, s.autoScreening && app.ai_screening_enabled ? 'queued' : 'skipped', app.job_recruiter_id])
  if (s.emailCandidateOnReceipt) {
    await queueEmail(db, { templateKey: 'application_received', to: app.email, vars: { candidate_name: app.full_name, job_title: app.job_title, job_location: app.job_location, application_id: applicationId, company_name: config.COMPANY_NAME }, relatedType: 'application', relatedId: applicationId, idempotencyKey: `application_received:${applicationId}` })
  }
  await enqueue(db, 'process_application', { applicationId }, { idempotencyKey: `process:${applicationId}` })
  // the CV also enters the Talent Data Bank (own pipeline, own statuses); a failure here must not affect the application
  await ensureSubmissionForApplication(db, config, applicationId).catch((e) => console.error('[talent] could not queue data-bank processing for application', applicationId, (e as Error).message))
}

/** Worker: extract resume text/structure, then evaluate. Idempotent — re-running overwrites the extraction and appends a new evaluation only if none exists for this resume. */
export async function processApplication(pool: Db, config: Config, storage: ResumeStorage, applicationId: string, opts: { force?: boolean; requestedBy?: string | null } = {}) {
  const app = await loadApp(pool, applicationId)
  const s = await getAutomation(pool)
  const resumeRow = await pool.query<{ id: string }>('SELECT id FROM resumes WHERE application_id = $1 ORDER BY uploaded_at DESC LIMIT 1', [applicationId])
  const resumeId = resumeRow.rows[0]?.id ?? null
  await pool.query(`UPDATE applications SET ai_status = 'processing' WHERE id = $1`, [applicationId])
  if (app.status === 'new' && canTransition('new', 'screening')) await systemMove(pool, applicationId, 'new', 'screening')
  try {
    let text = ''
    let structured: Structured | null = null
    if (resumeId) {
      const existing = opts.force ? undefined : await getExtraction(pool, resumeId)
      if (existing?.status === 'completed' && existing.structured) {
        text = existing.raw_text
        structured = existing.structured
      } else {
        const { meta, buffer } = await readResume(pool, storage, resumeId)
        const job = await pool.query('SELECT required_skills, preferred_skills FROM jobs WHERE id = $1', [app.job_id])
        const ex = await extractText(buffer, meta.mime_type)
        text = ex.text
        structured = heuristicStructure(text, [...job.rows[0].required_skills, ...job.rows[0].preferred_skills])
        await saveExtraction(pool, resumeId, { extractor: ex.extractor, rawText: text, structured, structuredBy: 'heuristic', status: 'completed' })
      }
    }
    if (!s.autoScreening && !opts.force) {
      await pool.query(`UPDATE applications SET ai_status = 'skipped' WHERE id = $1`, [applicationId])
      return { skipped: 'auto screening disabled' }
    }
    const evalId = await evaluateApplication(pool, config, applicationId, { text, structured: structured ?? heuristicStructure(''), resumeId, requestedBy: opts.requestedBy ?? null })
    // move to review + notify
    const fresh = await loadApp(pool, applicationId)
    if (s.autoMoveToReview && fresh.status === 'screening') await systemMove(pool, applicationId, 'screening', 'reviewing')
    if (s.notifyRecruiterOnReview) {
      const recruiter = fresh.assigned_recruiter_id ? await pool.query<{ email: string; name: string }>('SELECT email, name FROM admin_users WHERE id = $1 AND is_active', [fresh.assigned_recruiter_id]) : null
      const score = await pool.query<{ ai_score: string }>('SELECT ai_score FROM applications WHERE id = $1', [applicationId])
      await notify(pool, { type: 'review', title: `Ready for review: ${fresh.full_name}`, body: `${fresh.job_title} · match ${score.rows[0].ai_score ?? '—'}`, link: `/admin/applications/${applicationId}` })
      if (recruiter?.rows[0]) {
        await queueEmail(pool, { templateKey: 'team_review_requested', to: recruiter.rows[0].email, vars: { recipient_name: recruiter.rows[0].name, candidate_name: fresh.full_name, job_title: fresh.job_title, ai_score: score.rows[0].ai_score ?? 'n/a', admin_link: `${config.PUBLIC_ORIGIN ?? ''}/admin/applications/${applicationId}` }, relatedType: 'application', relatedId: applicationId, idempotencyKey: `team_review:${applicationId}:${evalId}` })
      }
    }
    return { evaluationId: evalId }
  } catch (e) {
    await pool.query(`UPDATE applications SET ai_status = 'failed' WHERE id = $1`, [applicationId])
    throw e
  }
}

async function systemMove(db: Queryable, id: string, from: ApplicationStatus, to: ApplicationStatus) {
  await db.query('UPDATE applications SET status = $2::application_status, status_changed_at = now() WHERE id = $1 AND status = $3::application_status', [id, to, from])
  await db.query('INSERT INTO application_status_history (application_id, from_status, to_status, note) VALUES ($1,$2::application_status,$3::application_status,$4)', [id, from, to, 'automated'])
  await logActivity(db, { actorType: 'system', action: 'application.stage_moved', entityType: 'application', entityId: id, details: { from, to, automated: true } })
}

export async function evaluateApplication(pool: Db, config: Config, applicationId: string, input: { text: string; structured: Structured; resumeId: string | null; requestedBy: string | null }) {
  // separate semantic signal (bge-m3), computed first so the stored evaluation is complete when it appears; never changes the score, never decides; failures are logged, not fatal
  const semantic = await computeSemanticSignal(pool, config, applicationId, input).catch((e) => { console.error('[semantic]', (e as Error).message); return null })
  return evaluateCore(pool, config, applicationId, input, semantic)
}
async function evaluateCore(pool: Db, config: Config, applicationId: string, input: { text: string; structured: Structured; resumeId: string | null; requestedBy: string | null }, semantic: SemanticSignal | null) {
  const withSemantic = <T extends object>(r: T) => (semantic ? Object.assign(r, { semantic }) : r)
  const jobRow = await pool.query(`SELECT j.* FROM jobs j JOIN applications a ON a.job_id = j.id WHERE a.id = $1`, [applicationId])
  const job = jobRow.rows[0]
  const req = analyseJob(job)
  await pool.query('UPDATE jobs SET requirements_json = $2 WHERE id = $1 AND requirements_json IS DISTINCT FROM $2', [job.id, JSON.stringify(req)])
  const weights = await getJobWeights(pool, job)
  const base = deterministicEvaluation(input.text, input.structured, req, weights)
  if (aiConfigured(config) && input.text) {
    const provider = resolveAiProvider(config)
    try {
      const llm = await llmEvaluation(config, input.text, input.structured, req, job, weights)
      return saveEvaluation(pool, { applicationId, resumeId: input.resumeId, jobId: job.id, provider: provider.kind as 'anthropic' | 'ollama' | 'openai_compatible', model: llm.model, weights, result: withSemantic(llm.parsed), inputTokens: llm.usage.input_tokens, outputTokens: llm.usage.output_tokens, requestedBy: input.requestedBy })
    } catch (e) {
      console.error(`[screening] ${provider.label} evaluation failed, storing deterministic result:`, (e as Error).message)
      base.humanVerification.unshift(`AI evaluation (${provider.label}) failed: ${(e as Error).message.slice(0, 140)}. Rule-based result shown instead — fix the model configuration and re-screen.`)
    }
  }
  return saveEvaluation(pool, { applicationId, resumeId: input.resumeId, jobId: job.id, provider: 'deterministic', model: null, weights, result: withSemantic(base), requestedBy: input.requestedBy })
}

export async function requestRescreen(db: Queryable, applicationId: string, adminId: string) {
  await db.query(`UPDATE applications SET ai_status = 'queued' WHERE id = $1`, [applicationId])
  await logActivity(db, { actorType: 'admin', actorId: adminId, action: 'screening.rerun_requested', entityType: 'application', entityId: applicationId })
  return enqueue(db, 'evaluate_application', { applicationId, requestedBy: adminId }, { idempotencyKey: `rescreen:${applicationId}:${Date.now()}` })
}

/* ------------------------------------------------------------------ */
/* Human decision (approve / hold / reject)                            */
/* ------------------------------------------------------------------ */
export async function decide(pool: Db, config: Config, applicationId: string, decision: 'approved' | 'hold' | 'rejected', reviewerId: string, role: Role | readonly Role[] | undefined, reason?: string) {
  if (!can(role, 'applications.decide')) throw forbidden('Only administrators, HR managers and recruiters can record screening decisions.')
  const s = await getAutomation(pool)
  return withTransaction(pool, async (tx) => {
    const cur = await tx.query<{ status: ApplicationStatus }>('SELECT status FROM applications WHERE id = $1 FOR UPDATE', [applicationId])
    if (!cur.rows[0]) throw notFound('Application not found')
    const from = cur.rows[0].status
    if (['hired', 'withdrawn'].includes(from)) throw conflict(`Cannot decide on a ${from} application.`)
    const to: ApplicationStatus = decision === 'approved' ? 'shortlisted' : decision === 'hold' ? 'on_hold' : 'rejected'
    await tx.query('UPDATE applications SET status = $2::application_status, status_changed_at = now(), screening_decision = $3, screened_by = $4, screened_at = now() WHERE id = $1', [applicationId, to, decision, reviewerId])
    await tx.query('INSERT INTO screening_decisions (application_id, decision, reviewer_id, reason, previous_status, new_status) VALUES ($1,$2,$3,$4,$5::application_status,$6::application_status)', [applicationId, decision, reviewerId, reason ?? null, from, to])
    await tx.query('INSERT INTO application_status_history (application_id, from_status, to_status, changed_by, note) VALUES ($1,$2::application_status,$3::application_status,$4,$5)', [applicationId, from, to, reviewerId, reason ?? `decision: ${decision}`])
    await logActivity(tx, { actorType: 'admin', actorId: reviewerId, action: `screening.${decision}`, entityType: 'application', entityId: applicationId, details: { from, to, reason } })
    if (s.emailCandidateOnDecision) {
      const app = await loadApp(tx, applicationId)
      const key = decision === 'approved' ? 'candidate_shortlisted' : decision === 'hold' ? 'candidate_on_hold' : 'candidate_rejected'
      await queueEmail(tx, { templateKey: key, to: app.email, vars: { candidate_name: app.full_name, job_title: app.job_title, company_name: config.COMPANY_NAME }, relatedType: 'application', relatedId: applicationId, idempotencyKey: `${key}:${applicationId}:${Date.now()}` })
    }
    return { status: to, decision }
  })
}

/* ------------------------------------------------------------------ */
/* Interviews: availability, scheduling, calendar sync, reminders      */
/* ------------------------------------------------------------------ */
export async function availability(db: Queryable, config: Config, interviewerId: string, from: Date, days: number, durationMin: number) {
  if (!googleConfigured(config)) return { configured: false as const, slots: [], busy: [] }
  const to = new Date(from.getTime() + days * 86_400_000)
  const { busy, timezone, workingHours } = await busyIntervals(db, config, interviewerId, from, to)
  // also block slots already taken by interviews in our own database
  const local = await db.query<{ scheduled_at: string; duration_min: number }>(`SELECT scheduled_at, duration_min FROM interviews WHERE interviewer_id = $1 AND status = 'scheduled' AND scheduled_at BETWEEN $2 AND $3`, [interviewerId, from, to])
  const allBusy = [...busy, ...local.rows.map((i) => ({ start: new Date(i.scheduled_at).toISOString(), end: new Date(new Date(i.scheduled_at).getTime() + i.duration_min * 60_000).toISOString() }))]
  return { configured: true as const, timezone, workingHours, busy: allBusy, slots: suggestSlots({ from, days, durationMin, busy: allBusy, workingHours, timezone }) }
}

export type ScheduleInput = { applicationId: string; interviewerId: string | null; scheduledAt: Date; durationMin: number; mode: 'video' | 'phone' | 'in_person'; round: string; location?: string | null; notes?: string | null; timezone?: string }

export async function scheduleInterview(pool: Db, config: Config, input: ScheduleInput, adminId: string, role: Role | readonly Role[] | undefined) {
  if (!can(role, 'interviews.schedule')) throw forbidden('Only administrators, HR managers and recruiters can schedule interviews.')
  const app = await loadApp(pool, input.applicationId)
  if (!['shortlisted', 'interviewing', 'interviewed', 'on_hold'].includes(app.status)) throw conflict('Interviews can only be scheduled for shortlisted candidates. Record an Approve decision first.')
  const end = new Date(input.scheduledAt.getTime() + input.durationMin * 60_000)
  if (input.interviewerId && googleConfigured(config)) {
    const conn = await pool.query('SELECT 1 FROM calendar_connections WHERE admin_user_id = $1', [input.interviewerId])
    if (conn.rows.length && !(await isFree(pool, config, input.interviewerId, input.scheduledAt, end))) throw conflict('The interviewer is busy at that time. Pick another slot.')
  }
  const clash = await pool.query(`SELECT 1 FROM interviews WHERE interviewer_id = $1 AND status = 'scheduled' AND tstzrange(scheduled_at, scheduled_at + (duration_min || ' minutes')::interval) && tstzrange($2, $3)`, [input.interviewerId, input.scheduledAt, end])
  if (input.interviewerId && clash.rows.length) throw conflict('The interviewer already has an interview in that slot.')
  const tz = input.timezone ?? (input.interviewerId ? (await pool.query<{ timezone: string }>('SELECT timezone FROM admin_users WHERE id = $1', [input.interviewerId])).rows[0]?.timezone : null) ?? 'Asia/Kolkata'
  const roundNo = await pool.query<{ n: string }>('SELECT count(*) + 1 AS n FROM interviews WHERE application_id = $1', [input.applicationId])
  const r = await pool.query<{ id: string }>(
    `INSERT INTO interviews (application_id, scheduled_at, duration_min, mode, location, interviewer, interviewer_id, notes, created_by, round, round_number, timezone, calendar_status)
     VALUES ($1,$2,$3,$4,$5,(SELECT name FROM admin_users WHERE id = $6),$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
    [input.applicationId, input.scheduledAt, input.durationMin, input.mode, input.location ?? null, input.interviewerId, input.notes ?? null, adminId, input.round, Number(roundNo.rows[0].n), tz, input.interviewerId && googleConfigured(config) ? 'pending' : 'none'],
  )
  const id = r.rows[0].id
  if (app.status === 'shortlisted' || app.status === 'on_hold' || app.status === 'interviewed') await systemMove(pool, input.applicationId, app.status, 'interviewing')
  await logActivity(pool, { actorType: 'admin', actorId: adminId, action: 'interview.scheduled', entityType: 'interview', entityId: id, details: { applicationId: input.applicationId, scheduledAt: input.scheduledAt.toISOString(), round: input.round } })
  await afterInterviewChange(pool, config, id, 'scheduled')
  return id
}

export async function rescheduleInterview(pool: Db, config: Config, id: string, scheduledAt: Date, adminId: string) {
  const i = await pool.query<{ application_id: string; duration_min: number; interviewer_id: string | null; google_event_id: string | null }>('SELECT application_id, duration_min, interviewer_id, google_event_id FROM interviews WHERE id = $1', [id])
  if (!i.rows[0]) throw notFound('Interview not found')
  const end = new Date(scheduledAt.getTime() + i.rows[0].duration_min * 60_000)
  if (i.rows[0].interviewer_id && googleConfigured(config)) {
    const conn = await pool.query('SELECT 1 FROM calendar_connections WHERE admin_user_id = $1', [i.rows[0].interviewer_id])
    if (conn.rows.length && !(await isFree(pool, config, i.rows[0].interviewer_id, scheduledAt, end, i.rows[0].google_event_id))) throw conflict('The interviewer is busy at that time.')
  }
  await pool.query(`UPDATE interviews SET scheduled_at = $2, status = 'scheduled', sync_version = sync_version + 1, calendar_status = CASE WHEN calendar_status = 'none' THEN 'none' ELSE 'pending' END WHERE id = $1`, [id, scheduledAt])
  await logActivity(pool, { actorType: 'admin', actorId: adminId, action: 'interview.rescheduled', entityType: 'interview', entityId: id, details: { scheduledAt: scheduledAt.toISOString() } })
  await afterInterviewChange(pool, config, id, 'rescheduled')
}

export async function cancelInterview(pool: Db, config: Config, id: string, adminId: string, status: 'cancelled' | 'no_show' | 'completed') {
  await pool.query(`UPDATE interviews SET status = $2::interview_status, sync_version = sync_version + 1 WHERE id = $1`, [id, status])
  const i = await pool.query<{ application_id: string }>('SELECT application_id FROM interviews WHERE id = $1', [id])
  await logActivity(pool, { actorType: 'admin', actorId: adminId, action: `interview.${status}`, entityType: 'interview', entityId: id })
  if (status === 'cancelled') await afterInterviewChange(pool, config, id, 'cancelled')
  if (status === 'completed' && i.rows[0]) {
    const app = await loadApp(pool, i.rows[0].application_id)
    if (app.status === 'interviewing') await systemMove(pool, app.id, 'interviewing', 'interviewed')
  }
  await cancelByKeyPrefix(pool, `reminder:${id}:`)
}

/** Shared post-change hook: queue calendar sync (or emails directly when no calendar), schedule reminders. */
async function afterInterviewChange(db: Queryable, config: Config, interviewId: string, kind: 'scheduled' | 'rescheduled' | 'cancelled') {
  const i = await pool_interview(db, interviewId)
  const hasCalendar = i.interviewer_id && googleConfigured(config) && (await db.query('SELECT 1 FROM calendar_connections WHERE admin_user_id = $1', [i.interviewer_id])).rows.length > 0
  if (hasCalendar) {
    await enqueue(db, 'calendar_sync', { interviewId, kind }, { idempotencyKey: `calendar:${interviewId}:${i.sync_version}:${kind}` })
  } else {
    await sendInterviewEmails(db, config, interviewId, kind)
  }
  await cancelByKeyPrefix(db, `reminder:${interviewId}:`)
  if (kind !== 'cancelled') {
    const s = await getAutomation(db)
    for (const h of s.reminderHours) {
      const runAt = new Date(new Date(i.scheduled_at).getTime() - h * 3_600_000)
      if (runAt > new Date()) await enqueue(db, 'interview_reminder', { interviewId, hours: h }, { idempotencyKey: `reminder:${interviewId}:${i.sync_version}:${h}`, runAt })
    }
  }
}

async function pool_interview(db: Queryable, id: string) {
  const r = await db.query(`SELECT i.*, a.candidate_id, c.full_name, c.email, j.title AS job_title, j.location AS job_location, u.email AS interviewer_email, u.name AS interviewer_name, a.ai_evaluation_id
    FROM interviews i JOIN applications a ON a.id = i.application_id JOIN candidates c ON c.id = a.candidate_id JOIN jobs j ON j.id = a.job_id LEFT JOIN admin_users u ON u.id = i.interviewer_id WHERE i.id = $1`, [id])
  if (!r.rows[0]) throw notFound('Interview not found')
  return r.rows[0] as { id: string; application_id: string; scheduled_at: string; duration_min: number; mode: string; location: string | null; notes: string | null; timezone: string; interviewer_id: string | null; interviewer_email: string | null; interviewer_name: string | null; google_event_id: string | null; meet_url: string | null; sync_version: number; status: string; full_name: string; email: string; job_title: string; job_location: string; ai_evaluation_id: string | null }
}

const fmtWhen = (iso: string, tz: string) => new Date(iso).toLocaleString('en-GB', { timeZone: tz, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' })

async function sendInterviewEmails(db: Queryable, config: Config, interviewId: string, kind: 'scheduled' | 'rescheduled' | 'cancelled') {
  const i = await pool_interview(db, interviewId)
  const meetLine = i.meet_url ? `Google Meet: ${i.meet_url}` : i.mode === 'in_person' ? `Location: ${i.location ?? 'to be confirmed'}` : i.location ? `Link / details: ${i.location}` : ''
  const vars = { candidate_name: i.full_name, job_title: i.job_title, interview_datetime: fmtWhen(i.scheduled_at, i.timezone), timezone: i.timezone, interview_mode: i.mode.replace('_', ' '), meet_line: meetLine, interviewer_name: i.interviewer_name ?? 'Dyau consultant', instructions: i.notes ?? 'Please join a few minutes early and have a copy of your CV to hand.', company_name: config.COMPANY_NAME }
  const key = kind === 'scheduled' ? 'interview_invitation' : kind === 'rescheduled' ? 'interview_rescheduled' : 'interview_cancelled'
  await queueEmail(db, { templateKey: key, to: i.email, vars, relatedType: 'interview', relatedId: interviewId, idempotencyKey: `${key}:${interviewId}:${i.sync_version}` })
  if (kind === 'scheduled' && i.interviewer_email) {
    const summary = i.ai_evaluation_id ? (await db.query<{ result: { summary: string } }>('SELECT result FROM ai_evaluations WHERE id = $1', [i.ai_evaluation_id])).rows[0]?.result?.summary : null
    await queueEmail(db, { templateKey: 'team_interview_scheduled', to: i.interviewer_email, vars: { ...vars, recipient_name: i.interviewer_name ?? '', screening_summary: summary ?? 'not available', admin_link: `${config.PUBLIC_ORIGIN ?? ''}/admin/applications/${i.application_id}` }, relatedType: 'interview', relatedId: interviewId, idempotencyKey: `team_interview:${interviewId}:${i.sync_version}` })
  }
}

/** Worker: create/update/delete the Google event, store ids, then send the candidate/team emails with the Meet link. */
export async function syncCalendar(pool: Db, config: Config, interviewId: string, kind: 'scheduled' | 'rescheduled' | 'cancelled') {
  const i = await pool_interview(pool, interviewId)
  if (!i.interviewer_id) return { skipped: 'no interviewer' }
  try {
    if (kind === 'cancelled') {
      if (i.google_event_id) await deleteEvent(pool, config, i.interviewer_id, i.google_event_id)
      await pool.query(`UPDATE interviews SET calendar_status = 'cancelled' WHERE id = $1`, [interviewId])
    } else {
      const ev = await upsertEvent(pool, config, i.interviewer_id, {
        interviewId,
        summary: `Interview: ${i.full_name} — ${i.job_title}`,
        description: `Candidate: ${i.full_name}\nRole: ${i.job_title} (${i.job_location})\nMode: ${i.mode}\n${i.notes ?? ''}\n\nManaged by Dyau admin: ${config.PUBLIC_ORIGIN ?? ''}/admin/applications/${i.application_id}`,
        start: new Date(i.scheduled_at),
        end: new Date(new Date(i.scheduled_at).getTime() + i.duration_min * 60_000),
        timezone: i.timezone,
        attendees: [i.email, ...(i.interviewer_email ? [i.interviewer_email] : [])],
        location: i.location,
      }, i.google_event_id, i.sync_version)
      await pool.query(`UPDATE interviews SET google_event_id = $2, meet_url = COALESCE($3, meet_url), calendar_status = 'synced', calendar_error = NULL WHERE id = $1`, [interviewId, ev.eventId, ev.meetUrl])
    }
    await logActivity(pool, { actorType: 'system', action: `calendar.${kind}`, entityType: 'interview', entityId: interviewId })
    await sendInterviewEmails(pool, config, interviewId, kind)
    return { synced: true }
  } catch (e) {
    await pool.query(`UPDATE interviews SET calendar_status = 'failed', calendar_error = $2 WHERE id = $1`, [interviewId, (e as Error).message.slice(0, 500)])
    throw e
  }
}

export async function sendReminder(db: Queryable, config: Config, interviewId: string, hours: number) {
  const i = await pool_interview(db, interviewId)
  if (i.status !== 'scheduled') return { skipped: i.status }
  const meetLine = i.meet_url ? `Google Meet: ${i.meet_url}` : i.location ? `Details: ${i.location}` : ''
  await queueEmail(db, { templateKey: 'interview_reminder', to: i.email, vars: { candidate_name: i.full_name, job_title: i.job_title, when_relative: hours >= 24 ? 'tomorrow' : `in ${hours} hour${hours === 1 ? '' : 's'}`, interview_datetime: fmtWhen(i.scheduled_at, i.timezone), timezone: i.timezone, meet_line: meetLine, company_name: config.COMPANY_NAME }, relatedType: 'interview', relatedId: interviewId, idempotencyKey: `reminder_email:${interviewId}:${i.sync_version}:${hours}` })
  return { queued: true }
}
