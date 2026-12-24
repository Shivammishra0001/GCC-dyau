import { ArrowLeft, FolderInput, Upload, XCircle } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { Link, useParams } from 'react-router'
import { ApiError } from '../../../lib/api'
import { admin, fmtBytes, fmtDate, type ImportBatch } from '../../api'
import { useAdminAuth } from '../../auth'
import { Alert, Badge, Btn, Card, F, In, Sel, Table, Td, useAsync, useAutoReload } from '../../components/ui'
import { useFeature } from '../../features'
import { CandidateLink } from './talentShared'

/**
 * Bulk import. Two sources: files from this computer (with an optional CSV of metadata keyed by filename) or an
 * authorised Google Drive folder. Each file is processed by the queue through the normal intake, so imported
 * candidates look exactly like website submissions (with provenance "import" and the stated lawful basis).
 */
export function TalentImportsPage() {
  const { id } = useParams()
  if (id) return <ImportDetail id={id} />
  return <ImportList />
}

function ImportList() {
  const { user } = useAdminAuth()
  const canManage = Boolean(user && ['super_admin', 'admin', 'recruiter'].includes(user.role))
  const { data, error, reload } = useAsync(() => admin.talentImports(), [])
  const active = Boolean(data?.items.some((b) => ['queued', 'running'].includes(b.status)))
  useAutoReload(reload, active, 5_000)
  const [flash, setFlash] = useState<{ kind: 'success' | 'error'; text: string } | null>(null)
  return (
    <div className="grid gap-4">
      <div>
        <h2 className="font-display text-2xl text-ink">Bulk import</h2>
        <p className="text-sm text-stone">Load existing CVs into the Talent Data Bank. Identity comes from the CV or your CSV — never guessed. State the lawful basis for every import; it is stored with each record.</p>
      </div>
      {flash && <Alert kind={flash.kind}>{flash.text}</Alert>}
      {error && <Alert>{error}</Alert>}
      {canManage && <div className="grid gap-4 lg:grid-cols-2"><LocalImportForm onStarted={(bid) => { setFlash({ kind: 'success', text: `Import started (${bid.slice(0, 8)}…). Files are processed in the background.` }); reload() }} /><DriveImportForm onStarted={(bid) => { setFlash({ kind: 'success', text: `Drive import started (${bid.slice(0, 8)}…).` }); reload() }} /></div>}
      <Card title="Import history">
        <Table head={['Import', 'Kind', 'Status', 'Progress', 'Imported / duplicates / failed', 'Started by', 'Started', '']} empty="No imports yet.">
          {(data?.items ?? []).map((b) => (
            <tr key={b.id} className="border-t border-line">
              <Td><Link className="font-semibold hover:underline" to={`/admin/talent/imports/${b.id}`}>{b.name}</Link><div className="text-[11px] text-stone">{b.options.consentBasis}</div></Td>
              <Td>{b.kind.replace(/_/g, ' ')}</Td>
              <Td><Badge value={b.status} /></Td>
              <Td><Progress b={b} /></Td>
              <Td>{b.succeeded} / {b.duplicates} / {b.failed}</Td>
              <Td>{b.created_by_name ?? '—'}</Td>
              <Td>{fmtDate(b.created_at, true)}</Td>
              <Td>{['queued', 'running'].includes(b.status) && canManage && <Btn size="sm" variant="ghost" title="Cancel remaining files" onClick={() => admin.talentCancelImport(b.id).then(reload).catch((e: Error) => setFlash({ kind: 'error', text: e.message }))}><XCircle className="size-3.5" /></Btn>}</Td>
            </tr>
          ))}
        </Table>
      </Card>
    </div>
  )
}

function Progress({ b }: { b: ImportBatch }) {
  const pct = b.total ? Math.round((b.processed / b.total) * 100) : 0
  return <div className="w-32"><div className="h-1.5 w-full rounded bg-line"><div className="h-1.5 rounded bg-ink" style={{ width: `${pct}%` }} /></div><div className="mt-0.5 text-[11px] text-stone">{b.processed} of {b.total}</div></div>
}

