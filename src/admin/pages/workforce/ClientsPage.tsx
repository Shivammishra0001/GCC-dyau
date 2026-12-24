import { AlertTriangle, Plus, RefreshCw } from 'lucide-react'
import { useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { admin, fmtDate, fmtMoney, hasRole, type Client, type ClientStatus } from '../../api'
import { useAdminAuth } from '../../auth'
import { Alert, Badge, Btn, Card, In, Pager, Sel, Table, Td, useAsync } from '../../components/ui'
import { ClientModal } from './ClientModal'
import { CLIENT_STATUSES, errMsg } from './clientHelpers'

const LIMIT = 25

/** Client master list with the 60-day commercial outlook (contracts, purchase orders and projects that need attention). */
export function ClientsPage() {
  const { user } = useAdminAuth()
  const nav = useNavigate()
  const canManage = hasRole(user, 'super_admin', 'admin', 'hr_manager', 'operations_manager', 'finance_manager')
  const canContracts = hasRole(user, 'super_admin', 'admin', 'operations_manager', 'finance_manager')
  const [f, setF] = useState<{ page: number; q: string; status?: ClientStatus }>({ page: 1, q: '' })
  const [q, setQ] = useState('')
  const { data, error, reload } = useAsync(() => admin.clients({ ...f, q: f.q || undefined, limit: LIMIT }), [f])
  const outlook = useAsync(() => admin.clientOutlook(), [])
  const [create, setCreate] = useState(false)
  const [flash, setFlash] = useState<string | null>(null)
  const runReminders = async () => { try { const r = await admin.runCommercialReminders(); setFlash(`Reminder sweep done: ${r.sent} notification${r.sent === 1 ? '' : 's'} sent.`); outlook.reload() } catch (e) { setFlash(errMsg(e)) } }
  const o = outlook.data
  const outlookCount = o ? o.contracts.length + o.purchaseOrders.length + o.projects.length : 0
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div><h2 className="font-display text-2xl text-ink">Clients & Contracts</h2><p className="text-sm text-stone">Client master records, their regional entities, contacts, contracts, rate cards and purchase orders.</p></div>
        <div className="flex gap-2">
          <Btn variant="secondary" size="sm" onClick={() => { reload(); outlook.reload() }}><RefreshCw className="size-3.5" /> Refresh</Btn>
          {canManage && <Btn size="sm" onClick={() => setCreate(true)}><Plus className="size-3.5" /> New client</Btn>}
        </div>
      </div>
      {error && <Alert>{error}</Alert>}
      {flash && <Alert kind="info">{flash}</Alert>}
      {o && outlookCount > 0 && (
        <Card title={<span className="flex items-center gap-2"><AlertTriangle className="size-4 text-amber-600" /> Needs attention in the next 60 days</span>} action={canContracts ? <Btn size="sm" variant="ghost" onClick={runReminders}>Send reminders now</Btn> : undefined}>
          <div className="grid gap-3 text-sm md:grid-cols-3">
            <OutlookList title="Contracts ending" items={o.contracts.map((c) => ({ key: c.id, to: `/admin/clients/${c.client_id}`, main: `${c.reference} · ${c.title}`, sub: `${c.client_name} · ends ${fmtDate(c.end_date)}${c.auto_renew ? ' · auto-renews' : ''}` }))} />
            <OutlookList title="Purchase orders" items={o.purchaseOrders.map((p) => ({ key: p.id, to: `/admin/clients/${p.client_id}`, main: p.po_number, sub: `${p.client_name} · ${fmtMoney(p.consumed_minor, p.currency)} of ${fmtMoney(p.amount_minor, p.currency)} used${p.end_date ? ` · ends ${fmtDate(p.end_date)}` : ''}` }))} />
            <OutlookList title="Projects ending" items={o.projects.map((p) => ({ key: p.id, to: '/admin/projects', main: `${p.reference} · ${p.name}`, sub: `${p.client_name} · ends ${fmtDate(p.end_date)}` }))} />
          </div>
        </Card>
      )}
      <Card>
        <form className="mb-3 flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); setF({ ...f, page: 1, q }) }}>
          <In aria-label="Search clients" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, group, industry, city…" className="!w-72" />
          <Sel aria-label="Status" value={f.status ?? ''} onChange={(e) => setF({ ...f, page: 1, status: (e.target.value || undefined) as ClientStatus | undefined })} className="!w-auto"><option value="">All statuses</option>{CLIENT_STATUSES.map((s) => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}</Sel>
          <Btn type="submit" variant="secondary" size="sm">Search</Btn>
        </form>
        <Table head={['Reference', 'Client', 'Industry', 'Location', 'Terms', 'Status', 'Entities', 'Contracts', 'Projects', 'Open roles', 'Owner']} empty={canManage ? 'No clients yet. Create one, or convert an employer enquiry from the Enquiries page.' : 'No clients yet.'}>
          {data?.items.map((c: Client) => (
            <tr key={c.id} className="cursor-pointer border-t border-line hover:bg-sand/40" onClick={() => nav(`/admin/clients/${c.id}`)}>
              <Td className="font-mono text-xs">{c.reference}</Td>
              <Td><Link className="font-semibold hover:underline" to={`/admin/clients/${c.id}`} onClick={(e) => e.stopPropagation()}>{c.name}</Link>{c.corporate_group && <div className="text-[11px] text-stone">{c.corporate_group}</div>}</Td>
              <Td className="text-sm">{c.industry ?? '—'}</Td>
              <Td className="text-sm">{[c.city, c.country].filter(Boolean).join(', ') || '—'}</Td>
              <Td className="text-xs">{c.payment_terms_days} days · {c.currency}</Td>
              <Td><Badge value={c.status} /></Td>
              <Td className="text-center">{c.entities}</Td>
              <Td className="text-center">{c.active_contracts}</Td>
              <Td className="text-center">{c.open_projects}</Td>
              <Td className="text-center">{c.open_requirements}</Td>
              <Td className="text-sm">{c.owner_name ?? '—'}</Td>
            </tr>
          ))}
        </Table>
        {data && <Pager page={f.page} total={data.total} limit={LIMIT} onPage={(page) => setF({ ...f, page })} />}
      </Card>
      {create && <ClientModal onClose={() => setCreate(false)} onSaved={(c) => { setCreate(false); nav(`/admin/clients/${c.id}`) }} />}
    </div>
  )
}

function OutlookList({ title, items }: { title: string; items: { key: string; to: string; main: string; sub: string }[] }) {
  return (
    <div>
      <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-stone">{title} ({items.length})</div>
      {items.length === 0 ? <div className="text-xs text-stone">Nothing due.</div> : <ul className="grid gap-1.5">{items.map((i) => <li key={i.key}><Link to={i.to} className="font-medium hover:underline">{i.main}</Link><div className="text-xs text-stone">{i.sub}</div></li>)}</ul>}
    </div>
  )
}
