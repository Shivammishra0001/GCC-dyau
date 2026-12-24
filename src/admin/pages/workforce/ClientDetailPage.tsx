import { ChevronDown, ChevronRight, Pencil, Plus } from 'lucide-react'
import { useState } from 'react'
import { Link, useParams } from 'react-router'
import { admin, engagementLabels, fmtDate, fmtMoney, hasRole, type ClientContact, type ClientContactInput, type ClientDetail, type ClientEntity, type ClientEntityInput, type Contract, type ContractDetail, type Project, type PurchaseOrder, type RateCard } from '../../api'
import { useAdminAuth } from '../../auth'
import { Alert, Badge, Btn, Card, F, In, Modal, Sel, Stat, Ta, Table, Td, Toggle, useAsync } from '../../components/ui'
import { CONTACT_ROLES } from '../../api'
import { ClientModal } from './ClientModal'
import { CURRENCIES, errMsg, kindLabels, nul } from './clientHelpers'
import { ContractModal, PurchaseOrderModal, RateCardModal } from './ContractModals'
import { ProjectModal } from './ProjectsPage'

/** One client: profile, regional entities, contacts, contracts (with rate-card versions and POs) and projects. */
export function ClientDetailPage() {
  const { id = '' } = useParams()
  const { user } = useAdminAuth()
  const canManage = hasRole(user, 'super_admin', 'admin', 'hr_manager', 'operations_manager', 'finance_manager')
  const canContracts = hasRole(user, 'super_admin', 'admin', 'operations_manager', 'finance_manager')
  const canProjects = hasRole(user, 'super_admin', 'admin', 'hr_manager', 'operations_manager', 'project_manager')
  const client = useAsync(() => admin.client(id), [id])
  const contracts = useAsync(() => admin.contracts({ clientId: id }), [id])
  const pos = useAsync(() => admin.purchaseOrders({ clientId: id }), [id])
  const projects = useAsync(() => admin.projects({ clientId: id, limit: 100 }), [id])
  const [modal, setModal] = useState<{ kind: 'client' } | { kind: 'entity'; row?: ClientEntity } | { kind: 'contact'; row?: ClientContact } | { kind: 'contract'; row?: Contract } | { kind: 'rate'; row: Contract } | { kind: 'po' } | { kind: 'project' } | null>(null)
  const [flash, setFlash] = useState<string | null>(null)
  const [refresh, setRefresh] = useState(0) // bumps after any save so expanded contract rows refetch their rate cards
  const c = client.data
  const done = (msg: string) => { setModal(null); setFlash(msg); setRefresh((n) => n + 1); client.reload(); contracts.reload(); pos.reload(); projects.reload() }
  if (client.error) return <Alert>{client.error}</Alert>
  if (!c) return <div className="text-sm text-stone">Loading…</div>
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="text-xs text-stone"><Link to="/admin/clients" className="hover:underline">Clients</Link> / <span className="font-mono">{c.reference}</span></div>
          <h2 className="font-display text-2xl text-ink">{c.name} <Badge value={c.status} /></h2>
          <p className="text-sm text-stone">{[c.corporate_group, c.industry, [c.city, c.state, c.country].filter(Boolean).join(', ')].filter(Boolean).join(' · ') || 'No profile details yet.'}</p>
        </div>
        {canManage && <Btn size="sm" variant="secondary" onClick={() => setModal({ kind: 'client' })}><Pencil className="size-3.5" /> Edit profile</Btn>}
      </div>
      {flash && <Alert kind="success">{flash}</Alert>}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <Stat label="Payment terms" value={`${c.payment_terms_days} days`} hint={c.currency} />
        <Stat label="Active contracts" value={c.active_contracts} />
        <Stat label="Open projects" value={c.open_projects} />
        <Stat label="Open requirements" value={c.open_requirements} />
        <Stat label="Account owner" value={c.owner_name ?? '—'} />
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Profile">
          <dl className="grid grid-cols-[9rem_1fr] gap-y-1.5 text-sm">
            <Row k="Website">{c.website ? <a className="underline" href={c.website} target="_blank" rel="noreferrer">{c.website}</a> : '—'}</Row>
            <Row k="Tax ID">{c.tax_id ?? '—'}</Row>
            <Row k="Registration no.">{c.registration_no ?? '—'}</Row>
            <Row k="Billing address">{c.billing_address ?? '—'}</Row>
            <Row k="Region">{c.region ?? '—'}</Row>
            <Row k="Notes">{c.notes ?? '—'}</Row>
            <Row k="Created">{fmtDate(c.created_at)}</Row>
          </dl>
        </Card>
        <Card title="Regional entities" action={canManage && <Btn size="sm" variant="ghost" onClick={() => setModal({ kind: 'entity' })}><Plus className="size-3.5" /> Add</Btn>}>
          <Table head={['Entity', 'Location', 'Tax ID', 'Currency', 'Flags', '']} empty="No regional entities. Add one per country or billing unit.">
            {c.entities.map((e) => (
              <tr key={e.id} className="border-t border-line">
                <Td className="font-medium">{e.name}</Td>
                <Td className="text-xs">{[e.city, e.state, e.country].filter(Boolean).join(', ') || '—'}</Td>
                <Td className="text-xs">{e.tax_id ?? '—'}</Td>
                <Td className="text-xs">{e.currency ?? c.currency}</Td>
                <Td className="text-xs">{e.is_billing_default && <Badge value="billing default" />} {!e.is_active && <Badge value="inactive" />}</Td>
                <Td>{canManage && <Btn size="sm" variant="ghost" onClick={() => setModal({ kind: 'entity', row: e })}>Edit</Btn>}</Td>
              </tr>
            ))}
          </Table>
        </Card>
      </div>
      <Card title="Contacts" action={canManage && <Btn size="sm" variant="ghost" onClick={() => setModal({ kind: 'contact' })}><Plus className="size-3.5" /> Add</Btn>}>
        <Table head={['Name', 'Title', 'Email', 'Phone', 'Roles', 'Entity', '', '']} empty="No contacts recorded.">
          {c.contacts.map((k) => (
            <tr key={k.id} className="border-t border-line">
              <Td className="font-medium">{k.name}{k.is_primary && <span className="ml-1 text-[10px] uppercase text-orange-700">primary</span>}</Td>
              <Td className="text-sm">{k.title ?? '—'}</Td>
              <Td className="text-xs">{k.email ? <a className="underline" href={`mailto:${k.email}`}>{k.email}</a> : '—'}</Td>
              <Td className="text-xs">{k.phone ?? '—'}</Td>
              <Td className="text-xs">{k.roles.length ? k.roles.map((r) => r.replace('_', ' ')).join(', ') : '—'}</Td>
              <Td className="text-xs">{k.entity_name ?? 'Parent'}</Td>
              <Td className="text-xs">{!k.is_active && <Badge value="inactive" />}</Td>
              <Td>{canManage && <Btn size="sm" variant="ghost" onClick={() => setModal({ kind: 'contact', row: k })}>Edit</Btn>}</Td>
            </tr>
          ))}
        </Table>
      </Card>
      <Card title="Contracts" action={canContracts && <Btn size="sm" variant="ghost" onClick={() => setModal({ kind: 'contract' })}><Plus className="size-3.5" /> New contract</Btn>}>
        {contracts.error && <Alert>{contracts.error}</Alert>}
        {(contracts.data?.items ?? []).length === 0 ? <p className="text-sm text-stone">No contracts yet. Start with the MSA, then add SOWs and amendments under it.</p> : (
          <div className="grid gap-2">{contracts.data!.items.map((x) => <ContractRow key={x.id} c={x} refresh={refresh} canContracts={canContracts} onEdit={() => setModal({ kind: 'contract', row: x })} onRate={() => setModal({ kind: 'rate', row: x })} />)}</div>
        )}
      </Card>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Purchase orders" action={canContracts && <Btn size="sm" variant="ghost" onClick={() => setModal({ kind: 'po' })}><Plus className="size-3.5" /> Add PO</Btn>}>
          <Table head={['PO', 'Contract', 'Amount', 'Consumed', 'Period', 'Status']} empty="No purchase orders.">
            {(pos.data?.items ?? []).map((p: PurchaseOrder) => (
              <tr key={p.id} className="border-t border-line">
                <Td className="font-mono text-xs">{p.po_number}</Td>
                <Td className="text-xs">{p.contract_reference ?? '—'}</Td>
                <Td className="text-xs">{fmtMoney(p.amount_minor, p.currency)}</Td>
                <Td className="text-xs">{fmtMoney(p.consumed_minor, p.currency)} <span className="text-stone">({Number(p.amount_minor) ? Math.round((Number(p.consumed_minor) / Number(p.amount_minor)) * 100) : 0}%)</span></Td>
                <Td className="text-xs">{fmtDate(p.start_date)} → {fmtDate(p.end_date)}</Td>
                <Td><Badge value={p.status} /></Td>
              </tr>
            ))}
          </Table>
        </Card>
        <Card title="Projects" action={canProjects && <Btn size="sm" variant="ghost" onClick={() => setModal({ kind: 'project' })}><Plus className="size-3.5" /> New project</Btn>}>
          <Table head={['Reference', 'Project', 'Engagement', 'Period', 'Status']} empty="No projects for this client.">
            {(projects.data?.items ?? []).map((p: Project) => (
              <tr key={p.id} className="border-t border-line">
                <Td className="font-mono text-xs">{p.reference}</Td>
                <Td><Link className="font-medium hover:underline" to="/admin/projects">{p.name}</Link>{p.project_manager_name && <div className="text-[11px] text-stone">PM {p.project_manager_name}</div>}</Td>
                <Td className="text-xs">{engagementLabels[p.engagement_type]}</Td>
                <Td className="text-xs">{fmtDate(p.start_date)} → {fmtDate(p.end_date)}</Td>
                <Td><Badge value={p.status} /></Td>
              </tr>
            ))}
          </Table>
        </Card>
      </div>
      {modal?.kind === 'client' && <ClientModal client={c} onClose={() => setModal(null)} onSaved={() => done('Client updated.')} />}
      {modal?.kind === 'entity' && <EntityModal clientId={c.id} row={modal.row} onClose={() => setModal(null)} onSaved={() => done(modal.row ? 'Entity updated.' : 'Entity added.')} />}
      {modal?.kind === 'contact' && <ContactModal client={c} row={modal.row} onClose={() => setModal(null)} onSaved={() => done(modal.row ? 'Contact updated.' : 'Contact added.')} />}
      {modal?.kind === 'contract' && <ContractModal client={c} contracts={contracts.data?.items ?? []} contract={modal.row} onClose={() => setModal(null)} onSaved={() => done(modal.row ? 'Contract updated.' : 'Contract created.')} />}
      {modal?.kind === 'rate' && <RateCardModal contract={modal.row} onClose={() => setModal(null)} onSaved={() => done('Rate card published; the previous version is now superseded from its effective date.')} />}
      {modal?.kind === 'po' && <PurchaseOrderModal client={c} contracts={contracts.data?.items ?? []} onClose={() => setModal(null)} onSaved={() => done('Purchase order created.')} />}
      {modal?.kind === 'project' && <ProjectModal clientId={c.id} onClose={() => setModal(null)} onSaved={() => done('Project created.')} />}
    </div>
  )
}

