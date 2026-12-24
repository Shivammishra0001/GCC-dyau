import { useState } from 'react'
import { admin, type ClientDetail, type ClientInput, type Client } from '../../api'
import { Alert, Btn, F, In, Modal, Sel, Ta } from '../../components/ui'
import { CLIENT_STATUSES, CURRENCIES, errMsg, nul, useStaffOptions } from './clientHelpers'


const blank = (): ClientInput => ({ name: '', paymentTermsDays: 30, currency: 'INR', status: 'prospect' })
type ClientRecord = Omit<Client, 'entities' | 'contacts'>
const fromClient = (c: ClientRecord): ClientInput => ({
  name: c.name, corporateGroup: c.corporate_group, industry: c.industry, region: c.region, country: c.country, state: c.state, city: c.city, billingAddress: c.billing_address, website: c.website,
  taxId: c.tax_id, registrationNo: c.registration_no, paymentTermsDays: c.payment_terms_days, currency: c.currency, status: c.status, ownerId: c.owner_id, notes: c.notes,
})

/** Create / edit a client master record. The same form backs the list page and the detail page. */
export function ClientModal({ client, onClose, onSaved }: { client?: ClientRecord | null; onClose: () => void; onSaved: (c: ClientDetail) => void }) {
  const [f, setF] = useState<ClientInput>(client ? fromClient(client) : blank())
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const staff = useStaffOptions()
  const set = <K extends keyof ClientInput>(k: K) => (e: { target: { value: string } }) => setF((p) => ({ ...p, [k]: e.target.value }))
  const setNul = <K extends keyof ClientInput>(k: K) => (e: { target: { value: string } }) => setF((p) => ({ ...p, [k]: nul(e.target.value) }))
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setErr(null)
    const body: ClientInput = { ...f, country: f.country ? f.country.toUpperCase() : null, paymentTermsDays: Number(f.paymentTermsDays), website: f.website || null }
    try { onSaved(client ? await admin.updateClient(client.id, body) : await admin.createClient(body)) } catch (x) { setErr(errMsg(x)) } finally { setBusy(false) }
  }
  return (
    <Modal open onClose={onClose} title={client ? `Edit ${client.name}` : 'New client'} wide>
      <form onSubmit={submit} className="grid gap-3">
        {err && <Alert>{err}</Alert>}
        <div className="grid gap-3 sm:grid-cols-2">
          <F label="Client name" className="sm:col-span-2"><In required minLength={2} value={f.name} onChange={set('name')} placeholder="Legal or trading name" /></F>
          <F label="Corporate group"><In value={f.corporateGroup ?? ''} onChange={setNul('corporateGroup')} /></F>
          <F label="Industry"><In value={f.industry ?? ''} onChange={setNul('industry')} placeholder="Oil & gas, banking, retail…" /></F>
          <F label="Region"><In value={f.region ?? ''} onChange={setNul('region')} placeholder="GCC, India, EMEA" /></F>
          <F label="Country (ISO-2)"><In maxLength={2} value={f.country ?? ''} onChange={setNul('country')} placeholder="AE" /></F>
          <F label="State / emirate"><In value={f.state ?? ''} onChange={setNul('state')} /></F>
          <F label="City"><In value={f.city ?? ''} onChange={setNul('city')} /></F>
          <F label="Billing address" className="sm:col-span-2"><Ta value={f.billingAddress ?? ''} onChange={setNul('billingAddress')} className="!min-h-16" /></F>
          <F label="Website"><In type="url" value={f.website ?? ''} onChange={setNul('website')} placeholder="https://" /></F>
          <F label="Tax ID (VAT / GST / TRN)"><In value={f.taxId ?? ''} onChange={setNul('taxId')} /></F>
          <F label="Registration number"><In value={f.registrationNo ?? ''} onChange={setNul('registrationNo')} /></F>
          <F label="Payment terms (days)"><In type="number" min={0} max={365} value={f.paymentTermsDays} onChange={(e) => setF((p) => ({ ...p, paymentTermsDays: Number(e.target.value) }))} /></F>
          <F label="Default currency"><Sel value={f.currency} onChange={set('currency')}>{CURRENCIES.map((c) => <option key={c}>{c}</option>)}</Sel></F>
          <F label="Status"><Sel value={f.status} onChange={set('status')}>{CLIENT_STATUSES.map((s) => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}</Sel></F>
          <F label="Account owner"><Sel value={f.ownerId ?? ''} onChange={setNul('ownerId')}><option value="">Unassigned</option>{(staff.data ?? []).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</Sel></F>
          <F label="Notes" className="sm:col-span-2"><Ta value={f.notes ?? ''} onChange={setNul('notes')} className="!min-h-16" /></F>
        </div>
        <div className="flex justify-end gap-2"><Btn type="button" variant="secondary" onClick={onClose}>Cancel</Btn><Btn type="submit" disabled={busy}>{busy ? 'Saving…' : client ? 'Save changes' : 'Create client'}</Btn></div>
      </form>
    </Modal>
  )
}
