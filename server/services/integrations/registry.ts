import { HeadBucketCommand, S3Client } from '@aws-sdk/client-s3'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { Config } from '../../config.js'
import type { Queryable } from '../../db/pool.js'
import { randomHex } from '../../lib/ids.js'
import { embeddingsConfigured } from '../embeddings.js'
import { googleConfigured } from '../google.js'
import { lightModelConfigured } from '../classify.js'
import { resolveAiProvider } from '../llm.js'
import { sourceById } from '../sourcing/connectors.js'
import { driveHealth, driveStatus } from '../talent/driveConnection.js'

/**
 * Catalogue of integrations an administrator can configure from the dashboard. Each field maps 1:1 onto a
 * server configuration key (server/config.ts) so the same zod validation applies whether a value comes from
 * the environment or from the dashboard. `check` performs a real connection test and never reports
 * "connected" without a successful call.
 */
export type FieldKind = 'text' | 'secret' | 'url' | 'number' | 'select' | 'email'
export type FieldDef = { key: string; label: string; kind: FieldKind; hint?: string; placeholder?: string; options?: { value: string; label: string }[]; restart?: boolean }
export type CheckItem = { name: string; ok: boolean; detail: string }
export type IntegrationStatus = 'connected' | 'not_configured' | 'error' | 'authorization_required' | 'not_supported'
export type CheckResult = { status: IntegrationStatus; detail: string; checks: CheckItem[] }
export type CheckContext = { config: Config; db: Queryable; fetchImpl: typeof fetch }
export type IntegrationDef = {
  id: string
  name: string
  description: string
  docs: string
  fields: FieldDef[]
  check: (ctx: CheckContext) => Promise<CheckResult>
  /** Keys whose change requires rebuilding a long-lived client (resume storage). */
  rebuild?: 'storage'
}

const item = (name: string, ok: boolean, detail: string): CheckItem => ({ name, ok, detail: detail.slice(0, 300) })
const withTimeout = async (fetchImpl: typeof fetch, url: string, init: RequestInit = {}, ms = 10_000) => {
  const ctrl = new AbortController()
  const t = setTimeout(() => ctrl.abort(), ms)
  try { return await fetchImpl(url, { ...init, signal: ctrl.signal }) } finally { clearTimeout(t) }
}
const errText = (e: unknown) => (e instanceof Error ? (e.name === 'AbortError' ? 'timed out' : e.message) : String(e))

/** Ollama tags list "qwen3:8b"; a configured "qwen3" matches "qwen3:latest". */
const hasModel = (names: string[], want: string) => names.includes(want) || (!want.includes(':') && names.includes(`${want}:latest`))

