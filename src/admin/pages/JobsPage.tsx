import { Copy, Eye, FileUp, Pencil, Plus, Search, Users } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { formatSalary, typeLabel } from '../../features/jobs/format'
import { ApiError } from '../../lib/api'
import { admin, fmtDate, type AdminJob, type JobStatus } from '../api'
import { useAdminAuth } from '../auth'
import { UploadJdModal } from '../components/UploadJdModal'
import { Alert, Badge, Btn, Card, In, Modal, Pager, Table, Td, useAsync } from '../components/ui'

const transitions: Record<JobStatus, { label: string; to: JobStatus }[]> = {
  draft: [{ label: 'Publish', to: 'published' }, { label: 'Archive', to: 'archived' }],
  published: [{ label: 'Unpublish', to: 'paused' }, { label: 'Close', to: 'closed' }, { label: 'Archive', to: 'archived' }],
  paused: [{ label: 'Publish', to: 'published' }, { label: 'Close', to: 'closed' }, { label: 'Archive', to: 'archived' }],
  closed: [{ label: 'Re-publish', to: 'published' }, { label: 'Archive', to: 'archived' }],
  archived: [{ label: 'Restore to draft', to: 'draft' }],
}
const LIMIT = 25

/** Job Management: paged, searchable list with publication + AI-extraction state and the JD upload entry point. */
export function JobsPage() {
  const [params, setParams] = useSearchParams()
  const navigate = useNavigate()
  const { user } = useAdminAuth()
  const status = params.get('status') ?? ''
  const extraction = params.get('extraction') ?? ''
  const q = params.get('q') ?? ''
  const page = Math.max(1, Number(params.get('page') ?? 1) || 1)
  const [draftQ, setDraftQ] = useState(q)
  const { data, error, reload } = useAsync(() => admin.jobs({ page, status: status || undefined, q: q || undefined, extraction: extraction || undefined }), [page, status, q, extraction])
  const [confirm, setConfirm] = useState<AdminJob | null>(null)
  const [upload, setUpload] = useState(0) // 0 = closed; otherwise a fresh key per opening so the modal starts clean
  const [msg, setMsg] = useState<string | null>(null)
  const set = (patch: Record<string, string>) => {
    const next = new URLSearchParams(params)
    for (const [k, v] of Object.entries(patch)) { if (v) next.set(k, v); else next.delete(k) }
    if (!('page' in patch)) next.delete('page')
    setParams(next)
  }
  const act = async (fn: () => Promise<unknown>) => {
    setMsg(null)
    try { await fn(); reload() } catch (e) { setMsg(e instanceof ApiError ? e.message : 'Action failed') }
  }
  const canDelete = user?.role === 'super_admin' || user?.role === 'admin'
  const canManage = canDelete || user?.role === 'recruiter'
  const onSearch = (e: FormEvent) => { e.preventDefault(); set({ q: draftQ.trim() }) }

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1">
          {['', 'draft', 'published', 'paused', 'closed', 'archived'].map((s) => (
            <button key={s} type="button" onClick={() => set({ status: s, extraction: '' })} className={`rounded-full px-3 py-1 text-xs font-semibold capitalize ${status === s && !extraction ? 'bg-ink text-white' : 'bg-white text-stone ring-1 ring-line hover:text-ink'}`}>{s || 'All'}</button>
          ))}
          <button type="button" onClick={() => set({ extraction: extraction === 'failed' ? '' : 'failed', status: '' })} className={`rounded-full px-3 py-1 text-xs font-semibold ${extraction === 'failed' ? 'bg-red-600 text-white' : 'bg-white text-red-700 ring-1 ring-red-200 hover:text-red-800'}`}>Failed extraction</button>
          <button type="button" onClick={() => set({ extraction: extraction === 'sourced' ? '' : 'sourced', status: '' })} className={`rounded-full px-3 py-1 text-xs font-semibold ${extraction === 'sourced' ? 'bg-ink text-white' : 'bg-white text-stone ring-1 ring-line hover:text-ink'}`}>From uploaded JD</button>
        </div>
        {canManage && (
          <div className="flex flex-wrap gap-2">
            <Link to="/admin/jobs/new" className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-line bg-white px-4 text-sm font-semibold text-ink hover:border-ink"><Plus className="size-4" /> New job manually</Link>
            <button type="button" onClick={() => setUpload(Date.now())} className="inline-flex min-h-10 items-center gap-1.5 rounded-lg bg-orange px-4 text-sm font-semibold text-white hover:bg-orange-deep"><FileUp className="size-4" /> Upload Job Description</button>
          </div>
        )}
      </div>
      <form onSubmit={onSearch} role="search" className="flex gap-2">
        <label className="relative flex-1"><span className="sr-only">Search jobs</span><Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-stone" aria-hidden="true" /><In type="search" value={draftQ} onChange={(e) => setDraftQ(e.target.value)} placeholder="Search title, company, location or category" className="pl-9" /></label>
        <Btn type="submit" variant="secondary">Search</Btn>
        {q && <Btn type="button" variant="ghost" onClick={() => { setDraftQ(''); set({ q: '' }) }}>Clear</Btn>}
      </form>
      {msg && <Alert>{msg}</Alert>}
      {error && <Alert>{error}</Alert>}
      <Card>
        <Table head={['Job', 'Location', 'Salary', 'Status', 'Applicants', 'Dates', 'Actions']} empty={q || status || extraction ? 'No jobs match this filter.' : 'No jobs yet. Upload a job description or create one manually.'}>
          {(data?.items ?? []).map((j) => (
            <tr key={j.id} className="hover:bg-offwhite">
              <Td>
                <Link to={`/admin/jobs/${j.id}`} className="font-semibold hover:underline">{j.title}</Link>
                <div className="text-xs text-stone">{[j.company_name, j.category, typeLabel[j.employment_type] ?? j.employment_type].filter(Boolean).join(' · ')}</div>
              </Td>
              <Td>{j.location}<div className="text-xs text-stone">{j.country}</div></Td>
              <Td className="whitespace-nowrap">{formatSalary(j) ?? <span className="text-stone">—</span>}</Td>
              <Td>
                <div className="flex flex-wrap items-center gap-1">
                  <Badge value={j.status} />
                  {j.status === 'published' && <a href={`/find-a-job/${j.slug}`} target="_blank" rel="noreferrer" className="text-xs underline">view</a>}
                </div>
                {j.extraction_status && (
                  <div className="mt-1 flex flex-wrap items-center gap-1 text-xs text-stone" title={j.source_filename ?? undefined}>
                    <span>AI:</span><Badge value={j.extraction_status} label={j.extraction_status === 'completed' ? (j.extraction_provider === 'heuristic' ? 'rule-based' : j.extraction_model ?? j.extraction_provider ?? 'done') : j.extraction_status.replace(/_/g, ' ')} />
                    {j.extraction_status === 'completed' && (j.needs_review?.length ?? 0) > 0 && j.status === 'draft' && <span className="rounded-full bg-amber-100 px-2 py-0.5 font-semibold text-amber-800">{j.needs_review!.length} to review</span>}
                  </div>
                )}
              </Td>
              <Td><Link to={`/admin/applications?jobId=${j.id}`} className="inline-flex items-center gap-1 tabular-nums underline"><Users className="size-3.5" aria-hidden="true" />{j.application_count ?? 0}</Link></Td>
              <Td className="text-xs text-stone whitespace-nowrap">Created {fmtDate(j.created_at)}<br />Updated {fmtDate(j.updated_at)}</Td>
              <Td>
                <div className="flex max-w-[22rem] flex-wrap gap-1">
                  <Link to={`/admin/jobs/${j.id}/preview`} className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-line bg-white px-2.5 text-xs font-semibold text-ink hover:border-ink"><Eye className="size-3.5" aria-hidden="true" /> Preview</Link>
                  {canManage && <Link to={`/admin/jobs/${j.id}`} className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-line bg-white px-2.5 text-xs font-semibold text-ink hover:border-ink"><Pencil className="size-3.5" aria-hidden="true" /> Edit</Link>}
                  {canManage && transitions[j.status].map((t) => (
                    <Btn key={t.to} size="sm" variant={t.to === 'published' ? 'primary' : 'secondary'} onClick={() => act(() => admin.setJobStatus(j.id, t.to))}>{t.label}</Btn>
                  ))}
                  {canManage && <Btn size="sm" variant="secondary" onClick={() => act(async () => { const copy = await admin.duplicateJob(j.id); navigate(`/admin/jobs/${copy.id}`) })}><Copy className="size-3.5" aria-hidden="true" /> Duplicate</Btn>}
                  {canDelete && <Btn size="sm" variant="danger" onClick={() => setConfirm(j)}>Delete</Btn>}
                </div>
              </Td>
            </tr>
          ))}
        </Table>
        {data && <Pager page={page} total={data.total} limit={LIMIT} onPage={(p) => set({ page: String(p) })} />}
      </Card>
      <Modal open={Boolean(confirm)} onClose={() => setConfirm(null)} title="Delete job?">
        <p className="text-sm">This permanently deletes <strong>{confirm?.title}</strong>. Jobs with applications cannot be deleted; archive them instead.</p>
        <div className="mt-4 flex justify-end gap-2"><Btn variant="secondary" onClick={() => setConfirm(null)}>Cancel</Btn><Btn variant="danger" onClick={() => { const j = confirm!; setConfirm(null); act(() => admin.deleteJob(j.id)) }}>Delete</Btn></div>
      </Modal>
      <UploadJdModal key={upload} open={upload > 0} onClose={() => { setUpload(0); reload() }} onReady={(jobId) => { setUpload(0); navigate(`/admin/jobs/${jobId}?review=1`) }} />
    </div>
  )
}
