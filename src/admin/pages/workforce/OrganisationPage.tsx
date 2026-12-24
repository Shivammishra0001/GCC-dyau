import { useState, type FormEvent } from 'react'
import { ApiError } from '../../../lib/api'
import { admin, fmtDate, hasRole, type LegalEntity, type LegalEntityInput } from '../../api'
import { useAdminAuth } from '../../auth'
import { Alert, Badge, Btn, Card, F, In, Modal, Table, Td, Toggle, useAsync } from '../../components/ui'

const empty: LegalEntityInput = { code: '', name: '', country: 'IN', state: '', city: '', address: '', taxId: '', registrationNo: '', currency: 'INR', timezone: 'Asia/Kolkata', isActive: true }
const toForm = (e: LegalEntity): LegalEntityInput => ({ code: e.code, name: e.name, country: e.country, state: e.state ?? '', city: e.city ?? '', address: e.address ?? '', taxId: e.tax_id ?? '', registrationNo: e.registration_no ?? '', currency: e.currency, timezone: e.timezone, isActive: e.is_active })

/** GCC's own legal entities: the contracting / employing companies later phases attach employees, projects, payroll and invoices to. */
export function OrganisationPage() {
  const { user } = useAdminAuth()
  const canManage = hasRole(user, 'super_admin', 'admin', 'hr_manager')
  const { data, error, reload } = useAsync(() => admin.entities(true), [])
  const [edit, setEdit] = useState<{ id: string | null; form: LegalEntityInput } | null>(null)
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-display text-2xl text-ink">Organisation</h2>
          <p className="text-sm text-stone">Legal entities that employ staff, sign contracts and issue invoices. Team members can be scoped to one or more entities.</p>
        </div>
        {canManage && <Btn size="sm" onClick={() => setEdit({ id: null, form: empty })}>Add legal entity</Btn>}
      </div>
      {error && <Alert>{error}</Alert>}
      <Card>
        <Table head={['Code', 'Entity', 'Location', 'Tax / registration', 'Currency', 'Scoped users', 'Status', '']} empty="No legal entities yet. Add the company that employs staff and signs client contracts.">
          {(data ?? []).map((e) => (
            <tr key={e.id} className="hover:bg-offwhite">
              <Td className="font-mono text-xs">{e.code}</Td>
              <Td><span className="font-semibold">{e.name}</span><div className="text-xs text-stone">{e.timezone} · updated {fmtDate(e.updated_at)}</div></Td>
              <Td>{[e.city, e.state, e.country].filter(Boolean).join(', ')}</Td>
              <Td className="text-xs">{e.tax_id ?? '—'}{e.registration_no ? ` · ${e.registration_no}` : ''}</Td>
              <Td>{e.currency}</Td>
              <Td>{e.scoped_users ?? 0}</Td>
              <Td>{e.is_active ? <Badge value="connected" label="active" /> : <Badge value="cancelled" label="inactive" />}</Td>
              <Td>{canManage && <Btn size="sm" variant="secondary" onClick={() => setEdit({ id: e.id, form: toForm(e) })}>Edit</Btn>}</Td>
            </tr>
          ))}
        </Table>
      </Card>
      {edit && <EntityModal id={edit.id} initial={edit.form} onClose={() => setEdit(null)} onDone={() => { setEdit(null); reload() }} />}
    </div>
  )
}

function EntityModal({ id, initial, onClose, onDone }: { id: string | null; initial: LegalEntityInput; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState(initial)
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const set = (k: keyof LegalEntityInput) => (e: React.ChangeEvent<HTMLInputElement>) => setF((v) => ({ ...v, [k]: e.target.value }))
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setErr(null); setBusy(true)
    const body = { ...f, code: f.code.toUpperCase(), country: f.country.toUpperCase(), currency: f.currency.toUpperCase(), state: f.state || null, city: f.city || null, address: f.address || null, taxId: f.taxId || null, registrationNo: f.registrationNo || null }
    try { if (id) await admin.updateEntity(id, body); else await admin.createEntity(body); onDone() } catch (e2) { setErr(e2 instanceof ApiError ? e2.message : 'Failed') } finally { setBusy(false) }
  }
  return (
    <Modal open onClose={onClose} title={id ? 'Edit legal entity' : 'Add legal entity'} wide>
      <form onSubmit={submit} className="grid gap-3">
        {err && <Alert>{err}</Alert>}
        <div className="grid gap-3 sm:grid-cols-[8rem_1fr]">
          <F label="Code" hint="e.g. DY-IN"><In required value={f.code} onChange={set('code')} maxLength={12} /></F>
          <F label="Registered name"><In required value={f.name} onChange={set('name')} /></F>
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          <F label="Country (ISO-2)"><In required value={f.country} onChange={set('country')} maxLength={2} /></F>
          <F label="State"><In value={f.state ?? ''} onChange={set('state')} /></F>
          <F label="City"><In value={f.city ?? ''} onChange={set('city')} /></F>
        </div>
        <F label="Registered address"><In value={f.address ?? ''} onChange={set('address')} /></F>
        <div className="grid gap-3 sm:grid-cols-2">
          <F label="Tax identifier" hint="GSTIN / TRN / VAT"><In value={f.taxId ?? ''} onChange={set('taxId')} /></F>
          <F label="Registration number"><In value={f.registrationNo ?? ''} onChange={set('registrationNo')} /></F>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <F label="Functional currency (ISO-3)"><In required value={f.currency} onChange={set('currency')} maxLength={3} /></F>
          <F label="Timezone"><In required value={f.timezone} onChange={set('timezone')} /></F>
        </div>
        <Toggle checked={f.isActive} onChange={(v) => setF((x) => ({ ...x, isActive: v }))} label="Active" hint="Inactive entities stay in history but cannot receive new records." />
        <div className="flex justify-end gap-2"><Btn variant="secondary" type="button" onClick={onClose}>Cancel</Btn><Btn type="submit" disabled={busy}>{id ? 'Save' : 'Create'}</Btn></div>
      </form>
    </Modal>
  )
}
