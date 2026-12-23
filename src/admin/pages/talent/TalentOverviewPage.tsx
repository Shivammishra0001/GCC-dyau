import { Inbox, RefreshCw, Search } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'
import { admin, fmtDate, type TalentOverview } from '../../api'
import { Alert, Badge, Btn, Card, Pager, Sel, Stat, Table, Td, useAsync, useAutoReload } from '../../components/ui'
import { CandidateLink, fmtYears, StageDots } from './talentShared'

/**
 * Talent Data Bank — overview. Every figure is a database count; the capability strip shows what the server can
 * actually do right now (AI, OCR, virus scan, embeddings, Drive, worker) so nobody assumes a stage ran when it did not.
 */
export function TalentOverviewPage() {
  const { data, error, reload } = useAsync(() => admin.talentOverview(), [])
  useAutoReload(reload, true, 15_000)
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-display text-2xl text-ink">Talent Data Bank</h2>
          <p className="text-sm text-stone">Central candidate database fed by the Submit Your CV portal, job applications and imports.</p>
        </div>
        <div className="flex gap-2">
          <Btn variant="secondary" size="sm" onClick={reload}><RefreshCw className="size-3.5" /> Refresh</Btn>
          <Link to="/admin/talent/candidates" className="inline-flex items-center gap-1 rounded-lg bg-ink px-3 py-1.5 text-xs font-semibold text-white hover:bg-charcoal-2"><Search className="size-3.5" /> Search candidates</Link>
        </div>
      </div>
      {error && <Alert>{error}</Alert>}
      {data && <Metrics o={data} />}
      {data && <Capabilities c={data.capabilities} />}
      <Inbox_ />
      {data && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card title="Top skills in the bank">
            <ul className="flex flex-wrap gap-1.5">{data.topSkills.length === 0 && <li className="text-sm text-stone">No skills indexed yet.</li>}{data.topSkills.map((s) => <li key={s.skill}><Link to={`/admin/talent/candidates?skills=${encodeURIComponent(s.skill)}`} className="inline-flex items-center gap-1 rounded-full bg-offwhite px-2.5 py-1 text-xs ring-1 ring-line hover:ring-ink">{s.skill} <span className="text-stone">{s.count}</span></Link></li>)}</ul>
          </Card>
          <Card title="Top locations">
            <ul className="flex flex-wrap gap-1.5">{data.topLocations.length === 0 && <li className="text-sm text-stone">No locations yet.</li>}{data.topLocations.map((l) => <li key={l.location}><Link to={`/admin/talent/candidates?location=${encodeURIComponent(l.location)}`} className="inline-flex items-center gap-1 rounded-full bg-offwhite px-2.5 py-1 text-xs ring-1 ring-line hover:ring-ink">{l.location} <span className="text-stone">{l.count}</span></Link></li>)}</ul>
          </Card>
        </div>
      )}
    </div>
  )
}

function Metrics({ o }: { o: TalentOverview }) {
  const t = o.totals
  const st = o.storage
  const stored = st.stored ?? 0
  const pendingStore = (st.staged ?? 0) + (st.upload_failed ?? 0)
  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-8">
      <Stat label="Active candidates" value={t.active ?? 0} hint={`${t.archived ?? 0} archived`} />
      <Stat label="New this week" value={t.new_7d ?? 0} hint={`${t.new_30d ?? 0} in 30 days`} />
      <Stat label="Processed" value={t.processed ?? 0} hint={`${t.processing ?? 0} in progress`} />
      <Stat label="Needs review" value={t.needs_review ?? 0} hint={`${t.failed ?? 0} failed`} />
      <Stat label="With CV" value={t.with_resume ?? 0} hint={`${stored} stored · ${pendingStore} pending`} />
      <Stat label="Submissions today" value={o.submissions.today ?? 0} hint={`${o.submissions.week ?? 0} this week · ${o.submissions.in_progress ?? 0} in progress`} />
      <Stat label="Shortlisted" value={o.byStatus.shortlisted ?? 0} hint={`${o.byStatus.submitted_to_client ?? 0} with clients`} />
      <Stat label="Possible duplicates" value={o.duplicatesPending} hint="awaiting a decision" />
    </div>
  )
}

