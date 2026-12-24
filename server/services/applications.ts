import { z } from 'zod'
import type { Queryable } from '../db/pool.js'
import { withTransaction, type Db } from '../db/pool.js'
import { conflict, notFound } from '../lib/errors.js'
import type { ResumeStorage } from '../storage/index.js'
import { logActivity } from './activity.js'
import { getPublishedJob } from './jobs.js'
import { notify } from './notifications.js'
import { storeResume } from './resumes.js'
import { recordFirstTouch, type FirstTouch } from './attribution/attribution.js'

export const applicationInput = z.object({
  fullName: z.string().trim().min(2).max(120),
  email: z.string().trim().email().max(200),
  phone: z.string().trim().max(40).optional().or(z.literal('')),
  location: z.string().trim().max(120).optional().or(z.literal('')),
  headline: z.string().trim().max(160).optional().or(z.literal('')),
  linkedin: z.string().trim().max(200).optional().or(z.literal('')),
  coverMessage: z.string().trim().max(4000).optional().or(z.literal('')),
  website: z.string().max(0).optional(), // honeypot: must be empty
})
export type ApplicationInput = z.infer<typeof applicationInput>

export const applicationStatuses = ['new', 'screening', 'reviewing', 'shortlisted', 'interviewing', 'interviewed', 'offered', 'hired', 'rejected', 'withdrawn', 'on_hold'] as const
export type ApplicationStatus = (typeof applicationStatuses)[number]

export async function upsertCandidate(db: Queryable, c: { email: string; fullName: string; phone?: string; location?: string; headline?: string; linkedin?: string; source?: string; attribution?: FirstTouch }) {
  const r = await db.query<{ id: string }>(
    `INSERT INTO candidates (email, full_name, phone, location, headline, linkedin, source)
     VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (email) DO UPDATE SET
       full_name = EXCLUDED.full_name,
       phone = COALESCE(NULLIF(EXCLUDED.phone,''), candidates.phone),
       location = COALESCE(NULLIF(EXCLUDED.location,''), candidates.location),
       headline = COALESCE(NULLIF(EXCLUDED.headline,''), candidates.headline),
       linkedin = COALESCE(NULLIF(EXCLUDED.linkedin,''), candidates.linkedin)
     RETURNING id`,
    [c.email.toLowerCase(), c.fullName, c.phone || null, c.location || null, c.headline || null, c.linkedin || null, c.source ?? null],
  )
  // first touch only: an existing candidate keeps their original channel and sourcing recruiter (BUSINESS_RULES R2.1)
  if (c.attribution) await recordFirstTouch(db, r.rows[0].id, c.attribution)
  return r.rows[0].id
}

/**
 * Public application flow — one transaction: candidate upsert → application insert (unique per job)
 * → resume store + link → status history → activity log → admin notification.
 */
export async function submitApplication(
  pool: Db,
  storage: ResumeStorage,
  input: ApplicationInput & { jobId: string; resume: { buffer: Buffer; originalName: string }; ip: string | null },
) {
  return withTransaction(pool, async (tx) => {
    const job = await getPublishedJob(tx, input.jobId)
    if (!job) throw notFound('This role is no longer accepting applications.')
    const candidateId = await upsertCandidate(tx, { ...input, source: 'website', attribution: { channel: 'job_application' } })
    const dup = await tx.query('SELECT id FROM applications WHERE job_id = $1 AND candidate_id = $2', [job.id, candidateId])
    if (dup.rows[0]) throw conflict('You have already applied for this role. We will be in touch.')
    const app = await tx.query<{ id: string }>(
      `INSERT INTO applications (job_id, candidate_id, cover_message, source) VALUES ($1,$2,$3,'website') RETURNING id`,
      [job.id, candidateId, input.coverMessage || null],
    )
    const applicationId = app.rows[0].id
    const resume = await storeResume(tx, storage, { candidateId, applicationId, buffer: input.resume.buffer, originalName: input.resume.originalName })
    await tx.query('INSERT INTO application_status_history (application_id, to_status) VALUES ($1, $2)', [applicationId, 'new'])
    await logActivity(tx, { actorType: 'candidate', actorId: candidateId, action: 'application.submitted', entityType: 'application', entityId: applicationId, details: { jobId: job.id, jobTitle: job.title, resumeId: resume.id }, ip: input.ip })
    await notify(tx, { type: 'application', title: `New application: ${input.fullName}`, body: `${job.title} — ${job.location}`, link: `/admin/applications/${applicationId}` })
    return { applicationId, candidateId, resumeId: resume.id, jobTitle: job.title as string }
  })
}