async function checkAi({ config, fetchImpl }: CheckContext): Promise<CheckResult> {
  const p = resolveAiProvider(config)
  if (p.kind === 'none') return { status: 'not_configured', detail: config.AI_SCREENING === 'off' ? 'AI screening is switched off; the rule-based matcher runs.' : 'No model backend configured: set an Anthropic key, or a base URL and model for Ollama / an OpenAI-compatible server.', checks: [] }
  const checks: CheckItem[] = []
  if (p.kind === 'ollama') {
    try {
      const r = await withTimeout(fetchImpl, `${p.baseUrl}/api/tags`)
      if (!r.ok) return { status: 'error', detail: `Ollama answered ${r.status} on /api/tags.`, checks: [item('Server', false, `${p.baseUrl} → HTTP ${r.status}`)] }
      const names = (((await r.json()) as { models?: { name: string }[] }).models ?? []).map((m) => m.name)
      checks.push(item('Server', true, `${p.baseUrl} reachable · ${names.length} model(s) installed`))
      const roles: [string, string | undefined, boolean][] = [['Chat model', p.model || undefined, true], ['Embedding model', config.AI_EMBED_MODEL, false], ['Light model', config.AI_LIGHT_MODEL, false]]
      for (const [label, model, required] of roles) {
        if (!model) { checks.push(item(label, !required, required ? 'not set' : 'not set (optional)')); continue }
        const present = hasModel(names, model)
        checks.push(item(label, present, present ? `${model} installed` : `${model} is not installed — run: ollama pull ${model}`))
      }
    } catch (e) {
      return { status: 'error', detail: `Cannot reach Ollama at ${p.baseUrl}: ${errText(e)}.`, checks: [item('Server', false, errText(e))] }
    }
  } else if (p.kind === 'anthropic') {
    try {
      const r = await withTimeout(fetchImpl, 'https://api.anthropic.com/v1/models?limit=100', { headers: { 'x-api-key': config.ANTHROPIC_API_KEY!, 'anthropic-version': '2023-06-01' } })
      if (r.status === 401 || r.status === 403) return { status: 'error', detail: 'Anthropic rejected the API key.', checks: [item('API key', false, `HTTP ${r.status}`)] }
      if (!r.ok) return { status: 'error', detail: `Anthropic answered ${r.status}.`, checks: [item('API key', false, `HTTP ${r.status}`)] }
      const ids = (((await r.json()) as { data?: { id: string }[] }).data ?? []).map((m) => m.id)
      checks.push(item('API key', true, 'accepted'))
      checks.push(item('Chat model', ids.length === 0 || ids.includes(p.model), ids.includes(p.model) ? `${p.model} available` : ids.length ? `${p.model} not in the account's model list` : `${p.model} (list unavailable)`))
      checks.push(item('Embeddings', false, 'Anthropic has no embedding endpoint: semantic matching needs Ollama (bge-m3) or an OpenAI-compatible server.'))
    } catch (e) {
      return { status: 'error', detail: `Cannot reach Anthropic: ${errText(e)}.`, checks: [item('API key', false, errText(e))] }
    }
  } else {
    try {
      const r = await withTimeout(fetchImpl, `${p.baseUrl}/models`, { headers: config.AI_API_KEY ? { authorization: `Bearer ${config.AI_API_KEY}` } : {} })
      if (r.status === 401 || r.status === 403) return { status: 'error', detail: `${p.label} rejected the API key.`, checks: [item('API key', false, `HTTP ${r.status}`)] }
      if (!r.ok) return { status: 'error', detail: `${p.label} answered ${r.status} on /models.`, checks: [item('Server', false, `HTTP ${r.status}`)] }
      const ids = (((await r.json()) as { data?: { id: string }[] }).data ?? []).map((m) => m.id)
      checks.push(item('Server', true, `${p.baseUrl} reachable`))
      checks.push(item('Chat model', ids.length === 0 || ids.includes(p.model), ids.includes(p.model) ? `${p.model} listed` : ids.length ? `${p.model} is not listed by the server` : `${p.model} (server lists no models)`))
      if (config.AI_EMBED_MODEL) checks.push(item('Embedding model', ids.length === 0 || ids.includes(config.AI_EMBED_MODEL), `${config.AI_EMBED_MODEL}${ids.length && !ids.includes(config.AI_EMBED_MODEL) ? ' not listed' : ''}`))
    } catch (e) {
      return { status: 'error', detail: `Cannot reach ${p.label}: ${errText(e)}.`, checks: [item('Server', false, errText(e))] }
    }
  }
  const failed = checks.filter((c) => !c.ok && !/optional|Embeddings/.test(c.detail + c.name))
  const chatOk = checks.find((c) => c.name === 'Chat model')?.ok ?? false
  const summary = `${p.label} · chat ${p.model}${embeddingsConfigured(config) ? ` · embeddings ${config.AI_EMBED_MODEL}` : ''}${lightModelConfigured(config) ? ` · light ${config.AI_LIGHT_MODEL}` : ''}`
  return { status: chatOk && failed.length === 0 ? 'connected' : 'error', detail: chatOk && failed.length === 0 ? summary : `${summary} — ${failed.map((c) => c.detail).join('; ') || 'chat model unavailable'}`, checks }
}

