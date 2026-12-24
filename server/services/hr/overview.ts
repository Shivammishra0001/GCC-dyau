import type { Queryable } from '../../db/pool.js'

/**
 * HR & recruiter workspace metrics. Every number is a live database count; "mine" figures are scoped to the signed-in user.
 * Later phases append onboarding, deployment and placement figures to the same payload.
 */
export async function hrOverview(db: Queryable, userId: string) {
  const [counts, mine, stages, recentSubmissions, myInterviews] = await Promise.all([
    db.query(`SELECT
      (SELECT count(*) FROM jobs WHERE status = 'published')::int AS open_requirements,
      (SELECT count(*) FROM jobs WHERE status = 'draft')::int AS draft_requirements,
      (SELECT coalesce(sum(vacancies), 0) FROM jobs WHERE status = 'published')::int AS open_vacancies,
      (SELECT count(*) FROM applications WHERE status = 'new')::int AS new_applications,
      (SELECT count(*) FROM applications WHERE submitted_at > now() - interval '7 days')::int AS applications_7d,
      (SELECT count(*) FROM applications WHERE status IN ('shortlisted','interviewing','interviewed'))::int AS in_process,
      (SELECT count(*) FROM applications WHERE status = 'offered')::int AS offers_open,
      (SELECT count(*) FROM applications WHERE status = 'hired' AND status_changed_at >= date_trunc('month', now()))::int AS hires_this_month,
      (SELECT count(*) FROM interviews WHERE status = 'scheduled' AND scheduled_at BETWEEN now() AND now() + interval '7 days')::int AS interviews_7d,
      (SELECT count(*) FROM candidates WHERE merged_into IS NULL AND archived_at IS NULL)::int AS talent_bank,
      (SELECT count(*) FROM candidate_submissions WHERE status = 'needs_review')::int AS submissions_needing_review,
      (SELECT count(*) FROM candidate_submissions WHERE created_at > now() - interval '7 days')::int AS submissions_7d`),
    db.query(`SELECT
      (SELECT count(*) FROM applications WHERE assigned_recruiter_id = $1 AND status NOT IN ('hired','rejected','withdrawn'))::int AS my_open_applications,
      (SELECT count(*) FROM candidates WHERE assigned_recruiter_id = $1 AND merged_into IS NULL AND archived_at IS NULL)::int AS my_candidates,
      (SELECT count(*) FROM jobs WHERE assigned_recruiter_id = $1 AND status IN ('draft','published','paused'))::int AS my_requirements,
      (SELECT count(*) FROM applications WHERE assigned_recruiter_id = $1 AND follow_up_at IS NOT NULL AND follow_up_at <= now() AND status NOT IN ('hired','rejected','withdrawn'))::int AS my_follow_ups_due`, [userId]),
    db.query(`SELECT status, count(*)::int AS count FROM applications WHERE status NOT IN ('rejected','withdrawn') GROUP BY status`),
    db.query(`SELECT s.reference, s.kind, s.status, s.created_at, c.id AS candidate_id, c.full_name, c.reference AS candidate_reference
              FROM candidate_submissions s JOIN candidates c ON c.id = s.candidate_id ORDER BY s.created_at DESC LIMIT 8`),
    db.query(`SELECT i.id, i.scheduled_at, i.mode, i.round, c.full_name, j.title AS job_title, a.id AS application_id
              FROM interviews i JOIN applications a ON a.id = i.application_id JOIN candidates c ON c.id = a.candidate_id JOIN jobs j ON j.id = a.job_id
              WHERE i.status = 'scheduled' AND i.scheduled_at > now() AND (i.interviewer_id = $1 OR a.assigned_recruiter_id = $1) ORDER BY i.scheduled_at LIMIT 8`, [userId]),
  ])
  return { counts: counts.rows[0], mine: mine.rows[0], stages: stages.rows, recentSubmissions: recentSubmissions.rows, myInterviews: myInterviews.rows }
}
