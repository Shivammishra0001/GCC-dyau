import { z } from 'zod'
import type { Queryable } from '../db/pool.js'
import { notFound } from '../lib/errors.js'
import { logActivity } from './activity.js'

export const interviewInput = z.object({
  applicationId: z.string().uuid(),
  scheduledAt: z.string().datetime(),
  durationMin: z.number().int().min(5).max(480).default(45),
  mode: z.enum(['video', 'phone', 'in_person']).default('video'),
  location: z.string().trim().max(200).optional().nullable(),
  interviewer: z.string().trim().max(120).optional().nullable(),
  notes: z.string().max(4000).optional().nullable(),
})
export const interviewStatuses = ['scheduled', 'completed', 'cancelled', 'no_show'] as const

const sel = `i.*, a.candidate_id, c.full_name, c.email, j.title AS job_title, (SELECT name FROM admin_users u WHERE u.id = i.interviewer_id) AS interviewer_display`
const from = `FROM interviews i JOIN applications a ON a.id = i.application_id JOIN candidates c ON c.id = a.candidate_id JOIN jobs j ON j.id = a.job_id`

export async function listInterviews(db: Queryable, f: { from?: string; to?: string; status?: string }) {
  const where: string[] = []
  const params: unknown[] = []
  if (f.from) { params.push(f.from); where.push(`i.scheduled_at >= $${params.length}`) }
  if (f.to) { params.push(f.to); where.push(`i.scheduled_at < $${params.length}`) }
  if (f.status) { params.push(f.status); where.push(`i.status = $${params.length}::interview_status`) }
  const r = await db.query(`SELECT ${sel} ${from} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY i.scheduled_at ASC LIMIT 500`, params)
  return r.rows
}

export async function createInterview(db: Queryable, input: z.infer<typeof interviewInput>, adminId: string) {
  const app = await db.query('SELECT id FROM applications WHERE id = $1', [input.applicationId])
  if (!app.rows[0]) throw notFound('Application not found')
  const r = await db.query(
    `INSERT INTO interviews (application_id, scheduled_at, duration_min, mode, location, interviewer, notes, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
    [input.applicationId, input.scheduledAt, input.durationMin, input.mode, input.location ?? null, input.interviewer ?? null, input.notes ?? null, adminId],
  )
  await db.query(`UPDATE applications SET status = 'interviewing', status_changed_at = now() WHERE id = $1 AND status IN ('shortlisted','on_hold','interviewed')`, [input.applicationId])
  await logActivity(db, { actorType: 'admin', actorId: adminId, action: 'interview.scheduled', entityType: 'interview', entityId: r.rows[0].id, details: { applicationId: input.applicationId, scheduledAt: input.scheduledAt } })
  return r.rows[0]
}

export async function updateInterview(db: Queryable, id: string, patch: { status?: string; scheduledAt?: string; notes?: string | null; interviewer?: string | null; location?: string | null; mode?: string; durationMin?: number }, adminId: string) {
  const r = await db.query(
    `UPDATE interviews SET status = COALESCE($2::interview_status, status), scheduled_at = COALESCE($3, scheduled_at), notes = COALESCE($4, notes), interviewer = COALESCE($5, interviewer), location = COALESCE($6, location), mode = COALESCE($7, mode), duration_min = COALESCE($8, duration_min) WHERE id = $1 RETURNING *`,
    [id, patch.status ?? null, patch.scheduledAt ?? null, patch.notes ?? null, patch.interviewer ?? null, patch.location ?? null, patch.mode ?? null, patch.durationMin ?? null],
  )
  if (!r.rows[0]) throw notFound('Interview not found')
  await logActivity(db, { actorType: 'admin', actorId: adminId, action: 'interview.updated', entityType: 'interview', entityId: id, details: patch })
  return r.rows[0]
}

export async function addFeedback(db: Queryable, interviewId: string, adminId: string, f: { rating?: number | null; recommendation?: string | null; body: string }) {
  const r = await db.query('INSERT INTO interview_feedback (interview_id, author_id, rating, recommendation, body) VALUES ($1,$2,$3,$4,$5) RETURNING *', [interviewId, adminId, f.rating ?? null, f.recommendation ?? null, f.body])
  return r.rows[0]
}

export async function listFeedback(db: Queryable, interviewId: string) {
  const r = await db.query('SELECT f.*, u.email AS author_email FROM interview_feedback f LEFT JOIN admin_users u ON u.id = f.author_id WHERE interview_id = $1 ORDER BY created_at DESC', [interviewId])
  return r.rows
}