const appSelect = `
  a.id, a.status, a.cover_message, a.source, a.submitted_at, a.status_changed_at, a.priority, a.follow_up_at, a.ai_status, a.ai_score, a.ai_evaluation_id, a.assigned_recruiter_id, a.screening_decision, a.screened_at,
  (SELECT name FROM admin_users ru WHERE ru.id = a.assigned_recruiter_id) AS recruiter_name,
  j.id AS job_id, j.title AS job_title, j.location AS job_location, j.slug AS job_slug,
  c.id AS candidate_id, c.full_name, c.email, c.phone, c.location AS candidate_location, c.headline, c.linkedin,
  (SELECT r.id FROM resumes r WHERE r.application_id = a.id ORDER BY r.uploaded_at DESC LIMIT 1) AS resume_id`

export async function listApplications(db: Queryable, f: { status?: string; jobId?: string; q?: string; assignedTo?: string; limit: number; offset: number }) {
  const where: string[] = []
  const params: unknown[] = []
  if (f.assignedTo) { params.push(f.assignedTo); where.push(`a.assigned_recruiter_id = $${params.length}`) }
  if (f.status) { params.push(f.status); where.push(`a.status = $${params.length}::application_status`) }
  if (f.jobId) { params.push(f.jobId); where.push(`a.job_id = $${params.length}`) }
  if (f.q) { params.push(`%${f.q.toLowerCase()}%`); where.push(`(lower(c.full_name) LIKE $${params.length} OR c.email::text LIKE $${params.length})`) }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : ''
  const total = await db.query<{ count: string }>(`SELECT count(*) FROM applications a JOIN candidates c ON c.id = a.candidate_id ${w}`, params)
  params.push(f.limit, f.offset)
  const rows = await db.query(
    `SELECT ${appSelect} FROM applications a JOIN jobs j ON j.id = a.job_id JOIN candidates c ON c.id = a.candidate_id ${w} ORDER BY a.submitted_at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  )
  return { items: rows.rows, total: Number(total.rows[0].count) }
}

export async function getApplication(db: Queryable, id: string) {
  const r = await db.query(`SELECT ${appSelect} FROM applications a JOIN jobs j ON j.id = a.job_id JOIN candidates c ON c.id = a.candidate_id WHERE a.id = $1`, [id])
  const app = r.rows[0]
  if (!app) throw notFound('Application not found')
  const [history, notes, interviews, resumes, decisions] = await Promise.all([
    db.query('SELECT h.*, u.email AS changed_by_email FROM application_status_history h LEFT JOIN admin_users u ON u.id = h.changed_by WHERE application_id = $1 ORDER BY created_at DESC', [id]),
    db.query('SELECT n.*, u.email AS author_email FROM application_notes n LEFT JOIN admin_users u ON u.id = n.author_id WHERE application_id = $1 ORDER BY created_at DESC', [id]),
    db.query('SELECT i.*, u.name AS interviewer_display FROM interviews i LEFT JOIN admin_users u ON u.id = i.interviewer_id WHERE application_id = $1 ORDER BY scheduled_at DESC', [id]),
    db.query('SELECT id, original_filename, mime_type, size_bytes, uploaded_at FROM resumes WHERE application_id = $1 ORDER BY uploaded_at DESC', [id]),
    db.query('SELECT d.*, u.email AS reviewer_email FROM screening_decisions d LEFT JOIN admin_users u ON u.id = d.reviewer_id WHERE application_id = $1 ORDER BY created_at DESC', [id]),
  ])
  return { ...app, history: history.rows, notes: notes.rows, interviews: interviews.rows, resumes: resumes.rows, decisions: decisions.rows }
}

/** Manual status change — validated by the pipeline rules in services/workflow.ts. */
export async function updateApplicationStatus(pool: Db, id: string, status: ApplicationStatus, adminId: string, note?: string) {
  const { moveStage } = await import('./workflow.js')
  return moveStage(pool, id, status, adminId, note)
}

export async function addNote(db: Queryable, id: string, adminId: string, body: string) {
  const exists = await db.query('SELECT 1 FROM applications WHERE id = $1', [id])
  if (!exists.rows.length) throw notFound('Application not found')
  const r = await db.query('INSERT INTO application_notes (application_id, author_id, body) VALUES ($1,$2,$3) RETURNING *', [id, adminId, body])
  await logActivity(db, { actorType: 'admin', actorId: adminId, action: 'application.note_added', entityType: 'application', entityId: id })
  return r.rows[0]
}

export async function listCandidates(db: Queryable, f: { q?: string; jobId?: string; status?: string; limit: number; offset: number }) {
  const where: string[] = []
  const params: unknown[] = []
  if (f.q) { params.push(`%${f.q.toLowerCase()}%`); where.push(`(lower(c.full_name) LIKE $${params.length} OR c.email::text LIKE $${params.length})`) }
  if (f.jobId) { params.push(f.jobId); where.push(`EXISTS (SELECT 1 FROM applications a WHERE a.candidate_id = c.id AND a.job_id = $${params.length})`) }
  if (f.status) { params.push(f.status); where.push(`EXISTS (SELECT 1 FROM applications a WHERE a.candidate_id = c.id AND a.status = $${params.length}::application_status)`) }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : ''
  const total = await db.query<{ count: string }>(`SELECT count(*) FROM candidates c ${w}`, params)
  params.push(f.limit, f.offset)
  const rows = await db.query(
    `SELECT c.*, (SELECT count(*) FROM applications a WHERE a.candidate_id = c.id)::int AS application_count,
            (SELECT max(a.submitted_at) FROM applications a WHERE a.candidate_id = c.id) AS last_applied_at,
            (SELECT r.id FROM resumes r WHERE r.candidate_id = c.id ORDER BY uploaded_at DESC LIMIT 1) AS latest_resume_id
     FROM candidates c ${w} ORDER BY c.updated_at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  )
  return { items: rows.rows, total: Number(total.rows[0].count) }
}

