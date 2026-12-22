/**
 * Typed fetch wrapper for the site's own API (same origin; VITE_API_BASE only for split hosting).
 * Admin calls send the session cookie plus the X-Requested-With header the CSRF guard requires.
 */
const base = (import.meta.env.VITE_API_BASE as string | undefined)?.replace(/\/$/, '') ?? ''

export class ApiError extends Error {
  status: number
  details?: unknown
  constructor(status: number, message: string, details?: unknown) {
    super(message)
    this.status = status
    this.details = details
  }
}

type Opts = { method?: string; body?: unknown; form?: FormData; signal?: AbortSignal }

export async function api<T = unknown>(path: string, opts: Opts = {}): Promise<T> {
  const headers: Record<string, string> = { 'X-Requested-With': 'fetch', Accept: 'application/json' }
  let body: BodyInit | undefined
  if (opts.form) body = opts.form
  else if (opts.body !== undefined) {
    headers['Content-Type'] = 'application/json'
    body = JSON.stringify(opts.body)
  }
  let res: Response
  try {
    res = await fetch(base + path, { method: opts.method ?? (body ? 'POST' : 'GET'), headers, body, credentials: 'include', signal: opts.signal })
  } catch {
    throw new ApiError(0, 'We could not reach the server. Check your connection and try again.')
  }
  if (res.status === 204) return undefined as T
  const text = await res.text()
  let data: unknown = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = null
  }
  if (!res.ok) {
    const err = (data as { error?: string; details?: unknown }) ?? {}
    throw new ApiError(res.status, err.error ?? `Request failed (${res.status})`, err.details)
  }
  return data as T
}

export const adminApi = {
  get: <T>(p: string, signal?: AbortSignal) => api<T>(`/api/admin${p}`, { signal }),
  post: <T>(p: string, body?: unknown) => api<T>(`/api/admin${p}`, { method: 'POST', body: body ?? {} }),
  put: <T>(p: string, body: unknown) => api<T>(`/api/admin${p}`, { method: 'PUT', body }),
  patch: <T>(p: string, body: unknown) => api<T>(`/api/admin${p}`, { method: 'PATCH', body }),
  del: <T = void>(p: string) => api<T>(`/api/admin${p}`, { method: 'DELETE' }),
  url: (p: string) => `${base}/api/admin${p}`,
}