async function checkEmail({ config, fetchImpl }: CheckContext): Promise<CheckResult> {
  if (config.EMAIL_PROVIDER === 'none') return { status: 'not_configured', detail: 'No provider: messages are logged as skipped under Communications.', checks: [] }
  const checks: CheckItem[] = []
  if (!config.EMAIL_PROVIDER_API_KEY) return { status: 'error', detail: 'Resend is selected but no API key is set.', checks: [item('API key', false, 'missing')] }
  if (!config.EMAIL_FROM) checks.push(item('From address', false, 'EMAIL_FROM is required (e.g. "Dyau <talent@yourdomain.com>")'))
  try {
    const r = await withTimeout(fetchImpl, 'https://api.resend.com/domains', { headers: { authorization: `Bearer ${config.EMAIL_PROVIDER_API_KEY}` } })
    if (r.status === 401 || r.status === 403) return { status: 'error', detail: 'Resend rejected the API key.', checks: [...checks, item('API key', false, `HTTP ${r.status}`)] }
    if (!r.ok) return { status: 'error', detail: `Resend answered ${r.status}.`, checks: [...checks, item('API key', false, `HTTP ${r.status}`)] }
    checks.push(item('API key', true, 'accepted'))
    const domains = ((await r.json()) as { data?: { name: string; status: string }[] }).data ?? []
    const fromDomain = (config.EMAIL_FROM?.match(/@([^>\s]+)/)?.[1] ?? '').toLowerCase()
    if (fromDomain) {
      const d = domains.find((x) => x.name.toLowerCase() === fromDomain)
      checks.push(item('Sender domain', Boolean(d && d.status === 'verified'), d ? `${d.name} is ${d.status}` : `${fromDomain} is not added to this Resend account${domains.length ? ` (verified: ${domains.filter((x) => x.status === 'verified').map((x) => x.name).join(', ') || 'none'})` : ''}`))
    }
  } catch (e) {
    return { status: 'error', detail: `Cannot reach Resend: ${errText(e)}.`, checks: [...checks, item('API key', false, errText(e))] }
  }
  const bad = checks.filter((c) => !c.ok)
  return { status: bad.length ? 'error' : 'connected', detail: bad.length ? bad.map((c) => c.detail).join('; ') : `Sending via Resend from ${config.EMAIL_FROM}.`, checks }
}