const Row = ({ k, children }: { k: string; children: React.ReactNode }) => <><dt className="text-stone">{k}</dt><dd className="break-words">{children}</dd></>

function ContractRow({ c, refresh, canContracts, onEdit, onRate }: { c: Contract; refresh: number; canContracts: boolean; onEdit: () => void; onRate: () => void }) {
  const [open, setOpen] = useState(false)
  const detail = useAsync<ContractDetail | null>(() => (open ? admin.contract(c.id) : Promise.resolve(null)), [open, c.id, refresh])
  return (
    <div className="rounded-lg border border-line">
      <div className="flex flex-wrap items-center gap-3 px-3 py-2">
        <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="flex items-center gap-2 text-left">
          {open ? <ChevronDown className="size-4 text-stone" /> : <ChevronRight className="size-4 text-stone" />}
          <span className="font-mono text-xs">{c.reference}</span><span className="font-semibold">{c.title}</span>
        </button>
        <Badge value={c.kind} label={kindLabels[c.kind]} /><Badge value={c.status} />
        <span className="text-xs text-stone">{c.legal_entity_code}{c.client_entity_name ? ` · ${c.client_entity_name}` : ''}{c.engagement_type ? ` · ${engagementLabels[c.engagement_type]}` : ''} · {fmtDate(c.start_date)} → {c.end_date ? fmtDate(c.end_date) : 'open-ended'}{c.auto_renew ? ' · auto-renew' : ''}</span>
        <span className="ml-auto flex gap-1">
          {canContracts && <Btn size="sm" variant="ghost" onClick={onRate}>New rate card</Btn>}
          {canContracts && <Btn size="sm" variant="ghost" onClick={onEdit}>Edit</Btn>}
        </span>
      </div>
      {open && (
        <div className="grid gap-3 border-t border-line bg-sand/30 px-3 py-3 text-sm">
          {detail.error && <Alert>{detail.error}</Alert>}
          <div className="grid gap-x-6 gap-y-1 text-xs sm:grid-cols-3">
            <span><b>Currency</b> {c.currency}</span><span><b>Payment terms</b> {c.payment_terms_days ?? '—'} days</span><span><b>Billing cycle</b> {c.billing_cycle?.replace('_', ' ') ?? '—'}</span>
            <span><b>Timesheets</b> {c.timesheet_required ? 'required' : 'not required'}</span><span><b>Leave</b> {c.leave_billable ? 'billable' : 'not billable'}</span><span><b>Guarantee</b> {c.guarantee_days ?? '—'} days</span>
            <span><b>Placement fee</b> {c.placement_fee_percent ? `${c.placement_fee_percent}%` : c.placement_fee_minor ? fmtMoney(c.placement_fee_minor, c.currency) : '—'}</span><span><b>Renewal notice</b> {c.renewal_notice_days} days</span><span><b>Parent</b> {c.parent_reference ?? '—'}</span>
            {c.overtime_policy && <span className="sm:col-span-3"><b>Overtime</b> {c.overtime_policy}</span>}
            {c.commercial_terms && <span className="sm:col-span-3 whitespace-pre-wrap"><b>Terms</b> {c.commercial_terms}</span>}
          </div>
          <div>
            <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-stone">Rate cards</div>
            {detail.data ? (detail.data.rateCards.length === 0 ? <p className="text-xs text-stone">No rate card yet.</p> : detail.data.rateCards.map((rc) => <RateCardView key={rc.id} rc={rc} />)) : <p className="text-xs text-stone">Loading…</p>}
          </div>
        </div>
      )}
    </div>
  )
}

