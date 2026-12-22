import type { Queryable } from '../db/pool.js'

/** Recruitment metrics straight from the database — no estimates. */
export async function recruitmentReport(db: Queryable, days: number) {
  const p = [String(days)]
  const [perJob, timeToReview, conversion, timeToHire, pipeline, workload, interviews, aiStatus] = await Promise.all([
    db.query(`SELECT j.id, j.title, j.status, count(a.id)::int AS applications, count(a.id) FILTER (WHERE a.status IN ('shortlisted','interviewing','interviewed','offered','hired'))::int AS shortlisted, count(a.id) FILTER (WHERE a.status = 'hired')::int AS hired, round(avg(a.ai_score),1) AS avg_score
      FROM jobs j LEFT JOIN applications a ON a.job_id = j.id AND a.submitted_at > now() - ($1 || ' days')::interval GROUP BY j.id ORDER BY applications DESC, j.title LIMIT 25`, p),
    db.query(`SELECT round(avg(extract(epoch FROM (d.created_at - a.submitted_at)) / 3600)::numeric, 1) AS avg_hours, percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM (d.created_at - a.submitted_at)) / 3600) AS median_hours, count(*)::int AS decided
      FROM screening_decisions d JOIN applications a ON a.id = d.application_id WHERE d.created_at > now() - ($1 || ' days')::interval`, p),
    db.query(`SELECT count(*)::int AS applications, count(*) FILTER (WHERE status IN ('shortlisted','interviewing','interviewed','offered','hired'))::int AS shortlisted, count(*) FILTER (WHERE status IN ('interviewing','interviewed','offered','hired'))::int AS interviewed, count(*) FILTER (WHERE status = 'hired')::int AS hired FROM applications WHERE submitted_at > now() - ($1 || ' days')::interval`, p),
    db.query(`SELECT round(avg(extract(epoch FROM (h.created_at - a.submitted_at)) / 86400)::numeric, 1) AS avg_days, count(*)::int AS hires FROM application_status_history h JOIN applications a ON a.id = h.application_id WHERE h.to_status = 'hired' AND h.created_at > now() - ($1 || ' days')::interval`, p),
    db.query(`SELECT status, count(*)::int AS count FROM applications GROUP BY status`),
    db.query(`SELECT u.id, u.name, u.role, count(a.id) FILTER (WHERE a.status NOT IN ('hired','rejected','withdrawn'))::int AS open_applications, count(a.id) FILTER (WHERE a.status = 'reviewing')::int AS awaiting_review, (SELECT count(*) FROM interviews i WHERE i.interviewer_id = u.id AND i.status = 'scheduled' AND i.scheduled_at > now())::int AS upcoming_interviews
      FROM admin_users u LEFT JOIN applications a ON a.assigned_recruiter_id = u.id WHERE u.is_active GROUP BY u.id ORDER BY open_applications DESC`),
    db.query(`SELECT count(*)::int AS scheduled, count(*) FILTER (WHERE status = 'completed')::int AS completed, count(*) FILTER (WHERE status = 'cancelled')::int AS cancelled, count(*) FILTER (WHERE status = 'no_show')::int AS no_show FROM interviews WHERE created_at > now() - ($1 || ' days')::interval`, p),
    db.query(`SELECT ai_status, count(*)::int AS count FROM applications GROUP BY ai_status`),
  ])
  return { days, perJob: perJob.rows, timeToReview: timeToReview.rows[0], conversion: conversion.rows[0], timeToHire: timeToHire.rows[0], pipeline: pipeline.rows, workload: workload.rows, interviews: interviews.rows[0], aiStatus: aiStatus.rows }
}

