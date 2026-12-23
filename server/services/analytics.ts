import { z } from 'zod'
import type { Queryable } from '../db/pool.js'

export const eventNames = ['page_view', 'job_view', 'application_start', 'application_submit', 'hire_talent_click', 'employer_enquiry_submit', 'enquiry_submit', 'resume_submit_start', 'resume_submit'] as const

export const eventInput = z.object({
  event: z.enum(eventNames),
  path: z.string().max(300),
  referrer: z.string().max(500).optional().or(z.literal('')),
  jobId: z.string().uuid().optional().nullable(),
  meta: z.record(z.string(), z.unknown()).optional(),
})

export function deviceFromUa(ua: string | undefined): 'desktop' | 'mobile' | 'tablet' | 'bot' | 'unknown' {
  if (!ua) return 'unknown'
  const s = ua.toLowerCase()
  if (/bot|crawl|spider|slurp|headless|lighthouse/.test(s)) return 'bot'
  if (/ipad|tablet|(android(?!.*mobile))/.test(s)) return 'tablet'
  if (/mobi|iphone|android/.test(s)) return 'mobile'
  return 'desktop'
}

export function referrerHost(ref: string | undefined, ownHost: string | undefined) {
  if (!ref) return null
  try {
    const h = new URL(ref).hostname.replace(/^www\./, '')
    return ownHost && h === ownHost.replace(/^www\./, '') ? null : h
  } catch {
    return null
  }
}

export async function recordEvent(db: Queryable, e: { event: string; path: string; referrerHost: string | null; visitorId: string; sessionId: string; device: string; country: string | null; jobId?: string | null; meta?: unknown }) {
  await db.query(
    'INSERT INTO website_events (event, path, referrer_host, visitor_id, session_id, device, country, job_id, meta) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
    [e.event, e.path.slice(0, 300), e.referrerHost, e.visitorId, e.sessionId, e.device, e.country, e.jobId ?? null, e.meta ? JSON.stringify(e.meta) : null],
  )
}

/** Dashboard aggregates for a window of N days; all figures are counts over stored events (never estimates). */
export async function analyticsSummary(db: Queryable, days: number) {
  const win = `created_at > now() - ($1 || ' days')::interval`
  const p = [String(days)]
  const [totals, daily, pages, sources, devices, countries, jobs, funnel] = await Promise.all([
    db.query(`SELECT
        count(*) FILTER (WHERE event = 'page_view')::int AS page_views,
        count(DISTINCT visitor_id) FILTER (WHERE event = 'page_view')::int AS unique_visitors,
        count(DISTINCT session_id) FILTER (WHERE event = 'page_view')::int AS visits,
        count(*) FILTER (WHERE event = 'job_view')::int AS job_views,
        count(*) FILTER (WHERE event = 'application_start')::int AS application_starts,
        count(*) FILTER (WHERE event = 'application_submit')::int AS applications,
        count(*) FILTER (WHERE event = 'hire_talent_click')::int AS hire_talent_clicks,
        count(*) FILTER (WHERE event = 'employer_enquiry_submit')::int AS employer_enquiries,
        count(*) FILTER (WHERE event = 'enquiry_submit')::int AS enquiries
      FROM website_events WHERE ${win} AND device <> 'bot'`, p),
    db.query(`SELECT date_trunc('day', created_at)::date AS day, count(*) FILTER (WHERE event='page_view')::int AS page_views, count(DISTINCT visitor_id) FILTER (WHERE event='page_view')::int AS visitors FROM website_events WHERE ${win} AND device <> 'bot' GROUP BY 1 ORDER BY 1`, p),
    db.query(`SELECT path, count(*)::int AS views FROM website_events WHERE ${win} AND event = 'page_view' AND device <> 'bot' GROUP BY path ORDER BY views DESC LIMIT 15`, p),
    db.query(`SELECT COALESCE(referrer_host, '(direct)') AS source, count(DISTINCT session_id)::int AS visits FROM website_events WHERE ${win} AND event = 'page_view' AND device <> 'bot' GROUP BY 1 ORDER BY visits DESC LIMIT 10`, p),
    db.query(`SELECT device, count(DISTINCT session_id)::int AS visits FROM website_events WHERE ${win} AND event = 'page_view' GROUP BY device ORDER BY visits DESC`, p),
    db.query(`SELECT COALESCE(country, '??') AS country, count(DISTINCT visitor_id)::int AS visitors FROM website_events WHERE ${win} AND event = 'page_view' AND device <> 'bot' GROUP BY 1 ORDER BY visitors DESC LIMIT 12`, p),
    db.query(`SELECT e.job_id, j.title, count(*) FILTER (WHERE e.event='job_view')::int AS views, count(*) FILTER (WHERE e.event='application_submit')::int AS applications FROM website_events e LEFT JOIN jobs j ON j.id = e.job_id WHERE e.created_at > now() - ($1 || ' days')::interval AND e.job_id IS NOT NULL GROUP BY 1,2 ORDER BY views DESC LIMIT 10`, p),
    db.query(`SELECT count(DISTINCT session_id) FILTER (WHERE event='job_view')::int AS viewed, count(DISTINCT session_id) FILTER (WHERE event='application_start')::int AS started, count(DISTINCT session_id) FILTER (WHERE event='application_submit')::int AS submitted FROM website_events WHERE ${win} AND device <> 'bot'`, p),
  ])
  return { days, totals: totals.rows[0], daily: daily.rows, pages: pages.rows, sources: sources.rows, devices: devices.rows, countries: countries.rows, jobs: jobs.rows, funnel: funnel.rows[0] }
}