export async function getCandidate(db: Queryable, id: string) {
  const r = await db.query('SELECT * FROM candidates WHERE id = $1', [id])
  if (!r.rows[0]) throw notFound('Candidate not found')
  const apps = await db.query(`SELECT ${appSelect} FROM applications a JOIN jobs j ON j.id = a.job_id JOIN candidates c ON c.id = a.candidate_id WHERE a.candidate_id = $1 ORDER BY a.submitted_at DESC`, [id])
  const resumes = await db.query('SELECT id, original_filename, mime_type, size_bytes, uploaded_at, application_id FROM resumes WHERE candidate_id = $1 ORDER BY uploaded_at DESC', [id])
  return { ...r.rows[0], applications: apps.rows, resumes: resumes.rows }
}

export const candidateUpdate = z.object({
  fullName: z.string().trim().min(2).max(120),
  phone: z.string().trim().max(40).optional().nullable(),
  location: z.string().trim().max(120).optional().nullable(),
  headline: z.string().trim().max(160).optional().nullable(),
  skills: z.array(z.string().trim().max(60)).max(50).default([]),
  experience: z.string().max(8000).optional().nullable(),
  linkedin: z.string().trim().max(200).optional().nullable(),
})

export async function updateCandidate(db: Queryable, id: string, input: z.infer<typeof candidateUpdate>) {
  const r = await db.query(
    'UPDATE candidates SET full_name=$2, phone=$3, location=$4, headline=$5, skills=$6, experience=$7, linkedin=$8 WHERE id = $1 RETURNING *',
    [id, input.fullName, input.phone ?? null, input.location ?? null, input.headline ?? null, input.skills, input.experience ?? null, input.linkedin ?? null],
  )
  if (!r.rows[0]) throw notFound('Candidate not found')
  return r.rows[0]
}