function Capabilities({ c }: { c: TalentOverview['capabilities'] }) {
  const item = (label: string, ok: boolean, detail: string) => (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-white px-2.5 py-1 text-xs ring-1 ring-line">
      <span aria-hidden className={`size-2 rounded-full ${ok ? 'bg-emerald-500' : 'bg-stone-300'}`} />{label}<span className="text-stone">· {detail}</span>
    </span>
  )
  return (
    <div className="flex flex-wrap items-center gap-2" aria-label="Processing capabilities">
      {item('AI extraction', c.ai.configured, c.ai.configured ? `${c.ai.label} · ${c.ai.model}` : 'not configured — heuristic parsing only')}
      {item('OCR', c.ocr.configured, c.ocr.configured ? c.ocr.model ?? '' : 'scanned PDFs flagged for review')}
      {item('Virus scan', c.scanner.configured, c.scanner.configured ? 'ClamAV' : 'skipped')}
      {item('Semantic search', c.embeddings.configured, c.embeddings.configured ? c.embeddings.model ?? '' : 'keyword only')}
      {item('Storage', c.storage.provider !== 'google_drive' || c.storage.drive?.status === 'connected', c.storage.provider === 'google_drive' ? `Google Drive · ${c.storage.drive?.status ?? 'not connected'}${c.storage.drive?.account ? ` · ${c.storage.drive.account}` : ''}` : c.storage.provider)}
      {item('Background worker', c.worker, c.worker ? 'running in this process' : 'disabled — nothing will process')}
      <Link to="/admin/integrations" className="text-xs underline">Integrations</Link>
    </div>
  )
}

function Inbox_() {
  const [page, setPage] = useState(1)
  const [status, setStatus] = useState('')
  const [kind, setKind] = useState('')
  const { data, error, reload } = useAsync(() => admin.talentSubmissions({ page, status: status || undefined, kind: kind || undefined }), [page, status, kind])
  useAutoReload(reload, true, 10_000)
  return (
    <Card title={<span className="inline-flex items-center gap-2"><Inbox className="size-4" /> Live inbox</span>} action={
      <div className="flex gap-2">
        <Sel aria-label="Filter by status" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1) }} className="!w-auto !py-1 text-xs"><option value="">All statuses</option>{['accepted', 'processing', 'processed', 'needs_review', 'failed'].map((s) => <option key={s} value={s}>{s.replace(/_/g, ' ')}</option>)}</Sel>
        <Sel aria-label="Filter by kind" value={kind} onChange={(e) => { setKind(e.target.value); setPage(1) }} className="!w-auto !py-1 text-xs"><option value="">All sources</option>{['resume', 'application', 'update', 'import'].map((s) => <option key={s} value={s}>{s}</option>)}</Sel>
      </div>
    }>
      {error && <Alert>{error}</Alert>}
      <Table head={['Reference', 'Candidate', 'Designation', 'Experience', 'Location', 'Kind', 'Stages', 'Status', 'Received']} empty="No submissions yet. Candidates can submit at /submit-resume; job applications also land here.">
        {(data?.items ?? []).map((s) => (
          <tr key={s.id} className="border-t border-line">
            <Td><span className="font-mono text-xs">{s.reference}</span></Td>
            <Td><CandidateLink id={s.candidate_id} name={s.full_name} reference={s.candidate_reference} /><div className="text-xs text-stone">{s.email}</div></Td>
            <Td>{s.current_designation ?? '—'}</Td>
            <Td>{fmtYears(s.total_experience_years)}</Td>
            <Td>{s.location ?? '—'}</Td>
            <Td><span className="capitalize">{s.kind}</span>{s.job_title && <div className="text-xs text-stone">{s.job_title}</div>}</Td>
            <Td><StageDots s={s} /></Td>
            <Td><Badge value={s.status} />{s.error && <div className="mt-1 max-w-56 truncate text-xs text-red-700" title={s.error}>{s.error}</div>}</Td>
            <Td title={fmtDate(s.created_at, true)}>{fmtDate(s.created_at, true)}</Td>
          </tr>
        ))}
      </Table>
      <Pager page={page} total={data?.total ?? 0} limit={25} onPage={setPage} />
    </Card>
  )
}
