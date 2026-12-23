import { api, ApiError } from '../lib/api'

/**
 * Public form submissions go to the site's own API (server/routes/public.ts), which validates,
 * stores to PostgreSQL inside a transaction and notifies the administrator. There is no fake success path:
 * `ok: true` is returned only after the server has committed.
 */
export type SubmitResult = { ok: true; id?: string } | { ok: false; code: 'network' | 'server' | 'validation' | 'duplicate' | 'not-configured'; message: string }

function toResult(e: unknown): SubmitResult {
  if (e instanceof ApiError) {
    if (e.status === 0) return { ok: false, code: 'network', message: e.message }
    if (e.status === 409) return { ok: false, code: 'duplicate', message: e.message }
    if (e.status === 400 || e.status === 413) {
      const d = e.details as Array<{ path: string; message: string }> | undefined
      return { ok: false, code: 'validation', message: d?.length ? `${d[0].path}: ${d[0].message}` : e.message }
    }
    return { ok: false, code: 'server', message: e.message }
  }
  return { ok: false, code: 'server', message: 'Something went wrong. Please try again.' }
}

export async function submitEnquiry(data: FormData): Promise<SubmitResult> {
  try {
    const r = await api<{ ok: true; id: string }>('/api/enquiries', { form: data })
    return { ok: true, id: r.id }
  } catch (e) {
    return toResult(e)
  }
}

export async function submitEmployerEnquiry(data: FormData): Promise<SubmitResult> {
  try {
    const r = await api<{ ok: true; id: string }>('/api/employer-enquiries', { body: Object.fromEntries(data.entries()) })
    return { ok: true, id: r.id }
  } catch (e) {
    return toResult(e)
  }
}

export async function submitApplication(jobId: string, data: FormData): Promise<SubmitResult> {
  try {
    const r = await api<{ ok: true; applicationId: string }>(`/api/jobs/${encodeURIComponent(jobId)}/apply`, { form: data })
    return { ok: true, id: r.applicationId }
  } catch (e) {
    return toResult(e)
  }
}

export type ResumeReceipt = { reference: string; candidateReference: string | null; kind: 'resume' | 'update' }
/** Talent Data Bank intake. Success only after the server has committed candidate + CV + submission; processing continues in the background. */
export async function submitResume(data: FormData): Promise<SubmitResult & { receipt?: ResumeReceipt }> {
  try {
    const r = await api<{ ok: true } & ResumeReceipt>('/api/talent/submissions', { form: data })
    return { ok: true, id: r.reference, receipt: { reference: r.reference, candidateReference: r.candidateReference, kind: r.kind } }
  } catch (e) {
    return toResult(e)
  }
}

export type UpdateLinkInfo = { fullName: string; email: string; reference: string | null; currentDesignation: string | null }
export async function describeUpdateLink(token: string): Promise<UpdateLinkInfo | null> {
  try {
    return await api<UpdateLinkInfo>(`/api/talent/update-link/${encodeURIComponent(token)}`)
  } catch {
    return null
  }
}

export type SubmissionStatus = { reference: string; candidateReference: string | null; receivedAt: string; kind: string; summary: string; steps: { key: string; label: string; done: boolean; pending?: boolean }[] }
export async function fetchSubmissionStatus(reference: string, email: string): Promise<SubmissionStatus | { error: string }> {
  try {
    return await api<SubmissionStatus>(`/api/talent/submissions/${encodeURIComponent(reference.trim())}?email=${encodeURIComponent(email.trim())}`)
  } catch (e) {
    return { error: e instanceof ApiError ? e.message : 'Could not check the status right now.' }
  }
}

export async function subscribeNewsletter(email: string): Promise<SubmitResult> {
  try {
    await api('/api/newsletter', { body: { email } })
    return { ok: true }
  } catch (e) {
    return toResult(e)
  }
}

/** Builds a mailto: fallback shown next to error states when a contact address is known. */
export function mailtoFallback(to: string, subject: string, lines: Array<[string, string]>) {
  const body = lines.filter(([, v]) => v && v.trim()).map(([k, v]) => `${k}: ${v}`).join('\n')
  return `mailto:${to}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`
}