export async function recruitmentStats(db: Queryable) {
  const r = await db.query(`SELECT
    (SELECT count(*) FROM applications)::int AS total_applications,
    (SELECT count(*) FROM applications WHERE submitted_at::date = current_date)::int AS new_today,
    (SELECT count(*) FROM applications WHERE ai_status IN ('queued','processing','pending'))::int AS pending_screening,
    (SELECT count(*) FROM applications WHERE status = 'reviewing')::int AS pending_approval,
    (SELECT count(*) FROM applications WHERE status = 'shortlisted')::int AS shortlisted,
    (SELECT count(*) FROM interviews WHERE status = 'scheduled' AND scheduled_at > now())::int AS upcoming_interviews,
    (SELECT count(*) FROM interviews WHERE status = 'completed')::int AS completed_interviews,
    (SELECT count(*) FROM jobs WHERE status = 'published')::int AS open_positions,
    (SELECT count(*) FROM background_jobs WHERE status IN ('failed','dead'))::int AS failed_jobs,
    (SELECT count(*) FROM applications WHERE ai_status = 'failed')::int AS failed_screenings`)
  return r.rows[0]
}

/** Kanban board: all non-terminal applications with the fields a card needs, filterable server-side. */
export async function pipelineBoard(db: Queryable, f: { jobId?: string; recruiterId?: string; q?: string; minScore?: number; maxScore?: number; skill?: string; minExperience?: number; from?: string; to?: string; stage?: string; limit?: number }) {
  const where: string[] = []
  const params: unknown[] = []
  const add = (sql: string, v: unknown) => { params.push(v); return sql.replace('?', `$${params.length}`) }
  if (f.jobId) where.push(add('a.job_id = ?', f.jobId))
  if (f.recruiterId) where.push(add('a.assigned_recruiter_id = ?', f.recruiterId))
  if (f.q) { params.push(`%${f.q.toLowerCase()}%`); where.push(`(lower(c.full_name) LIKE $${params.length} OR c.email::text LIKE $${params.length})`) }
  if (f.minScore != null) where.push(add('a.ai_score >= ?', f.minScore))
  if (f.maxScore != null) where.push(add('a.ai_score <= ?', f.maxScore))
  if (f.skill) { params.push(f.skill.toLowerCase()); where.push(`EXISTS (SELECT 1 FROM resumes r JOIN resume_extractions x ON x.resume_id = r.id WHERE r.application_id = a.id AND x.structured->'skills' ? $${params.length})`) }
  if (f.minExperience != null) where.push(add(`EXISTS (SELECT 1 FROM resumes r JOIN resume_extractions x ON x.resume_id = r.id WHERE r.application_id = a.id AND (x.structured->>'totalExperienceYears')::numeric >= ?)`, f.minExperience))
  if (f.from) where.push(add('a.submitted_at >= ?', f.from))
  if (f.to) where.push(add('a.submitted_at < ?', f.to))
  if (f.stage) where.push(add('a.status = ?::application_status', f.stage))
  params.push(f.limit ?? 400)
  const r = await db.query(
    `SELECT a.id, a.status, a.priority, a.follow_up_at, a.ai_status, a.ai_score, a.submitted_at, a.status_changed_at, a.assigned_recruiter_id, u.name AS recruiter_name,
            c.id AS candidate_id, c.full_name, c.email, c.headline,
            j.id AS job_id, j.title AS job_title, j.location AS job_location,
            x.structured->'skills' AS skills, (x.structured->>'totalExperienceYears')::numeric AS experience_years,
            (SELECT r2.id FROM resumes r2 WHERE r2.application_id = a.id ORDER BY uploaded_at DESC LIMIT 1) AS resume_id,
            (SELECT min(i.scheduled_at) FROM interviews i WHERE i.application_id = a.id AND i.status = 'scheduled' AND i.scheduled_at > now()) AS next_interview_at
     FROM applications a JOIN candidates c ON c.id = a.candidate_id JOIN jobs j ON j.id = a.job_id
     LEFT JOIN admin_users u ON u.id = a.assigned_recruiter_id
     LEFT JOIN LATERAL (SELECT x.structured FROM resumes r JOIN resume_extractions x ON x.resume_id = r.id WHERE r.application_id = a.id ORDER BY r.uploaded_at DESC LIMIT 1) x ON true
     ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
     ORDER BY a.status_changed_at DESC LIMIT $${params.length}`,
    params,
  )
  return r.rows
}
