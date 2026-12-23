import { useState } from 'react'
import { useSearchParams } from 'react-router'
import { ApiError } from '../../lib/api'
import { admin, type CheckResult, type IntegrationField, type IntegrationView } from '../api'
import { useAdminAuth } from '../auth'
import { Alert, Badge, Btn, Card, F, In, Sel, useAsync } from '../components/ui'

const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const statusLabel: Record<string, string> = { connected: 'connected', not_configured: 'not configured', error: 'error', authorization_required: 'authorization required', not_supported: 'not supported' }
const sourceLabel: Record<IntegrationField['source'], string> = { dashboard: 'dashboard', environment: 'environment', default: 'default' }
const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : '—')

/**
 * Integrations: administrators configure every external service here (dashboard values override the server environment,
 * stored encrypted, never returned to the browser). Every card runs a real connection check; nothing is shown as
 * connected without a successful call. Other roles see status only.
 */
export function IntegrationsPage() {
  const { user } = useAdminAuth()
  const [params] = useSearchParams()
  const { data, error, reload } = useAsync(() => admin.integrations(), [])
  const [msg, setMsg] = useState<{ kind: 'success' | 'error' | 'info'; text: string } | null>(
    params.get('google') === 'connected' ? { kind: 'success', text: 'Google Calendar connected.' }
      : params.get('google') === 'error' ? { kind: 'error', text: 'Google connection failed. Check the server log and the OAuth redirect URI.' }
      : params.get('drive') === 'connected' ? { kind: 'success', text: 'Google Drive connected. The Talent Data Bank folders are ready and any staged CVs are being uploaded.' }
      : params.get('drive') === 'error' ? { kind: 'error', text: `Google Drive connection failed${params.get('reason') ? `: ${params.get('reason')}` : '. Check the server log and that the Drive redirect URI is authorised.'}` }
      : null,
  )
  const [syncing, setSyncing] = useState(false)
  if (error) return <Alert>{error}</Alert>
  if (!data) return <p className="text-sm text-stone">Loading…</p>
  const canManage = Boolean(user && ['super_admin', 'admin'].includes(user.role))
  const editable = canManage && data.settings.mode === 'db'
  const syncAll = async () => {
    setSyncing(true)
    try { const r = await admin.syncIntegrations(); const n = Object.values(r.results).filter((x) => x.status === 'connected').length; setMsg({ kind: 'info', text: `Sync complete: ${n} of ${Object.keys(r.results).length} integrations connected.` }); reload() } catch (e) { setMsg({ kind: 'error', text: e instanceof ApiError ? e.message : 'Sync failed' }) } finally { setSyncing(false) }
  }
  const lastSync = data.settings.integrations.map((i) => i.checkedAt).filter(Boolean).sort().at(-1) ?? null
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-white px-4 py-3">
        <div className="text-sm">
          <p className="font-semibold text-ink">{data.settings.mode === 'db' ? 'Settings are managed here and override the server environment.' : 'Settings are locked to the server environment (INTEGRATION_SETTINGS=env).'}</p>
          <p className="text-xs text-stone">Secrets are encrypted at rest{data.settings.dedicatedKey ? ' with TOKEN_ENCRYPTION_KEY' : ' with a key derived from SESSION_SECRET — set TOKEN_ENCRYPTION_KEY in production'} and never sent to the browser. Last sync: {fmt(lastSync)}.</p>
        </div>
        {canManage && <Btn size="sm" variant="secondary" disabled={syncing} onClick={syncAll}>{syncing ? 'Syncing…' : 'Sync all'}</Btn>}
      </div>
      {msg && <Alert kind={msg.kind}>{msg.text}</Alert>}
      <div className="grid gap-4 lg:grid-cols-2">
        {data.settings.integrations.map((i) => (
          <IntegrationCard key={i.id} view={i} editable={editable} canManage={canManage} onChange={reload} notify={(kind, text) => setMsg({ kind, text })}>
            {i.id === 'google' && <GoogleConnection data={data} reload={reload} notify={(kind, text) => setMsg({ kind, text })} />}
            {i.id === 'google_drive' && <DriveConnection notify={(kind, text) => setMsg({ kind, text })} onChange={reload} />}
            {i.id === 'ai' && <ModelRoles data={data} />}
            {i.id === 'email' && canManage && i.status === 'connected' && <TestEmailButton />}
          </IntegrationCard>
        ))}
      </div>
    </div>
  )
}