function RateCardView({ rc }: { rc: RateCard }) {
  return (
    <div className="mb-2 rounded border border-line bg-white">
      <div className="flex flex-wrap items-center gap-2 px-2 py-1.5 text-xs"><span className="font-semibold">v{rc.version} · {rc.name}</span><Badge value={rc.status} /><span className="text-stone">{fmtDate(rc.effective_from)} → {rc.effective_to ? fmtDate(rc.effective_to) : 'current'}</span></div>
      <Table head={['Role', 'Level', 'Location', 'Unit', 'Bill rate', 'Cost rate', 'OT ×']} empty="No lines.">
        {rc.lines.map((l) => (
          <tr key={l.id} className="border-t border-line">
            <Td className="text-xs font-medium">{l.role_title}</Td><Td className="text-xs">{l.level ?? '—'}</Td><Td className="text-xs">{l.location ?? '—'}</Td><Td className="text-xs">per {l.unit}</Td>
            <Td className="text-xs">{fmtMoney(l.bill_rate_minor, rc.currency)}</Td><Td className="text-xs">{l.cost_rate_minor ? fmtMoney(l.cost_rate_minor, rc.currency) : '—'}</Td><Td className="text-xs">{l.overtime_multiplier ?? '—'}</Td>
          </tr>
        ))}
      </Table>
    </div>
  )
}