async function checkGoogle({ config, db, fetchImpl }: CheckContext): Promise<CheckResult> {
  if (!googleConfigured(config)) return { status: 'not_configured', detail: 'No OAuth client: interviews are scheduled and emailed without a calendar event or Meet link.', checks: [] }
  const checks: CheckItem[] = []
  try {
    // A refresh-token exchange with a bogus token distinguishes a bad client (invalid_client) from a valid one (invalid_grant) without any user interaction.
    const body = new URLSearchParams({ client_id: config.GOOGLE_CLIENT_ID!, client_secret: config.GOOGLE_CLIENT_SECRET!, grant_type: 'refresh_token', refresh_token: 'connection-check' })
    const r = await withTimeout(fetchImpl, 'https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body })
    const j = (await r.json().catch(() => ({}))) as { error?: string; error_description?: string }
    if (j.error === 'invalid_client' || j.error === 'unauthorized_client') return { status: 'error', detail: `Google rejected the OAuth client: ${j.error_description ?? j.error}.`, checks: [item('OAuth client', false, j.error_description ?? j.error ?? '')] }
    checks.push(item('OAuth client', true, 'client id and secret accepted by Google'))
  } catch (e) {
    return { status: 'error', detail: `Cannot reach Google: ${errText(e)}.`, checks: [item('OAuth client', false, errText(e))] }
  }
  const c = await db.query<{ n: string; failed: string }>(`SELECT count(*)::text AS n, count(*) FILTER (WHERE status <> 'connected')::text AS failed FROM calendar_connections`)
  checks.push(item('Connected calendars', true, `${c.rows[0].n} interviewer account(s) connected${Number(c.rows[0].failed) ? `, ${c.rows[0].failed} need re-authorisation` : ''}`))
  return { status: 'connected', detail: `OAuth client valid · ${c.rows[0].n} interviewer calendar(s) connected.`, checks }
}

const fmtBytes = (v: string | null | undefined) => { const n = Number(v); return !v || !Number.isFinite(n) ? 'unknown' : n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${(n / 1e6).toFixed(0)} MB` }

/** Real round-trip to Drive (quota + root folder). Never "connected" without it. */
async function checkDrive({ config, db, fetchImpl }: CheckContext): Promise<CheckResult> {
  if (!googleConfigured(config)) return { status: 'not_configured', detail: 'Set the Google OAuth client ID and secret (Google Calendar & Meet card) and enable the Google Drive API on that project.', checks: [item('OAuth client', false, 'GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET missing')] }
  const st = await driveStatus(db, config)
  const checks: CheckItem[] = [item('OAuth client', true, `redirect URI ${st.redirectUri}`)]
  if (!st.connection || st.connection.status === 'disconnected') return { status: 'authorization_required', detail: 'No Google account connected. An administrator must click "Connect Google Drive".', checks: [...checks, item('Account', false, 'not connected')] }
  const h = await driveHealth(db, config, fetchImpl)
  if (!h.ok) return { status: h.revoked ? 'authorization_required' : 'error', detail: h.revoked ? `Access for ${st.connection.account_email} was revoked — reconnect.` : `Drive check failed: ${h.error}`, checks: [...checks, item('Account', false, h.error)] }
  const after = await driveStatus(db, config)
  checks.push(item('Account', true, `${after.connection?.account_email ?? 'unknown'} · ${after.connection?.extended ? 'extended (drive)' : 'minimum (drive.file)'} scope`))
  checks.push(item('Root folder', Boolean(after.connection?.root_folder_id), after.rootUrl ?? 'not provisioned'))
  checks.push(item('Quota', true, `${fmtBytes(h.usage.usage)} used of ${h.usage.limit ? fmtBytes(h.usage.limit) : 'unlimited'}`))
  const c = after.counts
  checks.push(item('CVs', c.upload_failed + c.missing === 0, `${c.stored_in_drive} in Drive · ${c.staged + c.uploading} pending · ${c.upload_failed} failed · ${c.missing} missing`))
  return { status: 'connected', detail: `Connected as ${after.connection?.account_email ?? 'unknown'} · ${c.stored_in_drive} CV(s) in Drive${c.staged + c.uploading ? `, ${c.staged + c.uploading} uploading` : ''}${c.upload_failed ? `, ${c.upload_failed} failed` : ''}.`, checks }
}

async function checkStorage({ config, db, fetchImpl }: CheckContext): Promise<CheckResult> {
  const checks: CheckItem[] = []
  const counts = await db.query<{ resumes: string; docs: string }>(`SELECT (SELECT count(*) FROM resumes)::text AS resumes, (SELECT count(*) FROM job_documents)::text AS docs`)
  const stored = `${counts.rows[0].resumes} CV(s) and ${counts.rows[0].docs} job document(s) stored`
  if (config.RESUME_STORAGE_PROVIDER === 'google_drive') {
    const d = await checkDrive({ config, db, fetchImpl })
    return { ...d, detail: d.status === 'connected' ? `Google Drive (staged in PostgreSQL until uploaded) · ${stored}. ${d.detail}` : `Google Drive selected but ${d.detail}` }
  }
  if (config.RESUME_STORAGE_PROVIDER === 'local') {
    const dir = path.resolve(config.RESUME_STORAGE_DIR)
    try { await mkdir(dir, { recursive: true }); const probe = path.join(dir, `.probe-${randomHex(6)}`); await writeFile(probe, 'ok', { mode: 0o600 }); await rm(probe, { force: true }); checks.push(item('Directory', true, `${dir} is writable`)) } catch (e) { return { status: 'error', detail: `Cannot write to ${dir}: ${errText(e)}.`, checks: [item('Directory', false, errText(e))] } }
    return { status: 'connected', detail: `Local private directory · ${stored}. Files are lost on redeploy of most PaaS hosts; use db or s3 in production.`, checks }
  }
  if (config.RESUME_STORAGE_PROVIDER === 'db') {
    await db.query('SELECT 1 FROM resume_blobs LIMIT 0')
    checks.push(item('Blob tables', true, 'resume_blobs / job_document_blobs available'))
    return { status: 'connected', detail: `PostgreSQL BYTEA storage · ${stored}.`, checks }
  }
  try {
    const client = new S3Client({ region: config.RESUME_STORAGE_REGION ?? 'us-east-1', endpoint: config.RESUME_STORAGE_ENDPOINT, forcePathStyle: Boolean(config.RESUME_STORAGE_ENDPOINT), credentials: { accessKeyId: config.RESUME_STORAGE_ACCESS_KEY!, secretAccessKey: config.RESUME_STORAGE_SECRET_KEY! } })
    await client.send(new HeadBucketCommand({ Bucket: config.RESUME_STORAGE_BUCKET! }))
    checks.push(item('Bucket', true, `${config.RESUME_STORAGE_BUCKET} reachable with the given credentials`))
    return { status: 'connected', detail: `S3-compatible bucket ${config.RESUME_STORAGE_BUCKET} · ${stored}.`, checks }
  } catch (e) {
    return { status: 'error', detail: `Bucket check failed: ${errText(e)}.`, checks: [item('Bucket', false, errText(e))] }
  }
}

/** Candidate-sourcing providers reuse the Scraping connectors' own live checks (statuses map 1:1). */
const checkSource = (sourceId: string) => async (ctx: CheckContext): Promise<CheckResult> => {
  const s = sourceById(sourceId)
  if (!s) return { status: 'not_supported', detail: 'unknown source', checks: [] }
  const r = await s.checkConnection({ db: ctx.db, config: ctx.config, fetchImpl: ctx.fetchImpl })
  const cfg = ctx.config as unknown as Record<string, unknown>
  const missing = r.requires.filter((k) => !cfg[k])
  // authorization_required with every required value present means the provider rejected the credentials
  const status: IntegrationStatus = r.status === 'connected' ? 'connected' : r.status === 'authorization_required' ? (missing.length ? 'not_configured' : r.requires.length ? 'error' : 'authorization_required') : r.status === 'not_supported' ? 'not_supported' : r.status === 'unavailable' ? 'error' : 'not_configured'
  // the connector's sentence is already the card detail; a check row only adds information when the call succeeded
  return { status, detail: r.detail, checks: r.status === 'connected' ? [item(s.name, true, r.detail)] : [] }
}

const aiProviderOptions = [{ value: 'auto', label: 'Auto (Anthropic if key set, else Ollama / OpenAI-compatible)' }, { value: 'ollama', label: 'Ollama' }, { value: 'anthropic', label: 'Anthropic' }, { value: 'openai_compatible', label: 'OpenAI-compatible server' }, { value: 'none', label: 'Off (rule-based only)' }]

export const INTEGRATIONS: IntegrationDef[] = [
  {
    id: 'ai', name: 'AI models', description: 'Resume screening, job-description extraction, semantic matching and candidate sourcing. Ollama runs locally; Anthropic and OpenAI-compatible servers are hosted.', docs: 'docs/AI_MODELS.md',
    fields: [
      { key: 'AI_PROVIDER', label: 'Provider', kind: 'select', options: aiProviderOptions },
      { key: 'AI_BASE_URL', label: 'Server URL', kind: 'url', placeholder: 'http://127.0.0.1:11434', hint: 'Ollama (OLLAMA_BASE_URL) or an OpenAI-compatible base URL such as https://router.huggingface.co/v1.' },
      { key: 'AI_API_KEY', label: 'Server API key', kind: 'secret', hint: 'Bearer token for the server URL (Ollama ignores it).' },
      { key: 'ANTHROPIC_API_KEY', label: 'Anthropic API key', kind: 'secret' },
      { key: 'AI_MODEL', label: 'Chat model', kind: 'text', placeholder: 'qwen3:8b', hint: 'JD extraction, resume analysis, candidate evaluation, interview questions (OLLAMA_CHAT_MODEL).' },
      { key: 'AI_EMBED_MODEL', label: 'Embedding model', kind: 'text', placeholder: 'bge-m3', hint: 'Semantic matching and similar-candidate discovery (OLLAMA_EMBED_MODEL). Not available with Anthropic.' },
      { key: 'AI_LIGHT_MODEL', label: 'Light model', kind: 'text', placeholder: 'qwen2.5:1.5b', hint: 'Category suggestions and other lightweight classification (OLLAMA_LIGHT_MODEL).' },
      { key: 'AI_SCREENING', label: 'AI screening', kind: 'select', options: [{ value: 'auto', label: 'Auto' }, { value: 'off', label: 'Off' }] },
      { key: 'AI_TIMEOUT_MS', label: 'Call timeout (ms)', kind: 'number', hint: 'CPU-only Ollama needs several minutes per call. The worker lock window follows this value after a restart.', restart: true },
      { key: 'AI_CONTEXT_TOKENS', label: 'Context tokens', kind: 'number', hint: 'Ollama num_ctx; sizes the prompt budget for local models.' },
    ],
    check: checkAi,
  },
  {
    id: 'email', name: 'Email delivery', description: 'Candidate receipts, decisions, interview invitations, reminders and admin notifications through Resend.', docs: 'docs/RECRUITMENT_AUTOMATION.md',
    fields: [
      { key: 'EMAIL_PROVIDER', label: 'Provider', kind: 'select', options: [{ value: 'none', label: 'None (log only)' }, { value: 'resend', label: 'Resend' }] },
      { key: 'EMAIL_PROVIDER_API_KEY', label: 'Resend API key', kind: 'secret' },
      { key: 'EMAIL_FROM', label: 'From address', kind: 'text', placeholder: 'Dyau Talent <talent@yourdomain.com>', hint: 'The domain must be verified in Resend.' },
      { key: 'ADMIN_NOTIFY_EMAIL', label: 'Admin notifications to', kind: 'email', placeholder: 'recruitment@yourdomain.com' },
    ],
    check: checkEmail,
  },
  {
    id: 'google', name: 'Google Calendar & Meet', description: 'OAuth 2.0 web client; each interviewer then connects their own Google account to create events with Meet links.', docs: 'docs/RECRUITMENT_AUTOMATION.md',
    fields: [
      { key: 'GOOGLE_CLIENT_ID', label: 'OAuth client ID', kind: 'text', placeholder: '1234567890-abc.apps.googleusercontent.com' },
      { key: 'GOOGLE_CLIENT_SECRET', label: 'OAuth client secret', kind: 'secret' },
      { key: 'GOOGLE_REDIRECT_URI', label: 'Redirect URI', kind: 'url', hint: 'Must match the authorised redirect URI in Google Cloud. Leave empty to use the public origin + /api/admin/integrations/google/callback.' },
    ],
    check: checkGoogle,
  },
  {
    id: 'storage', name: 'Resume storage', description: 'Where CVs and uploaded job descriptions live. Files are private and stream through the authenticated API only.', docs: 'docs/RESUME_STORAGE.md', rebuild: 'storage',
    fields: [
      { key: 'RESUME_STORAGE_PROVIDER', label: 'Provider', kind: 'select', options: [{ value: 'local', label: 'Local directory' }, { value: 'db', label: 'PostgreSQL (BYTEA)' }, { value: 's3', label: 'S3-compatible bucket' }, { value: 'google_drive', label: 'Google Drive (Talent Data Bank)' }] },
      { key: 'RESUME_STORAGE_DIR', label: 'Local directory', kind: 'text', placeholder: 'storage/resumes' },
      { key: 'RESUME_STORAGE_BUCKET', label: 'Bucket', kind: 'text' },
      { key: 'RESUME_STORAGE_REGION', label: 'Region', kind: 'text', placeholder: 'ap-south-1' },
      { key: 'RESUME_STORAGE_ENDPOINT', label: 'Endpoint', kind: 'url', hint: 'For DigitalOcean Spaces, MinIO etc. Leave empty for AWS S3.' },
      { key: 'RESUME_STORAGE_ACCESS_KEY', label: 'Access key', kind: 'text' },
      { key: 'RESUME_STORAGE_SECRET_KEY', label: 'Secret key', kind: 'secret' },
      { key: 'RESUME_MAX_MB', label: 'Max CV size (MB)', kind: 'number' },
      { key: 'JD_MAX_MB', label: 'Max JD size (MB)', kind: 'number' },
    ],
    check: checkStorage,
  },
  {
    id: 'google_drive', name: 'Google Drive (Talent Data Bank)', description: 'The organisation Google account that holds candidate CVs when the storage provider is Google Drive. Uses the Google OAuth client above with the minimum drive.file scope: the app only sees folders and files it created. Files are staged in PostgreSQL and moved by a background job, so a Drive outage never loses a submission.', docs: 'docs/TALENT_DATA_BANK.md', rebuild: 'storage',
    fields: [
      { key: 'GOOGLE_DRIVE_FOLDER_ID', label: 'Existing root folder ID', kind: 'text', hint: 'Optional. Leave empty and the app creates "GCC Talent Data Bank" in the connected account. An existing folder requires connecting with extended access.' },
      { key: 'GOOGLE_SHARED_DRIVE_ID', label: 'Shared drive ID', kind: 'text', hint: 'Optional (Google Workspace). Store files on a shared drive instead of My Drive.' },
    ],
    check: checkDrive,
  },
  {
    id: 'sourcing_feed', name: 'Licensed candidate feed', description: 'Any provider you hold a licence with that implements the feed contract in docs/SOURCING.md. Appears as a source under Scraping.', docs: 'docs/SOURCING.md',
    fields: [
      { key: 'SOURCING_FEED_NAME', label: 'Provider name', kind: 'text', placeholder: 'e.g. Resdex export API' },
      { key: 'SOURCING_FEED_URL', label: 'Base URL', kind: 'url', placeholder: 'https://provider.example.com/v1' },
      { key: 'SOURCING_FEED_TOKEN', label: 'Access token', kind: 'secret' },
      { key: 'SOURCING_RETENTION_DAYS', label: 'Retention of external profiles (days)', kind: 'number', hint: 'Profiles that were not shortlisted are deleted after this many days.' },
    ],
    check: checkSource('licensed_feed'),
  },
  {
    id: 'linkedin', name: 'LinkedIn Talent Solutions', description: 'Partner-programme integration. Credentials alone do not grant candidate search: an approved API contract and adapter are required.', docs: 'docs/SOURCING.md',
    fields: [{ key: 'LINKEDIN_TALENT_CLIENT_ID', label: 'Client ID', kind: 'text' }, { key: 'LINKEDIN_TALENT_CLIENT_SECRET', label: 'Client secret', kind: 'secret' }],
    check: checkSource('linkedin'),
  },
  {
    id: 'naukri', name: 'Naukri Resdex / RMS', description: 'Requires a Resdex / RMS API licence from Info Edge and the API contract.', docs: 'docs/SOURCING.md',
    fields: [{ key: 'NAUKRI_API_KEY', label: 'API key', kind: 'secret' }],
    check: checkSource('naukri'),
  },
]

export const integrationById = (id: string) => INTEGRATIONS.find((i) => i.id === id)
export const MANAGED_KEYS = new Set(INTEGRATIONS.flatMap((i) => i.fields.map((f) => f.key)))
export const SECRET_KEYS = new Set(INTEGRATIONS.flatMap((i) => i.fields.filter((f) => f.kind === 'secret').map((f) => f.key)))
