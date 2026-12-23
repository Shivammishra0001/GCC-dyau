import { api } from '../lib/api'

type EventName = 'page_view' | 'job_view' | 'application_start' | 'application_submit' | 'hire_talent_click' | 'employer_enquiry_submit' | 'enquiry_submit' | 'resume_submit_start' | 'resume_submit'

/** Fire-and-forget beacon to the site's own analytics endpoint. No third-party scripts, no PII. */
export function track(event: EventName, extra: { jobId?: string | null; meta?: Record<string, unknown> } = {}) {
  if (typeof window === 'undefined' || window.location.pathname.startsWith('/admin')) return
  const payload = { event, path: window.location.pathname, referrer: document.referrer || '', jobId: extra.jobId ?? null, meta: extra.meta }
  api('/api/events', { body: payload }).catch(() => {})
}