export async function dashboardStats(db: Queryable) {
  const r = await db.query(`SELECT
    (SELECT count(*) FROM jobs WHERE status = 'published')::int AS published_jobs,
    (SELECT count(*) FROM jobs WHERE status = 'draft')::int AS draft_jobs,
    (SELECT count(*) FROM candidates)::int AS candidates,
    (SELECT count(*) FROM applications)::int AS applications,
    (SELECT count(*) FROM applications WHERE status = 'new')::int AS new_applications,
    (SELECT count(*) FROM applications WHERE submitted_at > now() - interval '7 days')::int AS applications_7d,
    (SELECT count(*) FROM interviews WHERE status = 'scheduled' AND scheduled_at > now())::int AS upcoming_interviews,
    (SELECT count(*) FROM contact_enquiries WHERE status = 'new')::int + (SELECT count(*) FROM employer_enquiries WHERE status = 'new')::int AS open_enquiries,
    (SELECT count(DISTINCT visitor_id) FROM website_events WHERE event='page_view' AND device <> 'bot' AND created_at > now() - interval '7 days')::int AS visitors_7d`)
  const recent = await db.query(`SELECT a.id, a.status, a.submitted_at, a.ai_status, a.ai_score, c.full_name, c.email, j.title AS job_title FROM applications a JOIN candidates c ON c.id = a.candidate_id JOIN jobs j ON j.id = a.job_id ORDER BY a.submitted_at DESC LIMIT 8`)
  const pipeline = await db.query(`SELECT status, count(*)::int AS count FROM applications GROUP BY status`)
  const interviews = await db.query(`SELECT i.id, i.scheduled_at, i.mode, c.full_name, j.title AS job_title FROM interviews i JOIN applications a ON a.id = i.application_id JOIN candidates c ON c.id = a.candidate_id JOIN jobs j ON j.id = a.job_id WHERE i.status = 'scheduled' AND i.scheduled_at > now() ORDER BY i.scheduled_at ASC LIMIT 6`)
  return { stats: r.rows[0], recentApplications: recent.rows, pipeline: pipeline.rows, upcomingInterviews: interviews.rows }
}
