import { RefreshCw } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'
import { admin, engagementLabels, fmtDate, hasRole, type EngagementType, type Placement, type PlacementStatus } from '../../api'
import { ApiError } from '../../../lib/api'
import { useAdminAuth } from '../../auth'
import { Alert, Badge, Btn, Card, F, In, Modal, Pager, Sel, Table, Td, useAsync } from '../../components/ui'

const STATUSES: PlacementStatus[] = ['confirmed', 'started', 'guarantee', 'completed', 'cancelled']
const LIMIT = 25

/**
 * Placements carry the sourcing / closing credit that incentives (Phase 8) and client billing (Phase 7) will read.
 * They are created automatically when an application is marked hired and can be edited here; a credit change needs a reason.
 */
export function PlacementsPage() {
  const { user } = useAdminAuth()
  const canManage = hasRole(user, 'super_admin', 'admin', 'recruiter', 'hr_manager')
  const [f, setF] = useState<{ page: number; status?: PlacementStatus; recruiterId?: string }>({ page: 1 })
  const { data, error, reload } = useAsync(() => admin.placements({ ...f, limit: LIMIT }), [f])
  const [edit, setEdit] = useState<Placement | null>(null)
  const [flash, setFlash] = useState<string | null>(null)
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div><h2 className="font-display text-2xl text-ink">Placements</h2><p className="text-sm text-stone">Every confirmed hire with its sourcing and closing credit. Created automatically when an application is marked hired.</p></div>
        <Btn variant="secondary" size="sm" onClick={reload}><RefreshCw className="size-3.5" /> Refresh</Btn>
      </div>
      {error && <Alert>{error}</Alert>}
      {flash && <Alert kind="success">{flash}</Alert>}
      <Card>
        <div className="mb-3 flex flex-wrap gap-2">
          <Sel aria-label="Status" value={f.status ?? ''} onChange={(e) => setF({ ...f, page: 1, status: (e.target.value || undefined) as PlacementStatus | undefined })} className="!w-auto"><option value="">All statuses</option>{STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}</Sel>
          <Sel aria-label="Recruiter" value={f.recruiterId ?? ''} onChange={(e) => setF({ ...f, page: 1, recruiterId: e.target.value || undefined })} className="!w-auto"><option value="">Everyone</option><option value="me">My credits</option></Sel>
        </div>
        <Table head={['Reference', 'Candidate', 'Role', 'Engagement', 'Status', 'Sourced by', 'Closed by', 'Split', 'Placed', '']} empty="No placements yet. Mark an application as hired and it appears here.">
          {data?.items.map((p) => (
            <tr key={p.id} className="border-t border-line">
              <Td className="font-mono text-xs">{p.reference}</Td>
              <Td><Link className="font-semibold hover:underline" to={`/admin/talent/candidates/${p.candidate_id}`}>{p.candidate_name}</Link>{p.candidate_reference && <div className="text-[11px] text-stone">{p.candidate_reference}</div>}</Td>
              <Td>{p.job_id ? <Link className="hover:underline" to={`/admin/jobs/${p.job_id}`}>{p.job_title}</Link> : p.job_title ?? '—'}</Td>
              <Td>{engagementLabels[p.engagement_type]}</Td>
              <Td><Badge value={p.status} /></Td>
              <Td>{p.sourcing_recruiter_name ?? <span className="text-stone">No credit</span>}</Td>
              <Td>{p.closing_recruiter_name ?? '—'}</Td>
              <Td className="text-xs">{p.credit_split.sourcing} / {p.credit_split.closing}</Td>
              <Td className="text-xs text-stone">{fmtDate(p.placed_at)}</Td>
              <Td>{canManage && <Btn size="sm" variant="ghost" onClick={() => setEdit(p)}>Edit</Btn>}</Td>
            </tr>
          ))}
        </Table>
        {data && <Pager page={f.page} total={data.total} limit={LIMIT} onPage={(page) => setF({ ...f, page })} />}
      </Card>
      {edit && <EditModal p={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); setFlash('Placement updated.'); reload() }} />}
    </div>
  )
}