function OptionsFields({ o, set }: { o: typeof defaultOptions; set: (k: string, v: string) => void }) {
  const pools = useAsync(() => admin.talentPools(), [])
  const attribution = useFeature('attribution')
  const recruiters = useAsync(() => (attribution ? admin.talentFilterOptions() : Promise.resolve(null)), [attribution])
  return (
    <>
      <F label="Lawful basis / consent note" hint="required — stored on every imported record"><In required minLength={5} value={o.consentBasis} onChange={(e) => set('consentBasis', e.target.value)} placeholder="e.g. Candidates registered with us before 2026 under our privacy notice" /></F>
      <div className="grid gap-3 sm:grid-cols-2">
        <F label="Import name"><In value={o.name} onChange={(e) => set('name', e.target.value)} placeholder="optional" /></F>
        <F label="Source label"><In value={o.source} onChange={(e) => set('source', e.target.value)} placeholder="import" /></F>
        <F label="Tags" hint="comma separated"><In value={o.tags} onChange={(e) => set('tags', e.target.value)} placeholder="legacy-db, 2025" /></F>
        <F label="Add to pool"><Sel value={o.poolId} onChange={(e) => set('poolId', e.target.value)}><option value="">None</option>{pools.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Sel></F>
        {attribution && <F label="Credit sourcing to" hint="new candidates only — existing records keep their original credit"><Sel value={o.sourcedBy} onChange={(e) => set('sourcedBy', e.target.value)}><option value="">No recruiter credit</option>{recruiters.data?.recruiters.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</Sel></F>}
      </div>
      <F label="If the same person already has this exact file"><Sel value={o.onExactDuplicate} onChange={(e) => set('onExactDuplicate', e.target.value)}><option value="skip">Skip it (mark as duplicate)</option><option value="record">Record the import anyway</option></Sel></F>
    </>
  )
}
const defaultOptions = { name: '', consentBasis: '', source: 'import', tags: '', poolId: '', onExactDuplicate: 'skip' as const, sourcedBy: '' }

function LocalImportForm({ onStarted }: { onStarted: (id: string) => void }) {
  const [o, setO] = useState<typeof defaultOptions>(defaultOptions)
  const [files, setFiles] = useState<File[]>([])
  const [csv, setCsv] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const set = (k: string, v: string) => setO((x) => ({ ...x, [k]: v }))
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setErr(null)
    if (!files.length && !csv) return setErr('Choose CV files and/or a CSV file.')
    const fd = new FormData()
    for (const f of files) fd.append('files', f, f.name)
    if (csv) fd.append('csv', csv, csv.name)
    for (const [k, v] of Object.entries(o)) if (v) fd.set(k, v)
    setBusy(true)
    try { const { id } = await admin.talentImportLocal(fd); setFiles([]); setCsv(null); setO(defaultOptions); onStarted(id) } catch (x) { setErr(x instanceof ApiError ? x.message : String(x)) } finally { setBusy(false) }
  }
  const total = files.reduce((s, f) => s + f.size, 0)
  return (
    <Card title={<span className="inline-flex items-center gap-2"><Upload className="size-4" /> From this computer</span>}>
      <form onSubmit={submit} className="grid gap-3">
        {err && <Alert>{err}</Alert>}
        <F label="CV files" hint="PDF, DOC or DOCX · up to 200 files per import"><input type="file" multiple accept=".pdf,.doc,.docx" onChange={(e) => setFiles(Array.from(e.target.files ?? []))} className="block w-full text-sm" />{files.length > 0 && <p className="mt-1 text-xs text-stone">{files.length} file{files.length === 1 ? '' : 's'} · {fmtBytes(total)}</p>}</F>
        <F label="Metadata CSV (optional)" hint="columns: filename, email, name, phone, location, designation, company, experience, skills, notice, tags, notes — rows without a file create metadata-only records"><input type="file" accept=".csv,text/csv" onChange={(e) => setCsv(e.target.files?.[0] ?? null)} className="block w-full text-sm" /></F>
        <OptionsFields o={o} set={set} />
        <div className="flex justify-end"><Btn type="submit" disabled={busy}>{busy ? 'Uploading…' : 'Start import'}</Btn></div>
      </form>
    </Card>
  )
}

function DriveImportForm({ onStarted }: { onStarted: (id: string) => void }) {
  const [o, setO] = useState<typeof defaultOptions>(defaultOptions)
  const [folderId, setFolderId] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const drive = useAsync(() => admin.driveStatus(), [])
  const connected = drive.data?.connection?.status === 'connected'
  const set = (k: string, v: string) => setO((x) => ({ ...x, [k]: v }))
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setErr(null); setBusy(true)
    const id = folderId.trim().match(/folders\/([A-Za-z0-9_-]+)/)?.[1] ?? folderId.trim()
    try { const r = await admin.talentImportDrive({ folderId: id, consentBasis: o.consentBasis, name: o.name || undefined, source: o.source || undefined, tags: o.tags.split(',').map((t) => t.trim()).filter(Boolean), poolId: o.poolId || undefined, onExactDuplicate: o.onExactDuplicate, sourcedBy: o.sourcedBy || undefined }); setFolderId(''); setO(defaultOptions); onStarted(r.id) } catch (x) { setErr(x instanceof ApiError ? x.message : String(x)) } finally { setBusy(false) }
  }
  return (
    <Card title={<span className="inline-flex items-center gap-2"><FolderInput className="size-4" /> From an authorised Google Drive folder</span>}>
      {!connected ? <p className="text-sm text-stone">Google Drive is not connected{drive.data?.connection?.status ? ` (${drive.data.connection.status})` : ''}. Connect it under <Link className="underline" to="/admin/integrations">Integrations</Link> first. With the minimum scope the connected account can only read folders that were shared with this app; grant “extended access” to read any folder the account can see.</p> : (
        <form onSubmit={submit} className="grid gap-3">
          {err && <Alert>{err}</Alert>}
          <F label="Folder link or ID" hint={`connected as ${drive.data?.connection?.account_email ?? 'Google account'}`}><In required value={folderId} onChange={(e) => setFolderId(e.target.value)} placeholder="https://drive.google.com/drive/folders/…" /></F>
          <OptionsFields o={o} set={set} />
          <div className="flex justify-end"><Btn type="submit" disabled={busy}>{busy ? 'Listing files…' : 'Start import'}</Btn></div>
        </form>
      )}
    </Card>
  )
}