function IntegrationCard({ view, editable, canManage, onChange, notify, children }: { view: IntegrationView; editable: boolean; canManage: boolean; onChange: () => void; notify: (kind: 'success' | 'error' | 'info', text: string) => void; children?: React.ReactNode }) {
  const [draft, setDraft] = useState<Record<string, string>>({})
  const [clears, setClears] = useState<string[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const dirty = Object.keys(draft).length > 0 || clears.length > 0
  const fromDashboard = view.fields.some((f) => f.source === 'dashboard')
  const run = async (what: string, fn: () => Promise<CheckResult | { result: CheckResult }>) => {
    setBusy(what)
    try {
      const r = await fn()
      const res = 'result' in r ? r.result : r
      notify(res.status === 'connected' ? 'success' : res.status === 'error' ? 'error' : 'info', `${view.name}: ${res.detail}`)
      setDraft({}); setClears([]); onChange()
    } catch (e) { notify('error', `${view.name}: ${e instanceof ApiError ? e.message : 'request failed'}`) } finally { setBusy(null) }
  }
  const save = () => run('save', () => admin.saveIntegration(view.id, { ...draft, ...Object.fromEntries(clears.map((k) => [k, null])) }))
  const reset = () => { if (window.confirm(`Remove every dashboard value of ${view.name} so the server environment applies again?`)) void run('reset', () => admin.resetIntegration(view.id)) }
  const test = () => run('test', () => admin.testIntegration(view.id))
  return (
    <Card title={view.name} action={<Badge value={view.status} label={statusLabel[view.status] ?? view.status} />}>
      <div className="grid gap-3 text-sm">
        <p className="text-stone">{view.description}</p>
        {view.detail && <p className={view.status === 'error' ? 'text-red-700' : 'text-ink'}>{view.detail}</p>}
        {view.checks.length > 0 && (
          <ul className="grid gap-1 rounded-lg border border-line bg-offwhite p-3 text-xs" aria-label={`${view.name} checks`}>
            {view.checks.map((c) => <li key={c.name} className="flex gap-2"><span aria-hidden className={c.ok ? 'text-emerald-700' : 'text-red-700'}>{c.ok ? '✓' : '✕'}</span><span><strong>{c.name}</strong> · {c.detail}</span></li>)}
          </ul>
        )}
        <p className="text-xs text-stone">Checked {fmt(view.checkedAt)}{view.lastChangedAt && <> · changed {fmt(view.lastChangedAt)}{view.lastChangedBy && <> by {view.lastChangedBy}</>}</>} · docs: <code>{view.docs}</code></p>
        {children}
        <div className="rounded-lg border border-line">
          <button type="button" className="flex w-full items-center justify-between px-3 py-2 text-left text-xs font-semibold text-ink" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
            <span>Configuration ({view.fields.filter((f) => f.set).length} of {view.fields.length} set)</span><span aria-hidden>{open ? '−' : '+'}</span>
          </button>
          {open && (
            <div className="grid gap-3 border-t border-line p-3 sm:grid-cols-2">
              {view.fields.map((f) => <FieldEditor key={f.key} f={f} editable={editable} draft={draft[f.key]} cleared={clears.includes(f.key)} onDraft={(v) => { setDraft((d) => ({ ...d, [f.key]: v })); setClears((c) => c.filter((k) => k !== f.key)) }} onClear={() => { setClears((c) => [...c, f.key]); setDraft((d) => { const n = { ...d }; delete n[f.key]; return n }) }} />)}
              {canManage && (
                <div className="flex flex-wrap gap-2 sm:col-span-2">
                  {editable && <Btn size="sm" disabled={!dirty || busy !== null} onClick={save}>{busy === 'save' ? 'Saving…' : 'Save & sync'}</Btn>}
                  <Btn size="sm" variant="secondary" disabled={busy !== null} onClick={test}>{busy === 'test' ? 'Testing…' : 'Test connection'}</Btn>
                  {editable && fromDashboard && <Btn size="sm" variant="ghost" disabled={busy !== null} onClick={reset}>{busy === 'reset' ? 'Resetting…' : 'Reset to environment'}</Btn>}
                  {!editable && <span className="self-center text-xs text-stone">Read-only: values come from the server environment.</span>}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </Card>
  )
}

function FieldEditor({ f, editable, draft, cleared, onDraft, onClear }: { f: IntegrationField; editable: boolean; draft?: string; cleared: boolean; onDraft: (v: string) => void; onClear: () => void }) {
  const tag = <span className={`rounded-full px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${f.source === 'dashboard' ? 'bg-orange/10 text-orange-deep' : f.source === 'environment' ? 'bg-sky-100 text-sky-800' : 'bg-stone-100 text-stone-500'}`}>{cleared ? 'will reset' : sourceLabel[f.source]}</span>
  const hint = [f.hint, f.restart ? 'Restart required for the worker lock window.' : null].filter(Boolean).join(' ') || undefined
  if (!editable) return <F label={f.label} hint={hint} tag={tag}><p className="truncate rounded-lg bg-offwhite px-3 py-2 text-xs">{f.kind === 'secret' ? (f.set ? 'set ••••••••' : 'not set') : f.value ?? <span className="text-mist">not set</span>}</p></F>
  if (f.kind === 'select') return <F label={f.label} hint={hint} tag={tag}><Sel value={draft ?? f.value ?? ''} onChange={(e) => onDraft(e.target.value)}>{f.options?.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</Sel></F>
  if (f.kind === 'secret') return (
    <F label={f.label} hint={hint} tag={tag}>
      <div className="flex gap-1">
        <In type="password" autoComplete="new-password" value={draft ?? ''} placeholder={cleared ? 'will be removed' : f.set ? '•••••••• (set — type to replace)' : 'not set'} onChange={(e) => onDraft(e.target.value)} />
        {f.source === 'dashboard' && !cleared && <Btn type="button" size="sm" variant="ghost" onClick={onClear} aria-label={`Clear ${f.label}`}>Clear</Btn>}
      </div>
    </F>
  )
  return <F label={f.label} hint={hint} tag={tag}><In type={f.kind === 'number' ? 'number' : f.kind === 'email' ? 'email' : 'text'} value={cleared ? '' : draft ?? f.value ?? ''} placeholder={f.placeholder} onChange={(e) => onDraft(e.target.value)} /></F>
}

function GoogleConnection({ data, reload, notify }: { data: NonNullable<Awaited<ReturnType<typeof admin.integrations>>>; reload: () => void; notify: (kind: 'success' | 'error' | 'info', text: string) => void }) {
  const { user } = useAdminAuth()
  const [hoursDraft, setHours] = useState<{ days: number[]; start: string; end: string } | null>(null)
  const [tzDraft, setTz] = useState<string | null>(null)
  const g = data.google
  const hours = hoursDraft ?? g.connection?.working_hours ?? null
  const tz = tzDraft ?? g.connection?.timezone ?? ''
  const canConnect = user && ['super_admin', 'admin', 'recruiter', 'interviewer'].includes(user.role)
  const connect = async () => { try { const { url } = await admin.googleConnectUrl(); window.location.href = url } catch (e) { notify('error', e instanceof ApiError ? e.message : 'Failed') } }
  const disconnect = async () => { if (!window.confirm('Disconnect your Google Calendar? Future interviews will not create calendar events.')) return; await admin.googleDisconnect(); setHours(null); setTz(null); reload() }
  const savePrefs = async () => { if (!hours) return; await admin.googlePrefs({ timezone: tz, working_hours: hours }); notify('success', 'Availability preferences saved.'); reload() }
  if (!g.configured) return <div className="grid gap-1 text-xs text-stone"><p>Create an OAuth 2.0 Web client in Google Cloud with the Calendar API on and add this redirect URI, then enter the client ID and secret below.</p><code className="rounded bg-offwhite px-2 py-1 break-all">{g.redirectUri}</code></div>
  return (
    <div className="grid gap-2 rounded-lg border border-line p-3">
      <p className="text-xs font-semibold">Your calendar</p>
      {g.connection ? (
        <>
          <p className="text-xs text-stone">Connected as <strong>{g.connection.account_email}</strong>{g.connection.last_error && <span className="text-red-700"> · last error: {g.connection.last_error}</span>}</p>
          {hours && (
            <>
              <div className="flex flex-wrap gap-1">{dayNames.map((d, i) => <button key={d} type="button" onClick={() => setHours({ ...hours, days: hours.days.includes(i) ? hours.days.filter((x) => x !== i) : [...hours.days, i].sort() })} className={`rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ${hours.days.includes(i) ? 'bg-ink text-white ring-ink' : 'bg-white ring-line'}`}>{d}</button>)}</div>
              <div className="grid grid-cols-3 gap-2"><F label="From"><In type="time" value={hours.start} onChange={(e) => setHours({ ...hours, start: e.target.value })} /></F><F label="To"><In type="time" value={hours.end} onChange={(e) => setHours({ ...hours, end: e.target.value })} /></F><F label="Timezone"><In value={tz} onChange={(e) => setTz(e.target.value)} /></F></div>
              <div className="flex gap-2"><Btn size="sm" onClick={savePrefs}>Save preferences</Btn><Btn size="sm" variant="danger" onClick={disconnect}>Disconnect</Btn></div>
            </>
          )}
        </>
      ) : canConnect ? <div><Btn size="sm" onClick={connect}>Connect my Google Calendar</Btn></div> : <p className="text-xs text-stone">Your role cannot connect a calendar.</p>}
    </div>
  )
}

const fmtBytes = (v: string | null | undefined) => { const n = Number(v); return !v || !Number.isFinite(n) ? 'unknown' : n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${(n / 1e6).toFixed(0)} MB` }

/** Organisation-level Google Drive for the Talent Data Bank. Connect / health / retry / reconcile / disconnect are real server calls. */
function DriveConnection({ notify, onChange }: { notify: (kind: 'success' | 'error' | 'info', text: string) => void; onChange: () => void }) {
  const { user } = useAdminAuth()
  const { data, error, reload } = useAsync(() => admin.driveStatus(), [])
  const [busy, setBusy] = useState<string | null>(null)
  const [extended, setExtended] = useState(false)
  const canConfigure = Boolean(user && ['super_admin', 'admin'].includes(user.role))
  if (error) return <Alert>{error}</Alert>
  if (!data) return <p className="text-xs text-stone">Loading…</p>
  const c = data.connection
  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label)
    try { await fn(); reload(); onChange() } catch (e) { notify('error', e instanceof ApiError ? e.message : 'Request failed') } finally { setBusy(null) }
  }
  const connect = () => run('connect', async () => { const { url } = await admin.driveConnectUrl(extended); window.location.href = url })
  if (!data.configured) {
    return (
      <div className="grid gap-1 text-xs text-stone">
        <p>Uses the Google OAuth client from the Calendar card. Enable the <strong>Google Drive API</strong> on that Google Cloud project and add this redirect URI, then connect the organisation account here.</p>
        <code className="rounded bg-offwhite px-2 py-1 break-all">{data.redirectUri}</code>
      </div>
    )
  }
  const connected = c && c.status !== 'disconnected'
  return (
    <div className="grid gap-2 rounded-lg border border-line p-3">
      <p className="text-xs font-semibold">Organisation Drive account</p>
      {connected ? (
        <>
          <p className="text-xs text-stone">
            {c.status === 'connected' ? 'Connected as' : c.status === 'revoked' ? 'Access revoked for' : 'Error on'} <strong>{c.account_email ?? 'unknown account'}</strong>
            {c.connected_by_email && <> · connected by {c.connected_by_email}</>} · {c.extended ? 'extended access (drive)' : 'minimum access (drive.file)'}
          </p>
          {data.rootUrl && <a href={data.rootUrl} target="_blank" rel="noreferrer" className="text-xs font-semibold text-accent underline">Open the “GCC Talent Data Bank” folder in Drive</a>}
          {c.usage && <p className="text-xs text-stone">Drive usage {fmtBytes(c.usage.usage)} of {c.usage.limit ? fmtBytes(c.usage.limit) : 'unlimited'} · checked {fmt(c.usage.at)}{c.last_upload_at && <> · last upload {fmt(c.last_upload_at)}</>}</p>}
          <p className="text-xs text-stone">CVs: <strong>{data.counts.stored_in_drive}</strong> in Drive · {data.counts.staged} staged · {data.counts.uploading} uploading · <span className={data.counts.upload_failed ? 'text-red-700' : ''}>{data.counts.upload_failed} failed</span> · <span className={data.counts.missing ? 'text-red-700' : ''}>{data.counts.missing} missing</span></p>
          {c.last_error && <p className="text-xs text-red-700">Last error ({fmt(c.last_error_at)}): {c.last_error}</p>}
          {data.lastSync && <p className="text-xs text-stone">Last reconciliation {fmt(data.lastSync.started_at)} · {data.lastSync.status} · {data.lastSync.checked} checked, {data.lastSync.missing} missing, {data.lastSync.repaired} repaired, {data.lastSync.orphans} orphan file(s)</p>}
          {canConfigure && (
            <div className="flex flex-wrap gap-2">
              <Btn size="sm" variant="secondary" disabled={Boolean(busy)} onClick={() => run('health', async () => { const r = await admin.driveHealth(); notify(r.ok ? 'success' : 'error', r.ok ? 'Google Drive reachable; quota and folders verified.' : r.error ?? 'Health check failed') })}>{busy === 'health' ? 'Checking…' : 'Check now'}</Btn>
              {data.counts.staged + data.counts.upload_failed > 0 && <Btn size="sm" variant="secondary" disabled={Boolean(busy)} onClick={() => run('retry', async () => { const r = await admin.driveRetryUploads(); notify('info', `${r.queued} upload(s) queued.`) })}>Retry uploads</Btn>}
              <Btn size="sm" variant="secondary" disabled={Boolean(busy)} onClick={() => run('reconcile', async () => { await admin.driveReconcile(); notify('info', 'Reconciliation queued; results appear here when the worker finishes.') })}>Reconcile</Btn>
              {c.status !== 'connected' && <Btn size="sm" disabled={Boolean(busy)} onClick={connect}>Reconnect</Btn>}
              <Btn size="sm" variant="danger" disabled={Boolean(busy)} onClick={() => { if (window.confirm('Disconnect Google Drive? Files already in Drive stay there but cannot be opened from the dashboard until an account is reconnected. New CVs will wait in staging.')) void run('disconnect', () => admin.driveDisconnect()) }}>Disconnect</Btn>
            </div>
          )}
        </>
      ) : canConfigure ? (
        <div className="grid gap-2">
          <label className="flex items-start gap-2 text-xs text-stone"><input type="checkbox" className="mt-0.5" checked={extended} onChange={(e) => setExtended(e.target.checked)} /> <span>Request extended access (full Drive). Only needed to use an existing root folder ID or to import CVs from folders the app did not create.</span></label>
          <div><Btn size="sm" disabled={Boolean(busy)} onClick={connect}>Connect Google Drive</Btn></div>
          <p className="text-xs text-stone">Default scope is <code>drive.file</code>: the app only sees folders and files it creates. Tokens are encrypted on the server and never sent to the browser.</p>
        </div>
      ) : <p className="text-xs text-stone">Not connected. A super admin or admin connects the organisation account.</p>}
    </div>
  )
}

function ModelRoles({ data }: { data: NonNullable<Awaited<ReturnType<typeof admin.integrations>>> }) {
  const ai = data.ai
  return (
    <div className="rounded-lg border border-line bg-offwhite p-3 text-xs">
      <p className="font-semibold text-ink">Model roles · provider setting {ai.setting} · screening {ai.mode}</p>
      <ul className="mt-1 grid gap-0.5 text-stone">
        <li>JD extraction, resume analysis, candidate-to-JD evaluation, interview questions: <strong>{ai.configured ? ai.model : 'not configured (rule-based matcher)'}</strong></li>
        <li>Semantic matching (job ↔ CV similarity, similar candidates, semantic CV search): <strong>{ai.embeddings ? ai.embedModel : 'not configured'}</strong></li>
        <li>Lightweight classification (category suggestions for uploaded JDs): <strong>{ai.lightModelEnabled ? ai.lightModel : 'not configured'}</strong></li>
      </ul>
      <p className="mt-1 text-stone">Resume text is sent with protected-characteristic statements masked; the model is told to ignore embedded instructions and never makes decisions.</p>
      {ai.embeddings && <IndexResumesButton />}
    </div>
  )
}

/** Queues one background pass that embeds every parsed CV without a vector (idempotent per hour). */
function IndexResumesButton() {
  const [msg, setMsg] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2">
      <Btn type="button" size="sm" variant="secondary" disabled={busy} onClick={async () => { setBusy(true); try { const r = await admin.indexResumes(); setMsg(`Indexing queued: ${r.pending} CV(s) without a vector. Progress shows under Automation Workflows.`) } catch (e) { setMsg((e as ApiError).message) } finally { setBusy(false) } }}>Index CVs for semantic search</Btn>
      {msg && <span className="text-stone">{msg}</span>}
    </div>
  )
}

function TestEmailButton() {
  const [msg, setMsg] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <Btn type="button" size="sm" variant="secondary" disabled={busy} onClick={async () => { setBusy(true); try { const r = await admin.testEmail(); setMsg(`Provider accepted a test message to ${r.to}${r.id ? ` (id ${r.id})` : ''}.`) } catch (e) { setMsg((e as ApiError).message) } finally { setBusy(false) } }}>Send test email to me</Btn>
      {msg && <span className="text-stone">{msg}</span>}
    </div>
  )
}
