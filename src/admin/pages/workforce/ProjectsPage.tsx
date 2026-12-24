import { Plus, RefreshCw } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'
import { admin, engagementLabels, fmtDate, hasRole, type EngagementType, type Project, type ProjectInput, type ProjectStatus, type WorkMode } from '../../api'
import { useAdminAuth } from '../../auth'
import { Alert, Badge, Btn, Card, F, In, Modal, Pager, Sel, Ta, Table, Td, useAsync } from '../../components/ui'
import { CURRENCIES, errMsg, nul, useStaffOptions } from './clientHelpers'

const STATUSES: ProjectStatus[] = ['planned', 'active', 'on_hold', 'completed', 'cancelled']
const WORK_MODES: WorkMode[] = ['on_site', 'remote', 'hybrid']
const ENGAGEMENTS = Object.keys(engagementLabels) as EngagementType[]
const LIMIT = 25

/** Projects are the unit that deployments (Phase 4), timesheets (Phase 5) and invoices (Phase 7) hang off. */
export function ProjectsPage() {
  const { user } = useAdminAuth()
  const canManage = hasRole(user, 'super_admin', 'admin', 'hr_manager', 'operations_manager', 'project_manager')
  const [f, setF] = useState<{ page: number; q: string; status?: ProjectStatus; clientId?: string; managerId?: string }>({ page: 1, q: '' })
  const [q, setQ] = useState('')
  const { data, error, reload } = useAsync(() => admin.projects({ ...f, q: f.q || undefined, limit: LIMIT }), [f])
  const clients = useAsync(() => admin.clientOptions().catch(() => ({ items: [] })), [])
  const [modal, setModal] = useState<{ row?: Project } | null>(null)
  const [flash, setFlash] = useState<string | null>(null)
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div><h2 className="font-display text-2xl text-ink">Projects</h2><p className="text-sm text-stone">Client projects with their contract, purchase order, location and engagement model.</p></div>
        <div className="flex gap-2">
          <Btn variant="secondary" size="sm" onClick={reload}><RefreshCw className="size-3.5" /> Refresh</Btn>
          {canManage && <Btn size="sm" onClick={() => setModal({})}><Plus className="size-3.5" /> New project</Btn>}
        </div>
      </div>
      {error && <Alert>{error}</Alert>}
      {flash && <Alert kind="success">{flash}</Alert>}
      <Card>
        <form className="mb-3 flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); setF({ ...f, page: 1, q }) }}>
          <In aria-label="Search projects" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, reference, location…" className="!w-72" />
          <Sel aria-label="Client" value={f.clientId ?? ''} onChange={(e) => setF({ ...f, page: 1, clientId: e.target.value || undefined })} className="!w-auto"><option value="">All clients</option>{(clients.data?.items ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Sel>
          <Sel aria-label="Status" value={f.status ?? ''} onChange={(e) => setF({ ...f, page: 1, status: (e.target.value || undefined) as ProjectStatus | undefined })} className="!w-auto"><option value="">All statuses</option>{STATUSES.map((s) => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}</Sel>
          <Sel aria-label="Manager" value={f.managerId ?? ''} onChange={(e) => setF({ ...f, page: 1, managerId: e.target.value || undefined })} className="!w-auto"><option value="">Any manager</option><option value="me">Managed by me</option></Sel>
          <Btn type="submit" variant="secondary" size="sm">Search</Btn>
        </form>
        <Table head={['Reference', 'Project', 'Client', 'Engagement', 'Location', 'Contract / PO', 'Manager', 'Period', 'Open roles', 'Status', '']} empty="No projects yet.">
          {data?.items.map((p) => (
            <tr key={p.id} className="border-t border-line">
              <Td className="font-mono text-xs">{p.reference}</Td>
              <Td className="font-semibold">{p.name}</Td>
              <Td><Link className="hover:underline" to={`/admin/clients/${p.client_id}`}>{p.client_name}</Link>{p.client_entity_name && <div className="text-[11px] text-stone">{p.client_entity_name}</div>}</Td>
              <Td className="text-xs">{engagementLabels[p.engagement_type]}</Td>
              <Td className="text-xs">{[p.work_location ?? p.city, p.country].filter(Boolean).join(', ') || '—'}{p.work_mode && <div className="text-[11px] text-stone">{p.work_mode.replace('_', ' ')}</div>}</Td>
              <Td className="text-xs">{p.contract_reference ?? '—'}{p.po_number && <div className="text-[11px] text-stone">PO {p.po_number}</div>}</Td>
              <Td className="text-xs">{p.project_manager_name ?? '—'}</Td>
              <Td className="text-xs">{fmtDate(p.start_date)} → {fmtDate(p.end_date)}</Td>
              <Td className="text-center">{p.open_requirements}</Td>
              <Td><Badge value={p.status} /></Td>
              <Td>{canManage && <Btn size="sm" variant="ghost" onClick={() => setModal({ row: p })}>Edit</Btn>}</Td>
            </tr>
          ))}
        </Table>
        {data && <Pager page={f.page} total={data.total} limit={LIMIT} onPage={(page) => setF({ ...f, page })} />}
      </Card>
      {modal && <ProjectModal project={modal.row} onClose={() => setModal(null)} onSaved={() => { setModal(null); setFlash(modal.row ? 'Project updated.' : 'Project created.'); reload() }} />}
    </div>
  )
}

const fromProject = (p: Project): ProjectInput => ({
  name: p.name, clientId: p.client_id, clientEntityId: p.client_entity_id, legalEntityId: p.legal_entity_id, contractId: p.contract_id, purchaseOrderId: p.purchase_order_id, projectManagerId: p.project_manager_id, region: p.region, country: p.country, state: p.state, city: p.city,
  workLocation: p.work_location, workMode: p.work_mode, engagementType: p.engagement_type, currency: p.currency, holidayCalendar: p.holiday_calendar, startDate: p.start_date, endDate: p.end_date, status: p.status, notes: p.notes,
})

/** Create or edit a project. `clientId` pre-selects the client when opened from a client page. */
export function ProjectModal({ project, clientId, onClose, onSaved }: { project?: Project; clientId?: string; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<ProjectInput>(project ? fromProject(project) : { name: '', clientId: clientId ?? '', legalEntityId: '', engagementType: 'contract_staffing', currency: 'INR', status: 'planned' })
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const clients = useAsync(() => admin.clientOptions(), [])
  const client = useAsync(() => (f.clientId ? admin.client(f.clientId) : Promise.resolve(null)), [f.clientId])
  const contracts = useAsync(() => (f.clientId ? admin.contracts({ clientId: f.clientId }) : Promise.resolve({ items: [], total: 0 })), [f.clientId])
  const pos = useAsync(() => (f.clientId ? admin.purchaseOrders({ clientId: f.clientId }) : Promise.resolve({ items: [], total: 0 })), [f.clientId])
  const entities = useAsync(() => admin.entities(), [])
  const staff = useStaffOptions()
  const up = <K extends keyof ProjectInput>(k: K, v: ProjectInput[K]) => setF((p) => ({ ...p, [k]: v }))
  const txt = <K extends keyof ProjectInput>(k: K) => (e: { target: { value: string } }) => up(k, nul(e.target.value) as ProjectInput[K])
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setErr(null)
    const body = { ...f, country: f.country ? f.country.toUpperCase() : null }
    try {
      if (project) { const base = fromProject(project); const patch = Object.fromEntries((Object.keys(body) as (keyof ProjectInput)[]).filter((k) => JSON.stringify(body[k] ?? null) !== JSON.stringify(base[k] ?? null)).map((k) => [k, body[k]])); await admin.updateProject(project.id, patch) } else await admin.createProject(body)
      onSaved()
    } catch (x) { setErr(errMsg(x)) } finally { setBusy(false) }
  }
  return (
    <Modal open onClose={onClose} title={project ? `Edit ${project.reference}` : 'New project'} wide>
      <form onSubmit={submit} className="grid gap-3">
        {err && <Alert>{err}</Alert>}
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <F label="Project name" className="sm:col-span-2"><In required minLength={2} value={f.name} onChange={(e) => up('name', e.target.value)} /></F>
          <F label="Status"><Sel value={f.status} onChange={(e) => up('status', e.target.value as ProjectStatus)}>{STATUSES.map((s) => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}</Sel></F>
          <F label="Client"><Sel required disabled={!!project || !!clientId} value={f.clientId} onChange={(e) => setF((p) => ({ ...p, clientId: e.target.value, clientEntityId: null, contractId: null, purchaseOrderId: null }))}><option value="">Select…</option>{(clients.data?.items ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Sel></F>
          <F label="Client entity"><Sel value={f.clientEntityId ?? ''} onChange={txt('clientEntityId')}><option value="">Parent client</option>{(client.data?.entities ?? []).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Sel></F>
          <F label="DYAU legal entity"><Sel required value={f.legalEntityId} onChange={(e) => up('legalEntityId', e.target.value)}><option value="">Select…</option>{(entities.data ?? []).map((x) => <option key={x.id} value={x.id}>{x.code} · {x.name}</option>)}</Sel></F>
          <F label="Contract"><Sel value={f.contractId ?? ''} onChange={txt('contractId')}><option value="">None</option>{(contracts.data?.items ?? []).map((x) => <option key={x.id} value={x.id}>{x.reference} · {x.title}</option>)}</Sel></F>
          <F label="Purchase order"><Sel value={f.purchaseOrderId ?? ''} onChange={txt('purchaseOrderId')}><option value="">None</option>{(pos.data?.items ?? []).map((x) => <option key={x.id} value={x.id}>{x.po_number}</option>)}</Sel></F>
          <F label="Project manager"><Sel value={f.projectManagerId ?? ''} onChange={txt('projectManagerId')}><option value="">Unassigned</option>{(staff.data ?? []).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</Sel></F>
          <F label="Engagement model"><Sel value={f.engagementType} onChange={(e) => up('engagementType', e.target.value as EngagementType)}>{ENGAGEMENTS.map((x) => <option key={x} value={x}>{engagementLabels[x]}</option>)}</Sel></F>
          <F label="Currency"><Sel value={f.currency} onChange={(e) => up('currency', e.target.value)}>{CURRENCIES.map((c) => <option key={c}>{c}</option>)}</Sel></F>
          <F label="Work mode"><Sel value={f.workMode ?? ''} onChange={txt('workMode')}><option value="">Not set</option>{WORK_MODES.map((m) => <option key={m} value={m}>{m.replace('_', ' ')}</option>)}</Sel></F>
          <F label="Work location"><In value={f.workLocation ?? ''} onChange={txt('workLocation')} placeholder="Client site, Jebel Ali" /></F>
          <F label="Country (ISO-2)"><In maxLength={2} value={f.country ?? ''} onChange={txt('country')} /></F>
          <F label="State / emirate"><In value={f.state ?? ''} onChange={txt('state')} /></F>
          <F label="City"><In value={f.city ?? ''} onChange={txt('city')} /></F>
          <F label="Region"><In value={f.region ?? ''} onChange={txt('region')} /></F>
          <F label="Holiday calendar"><In value={f.holidayCalendar ?? ''} onChange={txt('holidayCalendar')} placeholder="UAE public holidays" /></F>
          <F label="Start date"><In type="date" value={f.startDate ?? ''} onChange={txt('startDate')} /></F>
          <F label="End date"><In type="date" value={f.endDate ?? ''} onChange={txt('endDate')} /></F>
          <F label="Notes" className="sm:col-span-2 lg:col-span-3"><Ta value={f.notes ?? ''} onChange={txt('notes')} className="!min-h-16" /></F>
        </div>
        <div className="flex justify-end gap-2"><Btn type="button" variant="secondary" onClick={onClose}>Cancel</Btn><Btn type="submit" disabled={busy}>{busy ? 'Saving…' : project ? 'Save changes' : 'Create project'}</Btn></div>
      </form>
    </Modal>
  )
}