function ImportDetail({ id }: { id: string }) {
  const { data, error, reload } = useAsync(() => admin.talentImport(id), [id])
  useAutoReload(reload, Boolean(data && ['queued', 'running'].includes(data.status)), 4_000)
  const [filter, setFilter] = useState('')
  if (error) return <Alert>{error}</Alert>
  if (!data) return <p className="text-sm text-stone">Loading…</p>
  const items = filter ? data.items.filter((i) => i.status === filter) : data.items
  return (
    <div className="grid gap-4">
      <Link to="/admin/talent/imports" className="inline-flex items-center gap-1 text-xs text-stone hover:text-ink"><ArrowLeft className="size-3.5" /> Imports</Link>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="font-display text-2xl text-ink">{data.name}</h2>
          <p className="text-sm text-stone">{data.kind.replace(/_/g, ' ')} · started {fmtDate(data.created_at, true)} by {data.created_by_name ?? '—'}{data.finished_at ? ` · finished ${fmtDate(data.finished_at, true)}` : ''}</p>
          <p className="text-xs text-stone">Lawful basis: {data.options.consentBasis}</p>
        </div>
        <div className="flex items-center gap-3"><Badge value={data.status} /><Progress b={data} /></div>
      </div>
      <Card title={`${items.length} file${items.length === 1 ? '' : 's'}`} action={<Sel aria-label="Filter items" value={filter} onChange={(e) => setFilter(e.target.value)} className="!w-auto !py-1 text-xs"><option value="">All</option>{['queued', 'processing', 'succeeded', 'duplicate', 'failed', 'cancelled'].map((s) => <option key={s} value={s}>{s}</option>)}</Sel>}>
        <Table head={['File', 'Size', 'Status', 'Candidate', 'Detail', 'Updated']} empty="No files in this import.">
          {items.map((i) => (
            <tr key={i.id} className="border-t border-line">
              <Td><span className="max-w-64 truncate" title={i.filename}>{i.filename}</span>{Object.keys(i.metadata ?? {}).length > 0 && <div className="text-[11px] text-stone">CSV: {Object.entries(i.metadata).filter(([k]) => k !== 'filename').map(([k, v]) => `${k}=${v}`).join(' · ').slice(0, 120)}</div>}</Td>
              <Td>{i.size_bytes ? fmtBytes(i.size_bytes) : '—'}</Td>
              <Td><Badge value={i.status} /></Td>
              <Td>{i.candidate_id && i.full_name ? <CandidateLink id={i.candidate_id} name={i.full_name} reference={i.candidate_reference} /> : '—'}</Td>
              <Td><span className={i.status === 'failed' ? 'text-red-700' : 'text-stone'}>{i.error ?? ''}</span></Td>
              <Td>{fmtDate(i.updated_at, true)}</Td>
            </tr>
          ))}
        </Table>
      </Card>
    </div>
  )
}