function EntityModal({ clientId, row, onClose, onSaved }: { clientId: string; row?: ClientEntity; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<ClientEntityInput>(row ? { name: row.name, country: row.country, state: row.state, city: row.city, address: row.address, taxId: row.tax_id, registrationNo: row.registration_no, currency: row.currency, isBillingDefault: row.is_billing_default, isActive: row.is_active } : { name: '', isBillingDefault: false, isActive: true })
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const up = <K extends keyof ClientEntityInput>(k: K, v: ClientEntityInput[K]) => setF((p) => ({ ...p, [k]: v }))
  const submit = async (e: React.FormEvent) => { e.preventDefault(); setBusy(true); setErr(null); try { await admin.saveClientEntity(clientId, { ...f, country: f.country ? f.country.toUpperCase() : null }, row?.id); onSaved() } catch (x) { setErr(errMsg(x)) } finally { setBusy(false) } }
  return (
    <Modal open onClose={onClose} title={row ? `Edit ${row.name}` : 'New regional entity'}>
      <form onSubmit={submit} className="grid gap-3">
        {err && <Alert>{err}</Alert>}
        <div className="grid gap-3 sm:grid-cols-2">
          <F label="Entity name" className="sm:col-span-2"><In required minLength={2} value={f.name} onChange={(e) => up('name', e.target.value)} placeholder="Acme Trading KSA" /></F>
          <F label="Country (ISO-2)"><In maxLength={2} value={f.country ?? ''} onChange={(e) => up('country', nul(e.target.value))} /></F>
          <F label="State"><In value={f.state ?? ''} onChange={(e) => up('state', nul(e.target.value))} /></F>
          <F label="City"><In value={f.city ?? ''} onChange={(e) => up('city', nul(e.target.value))} /></F>
          <F label="Currency"><Sel value={f.currency ?? ''} onChange={(e) => up('currency', nul(e.target.value))}><option value="">Client default</option>{CURRENCIES.map((c) => <option key={c}>{c}</option>)}</Sel></F>
          <F label="Tax ID"><In value={f.taxId ?? ''} onChange={(e) => up('taxId', nul(e.target.value))} /></F>
          <F label="Registration no."><In value={f.registrationNo ?? ''} onChange={(e) => up('registrationNo', nul(e.target.value))} /></F>
          <F label="Address" className="sm:col-span-2"><Ta value={f.address ?? ''} onChange={(e) => up('address', nul(e.target.value))} className="!min-h-14" /></F>
          <Toggle checked={f.isBillingDefault} onChange={(v) => up('isBillingDefault', v)} label="Default billing entity" />
          <Toggle checked={f.isActive} onChange={(v) => up('isActive', v)} label="Active" />
        </div>
        <div className="flex justify-end gap-2"><Btn type="button" variant="secondary" onClick={onClose}>Cancel</Btn><Btn type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save'}</Btn></div>
      </form>
    </Modal>
  )
}

function ContactModal({ client, row, onClose, onSaved }: { client: ClientDetail; row?: ClientContact; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<ClientContactInput>(row ? { clientEntityId: row.client_entity_id, name: row.name, title: row.title, email: row.email, phone: row.phone, roles: row.roles, isPrimary: row.is_primary, isActive: row.is_active } : { name: '', roles: [], isPrimary: client.contacts.length === 0, isActive: true })
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const up = <K extends keyof ClientContactInput>(k: K, v: ClientContactInput[K]) => setF((p) => ({ ...p, [k]: v }))
  const toggleRole = (r: string) => up('roles', f.roles.includes(r) ? f.roles.filter((x) => x !== r) : [...f.roles, r])
  const submit = async (e: React.FormEvent) => { e.preventDefault(); setBusy(true); setErr(null); try { await admin.saveClientContact(client.id, f, row?.id); onSaved() } catch (x) { setErr(errMsg(x)) } finally { setBusy(false) } }
  return (
    <Modal open onClose={onClose} title={row ? `Edit ${row.name}` : 'New contact'}>
      <form onSubmit={submit} className="grid gap-3">
        {err && <Alert>{err}</Alert>}
        <div className="grid gap-3 sm:grid-cols-2">
          <F label="Name"><In required minLength={2} value={f.name} onChange={(e) => up('name', e.target.value)} /></F>
          <F label="Title"><In value={f.title ?? ''} onChange={(e) => up('title', nul(e.target.value))} placeholder="Head of HR" /></F>
          <F label="Email"><In type="email" value={f.email ?? ''} onChange={(e) => up('email', nul(e.target.value))} /></F>
          <F label="Phone"><In value={f.phone ?? ''} onChange={(e) => up('phone', nul(e.target.value))} /></F>
          <F label="Entity" className="sm:col-span-2"><Sel value={f.clientEntityId ?? ''} onChange={(e) => up('clientEntityId', nul(e.target.value))}><option value="">Parent client</option>{client.entities.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Sel></F>
          <F label="Roles" className="sm:col-span-2"><div className="flex flex-wrap gap-3 text-sm">{CONTACT_ROLES.map((r) => <label key={r} className="flex items-center gap-1.5"><input type="checkbox" checked={f.roles.includes(r)} onChange={() => toggleRole(r)} /> {r.replace('_', ' ')}</label>)}</div></F>
          <Toggle checked={f.isPrimary} onChange={(v) => up('isPrimary', v)} label="Primary contact" />
          <Toggle checked={f.isActive} onChange={(v) => up('isActive', v)} label="Active" />
        </div>
        <div className="flex justify-end gap-2"><Btn type="button" variant="secondary" onClick={onClose}>Cancel</Btn><Btn type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save'}</Btn></div>
      </form>
    </Modal>
  )
}