function EditModal({ p, onClose, onSaved }: { p: Placement; onClose: () => void; onSaved: () => void }) {
  const recruiters = useAsync(() => admin.talentFilterOptions(), [])
  const [form, setForm] = useState({ status: p.status, engagementType: p.engagement_type, startDate: p.start_date?.slice(0, 10) ?? '', endDate: p.end_date?.slice(0, 10) ?? '', sourcing: p.credit_split.sourcing, closingRecruiterId: p.closing_recruiter_id ?? '', sourcingRecruiterId: p.sourcing_recruiter_id ?? '', notes: p.notes ?? '', reason: '' })
  const creditChanged = form.sourcing !== p.credit_split.sourcing || form.closingRecruiterId !== (p.closing_recruiter_id ?? '') || form.sourcingRecruiterId !== (p.sourcing_recruiter_id ?? '')
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setErr(null)
    try {
      await admin.updatePlacement(p.id, { status: form.status, engagementType: form.engagementType as EngagementType, startDate: form.startDate || null, endDate: form.endDate || null, creditSplit: { sourcing: form.sourcing, closing: 100 - form.sourcing }, closingRecruiterId: form.closingRecruiterId || null, sourcingRecruiterId: form.sourcingRecruiterId || null, notes: form.notes || null, reason: form.reason || undefined })
      onSaved()
    } catch (x) { setErr(x instanceof ApiError ? x.message : String(x)) } finally { setBusy(false) }
  }
  const set = (k: string, v: string | number) => setForm({ ...form, [k]: v })
  return (
    <Modal open onClose={onClose} title={`Edit ${p.reference} · ${p.candidate_name}`} wide>
      <form onSubmit={submit} className="grid gap-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <F label="Status"><Sel value={form.status} onChange={(e) => set('status', e.target.value)}>{STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}</Sel></F>
          <F label="Engagement"><Sel value={form.engagementType} onChange={(e) => set('engagementType', e.target.value)}>{(Object.keys(engagementLabels) as EngagementType[]).map((k) => <option key={k} value={k}>{engagementLabels[k]}</option>)}</Sel></F>
          <F label="Start date"><In type="date" value={form.startDate} onChange={(e) => set('startDate', e.target.value)} /></F>
          <F label="End date"><In type="date" value={form.endDate} onChange={(e) => set('endDate', e.target.value)} /></F>
          <F label="Sourcing recruiter"><Sel value={form.sourcingRecruiterId} onChange={(e) => set('sourcingRecruiterId', e.target.value)}><option value="">No credit</option>{recruiters.data?.recruiters.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</Sel></F>
          <F label="Closing recruiter"><Sel value={form.closingRecruiterId} onChange={(e) => set('closingRecruiterId', e.target.value)}><option value="">—</option>{recruiters.data?.recruiters.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</Sel></F>
          <F label={`Credit split · sourcing ${form.sourcing}% / closing ${100 - form.sourcing}%`}><input type="range" min={0} max={100} step={5} value={form.sourcing} onChange={(e) => set('sourcing', Number(e.target.value))} className="w-full" /></F>
          <F label="Notes"><In value={form.notes} onChange={(e) => set('notes', e.target.value)} maxLength={2000} /></F>
        </div>
        {creditChanged && <F label="Reason for the credit change" hint="required · kept in the activity log"><In required minLength={5} maxLength={400} value={form.reason} onChange={(e) => set('reason', e.target.value)} /></F>}
        {err && <Alert>{err}</Alert>}
        <div className="flex justify-end gap-2"><Btn type="button" variant="secondary" onClick={onClose}>Cancel</Btn><Btn type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save'}</Btn></div>
      </form>
    </Modal>
  )
}
