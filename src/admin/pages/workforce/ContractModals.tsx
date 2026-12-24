import { Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { admin, engagementLabels, type BillingCycle, type ClientDetail, type Contract, type ContractInput, type ContractKind, type ContractStatus, type EngagementType, type LegalEntity, type PurchaseOrderInput, type RateCardInput, type RateUnit } from '../../api'
import { Alert, Btn, F, In, Modal, Sel, Ta, Toggle, useAsync } from '../../components/ui'
import { CONTRACT_KINDS, CONTRACT_STATUSES, CURRENCIES, errMsg, kindLabels, nul, num } from './clientHelpers'

const BILLING_CYCLES: BillingCycle[] = ['weekly', 'fortnightly', 'monthly', 'milestone', 'on_placement']
const RATE_UNITS: RateUnit[] = ['hour', 'day', 'month', 'milestone', 'placement']
const ENGAGEMENTS = Object.keys(engagementLabels) as EngagementType[]
/** Mirrors FROZEN_WHEN_ACTIVE on the server: once a contract leaves draft these need an amendment, not an edit. */
const FROZEN: (keyof ContractInput)[] = ['currency', 'engagementType', 'paymentTermsDays', 'billingCycle', 'timesheetRequired', 'leaveBillable', 'overtimePolicy', 'placementFeePercent', 'placementFee', 'guaranteeDays', 'commercialTerms', 'clientId', 'legalEntityId', 'kind']

const blankContract = (client: ClientDetail, legalEntityId: string): ContractInput => ({
  clientId: client.id, clientEntityId: client.entities.find((e) => e.is_billing_default)?.id ?? null, legalEntityId, kind: 'msa', title: '', status: 'draft', autoRenew: false, renewalNoticeDays: 60,
  currency: client.currency, paymentTermsDays: client.payment_terms_days, timesheetRequired: true, leaveBillable: false,
})
const fromContract = (c: Contract): ContractInput => ({
  clientId: c.client_id, clientEntityId: c.client_entity_id, legalEntityId: c.legal_entity_id, parentId: c.parent_id, kind: c.kind, title: c.title, externalReference: c.external_reference, status: c.status, engagementType: c.engagement_type,
  startDate: c.start_date, endDate: c.end_date, autoRenew: c.auto_renew, renewalNoticeDays: c.renewal_notice_days, currency: c.currency, paymentTermsDays: c.payment_terms_days, billingCycle: c.billing_cycle, timesheetRequired: c.timesheet_required, leaveBillable: c.leave_billable,
  overtimePolicy: c.overtime_policy, placementFeePercent: c.placement_fee_percent == null ? null : Number(c.placement_fee_percent), placementFee: c.placement_fee_minor == null ? null : minorToAmount(c.placement_fee_minor, c.currency), guaranteeDays: c.guarantee_days, commercialTerms: c.commercial_terms, notes: c.notes,
})
const minorToAmount = (minor: string, currency: string) => { const d = ['BHD', 'KWD', 'OMR', 'IQD', 'JOD'].includes(currency) ? 3 : ['JPY', 'KRW'].includes(currency) ? 0 : 2; return (Number(minor) / 10 ** d).toFixed(d) }

/** Create a contract (MSA / SOW / amendment) or edit one. Edits send only changed fields so frozen terms on a live contract are left alone. */
export function ContractModal({ client, contracts, contract, onClose, onSaved }: { client: ClientDetail; contracts: Contract[]; contract?: Contract | null; onClose: () => void; onSaved: () => void }) {
  const entities = useAsync(() => admin.entities(), [])
  const [f, setF] = useState<ContractInput>(contract ? fromContract(contract) : blankContract(client, ''))
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const frozen = !!contract && contract.status !== 'draft'
  const dis = (k: keyof ContractInput) => frozen && FROZEN.includes(k)
  const up = <K extends keyof ContractInput>(k: K, v: ContractInput[K]) => setF((p) => ({ ...p, [k]: v }))
  const txt = <K extends keyof ContractInput>(k: K) => (e: { target: { value: string } }) => up(k, nul(e.target.value) as ContractInput[K])
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setErr(null)
    try {
      if (!f.legalEntityId) throw new Error('Choose the DYAU legal entity that signs this contract.')
      if (contract) {
        const base = fromContract(contract)
        const patch = Object.fromEntries((Object.keys(f) as (keyof ContractInput)[]).filter((k) => JSON.stringify(f[k] ?? null) !== JSON.stringify(base[k] ?? null)).map((k) => [k, f[k]]))
        await admin.updateContract(contract.id, patch)
      } else await admin.createContract(f)
      onSaved()
    } catch (x) { setErr(x instanceof Error && !('status' in x) ? x.message : errMsg(x)) } finally { setBusy(false) }
  }
  const ents: LegalEntity[] = entities.data ?? []
  return (
    <Modal open onClose={onClose} title={contract ? `Edit ${contract.reference}` : `New contract for ${client.name}`} wide>
      <form onSubmit={submit} className="grid gap-3">
        {err && <Alert>{err}</Alert>}
        {frozen && <Alert kind="info">This contract is {contract?.status}. Commercial terms are frozen; change dates, status, notes or record an amendment.</Alert>}
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <F label="Title" className="sm:col-span-2"><In required minLength={2} value={f.title} onChange={(e) => up('title', e.target.value)} placeholder="Master Services Agreement 2026" /></F>
          <F label="Kind"><Sel disabled={dis('kind')} value={f.kind} onChange={(e) => up('kind', e.target.value as ContractKind)}>{CONTRACT_KINDS.map((k) => <option key={k} value={k}>{kindLabels[k]}</option>)}</Sel></F>
          <F label="DYAU legal entity" hint="Scopes who can see this contract"><Sel required disabled={dis('legalEntityId')} value={f.legalEntityId} onChange={(e) => up('legalEntityId', e.target.value)}><option value="">Select…</option>{ents.map((x) => <option key={x.id} value={x.id}>{x.code} · {x.name}</option>)}</Sel></F>
          <F label="Client entity"><Sel value={f.clientEntityId ?? ''} onChange={txt('clientEntityId')}><option value="">Parent client</option>{client.entities.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Sel></F>
          <F label="Parent contract" hint="For SOWs and amendments"><Sel value={f.parentId ?? ''} onChange={txt('parentId')}><option value="">None</option>{contracts.filter((x) => x.id !== contract?.id).map((x) => <option key={x.id} value={x.id}>{x.reference} · {x.title}</option>)}</Sel></F>
          <F label="External reference"><In value={f.externalReference ?? ''} onChange={txt('externalReference')} placeholder="Client's contract number" /></F>
          <F label="Status"><Sel value={f.status} onChange={(e) => up('status', e.target.value as ContractStatus)}>{CONTRACT_STATUSES.map((s) => <option key={s}>{s}</option>)}</Sel></F>
          <F label="Engagement model"><Sel disabled={dis('engagementType')} value={f.engagementType ?? ''} onChange={txt('engagementType')}><option value="">Not fixed</option>{ENGAGEMENTS.map((x) => <option key={x} value={x}>{engagementLabels[x]}</option>)}</Sel></F>
          <F label="Start date"><In type="date" value={f.startDate ?? ''} onChange={txt('startDate')} /></F>
          <F label="End date"><In type="date" value={f.endDate ?? ''} onChange={txt('endDate')} /></F>
          <F label="Renewal notice (days)"><In type="number" min={0} max={365} value={f.renewalNoticeDays} onChange={(e) => up('renewalNoticeDays', Number(e.target.value))} /></F>
          <div className="self-end pb-1"><Toggle checked={f.autoRenew} onChange={(v) => up('autoRenew', v)} label="Auto-renews" /></div>
          <F label="Currency"><Sel disabled={dis('currency')} value={f.currency} onChange={(e) => up('currency', e.target.value)}>{CURRENCIES.map((c) => <option key={c}>{c}</option>)}</Sel></F>
          <F label="Payment terms (days)"><In type="number" min={0} max={365} disabled={dis('paymentTermsDays')} value={f.paymentTermsDays ?? ''} onChange={(e) => up('paymentTermsDays', num(e.target.value))} /></F>
          <F label="Billing cycle"><Sel disabled={dis('billingCycle')} value={f.billingCycle ?? ''} onChange={txt('billingCycle')}><option value="">Not set</option>{BILLING_CYCLES.map((b) => <option key={b} value={b}>{b.replace('_', ' ')}</option>)}</Sel></F>
          <div className="self-end pb-1"><Toggle checked={f.timesheetRequired} onChange={(v) => !dis('timesheetRequired') && up('timesheetRequired', v)} label="Timesheets required" /></div>
          <div className="self-end pb-1"><Toggle checked={f.leaveBillable} onChange={(v) => !dis('leaveBillable') && up('leaveBillable', v)} label="Leave is billable" /></div>
          <F label="Placement fee %"><In type="number" min={0} max={100} step="0.01" disabled={dis('placementFeePercent')} value={f.placementFeePercent ?? ''} onChange={(e) => up('placementFeePercent', num(e.target.value))} /></F>
          <F label={`Fixed placement fee (${f.currency})`}><In inputMode="decimal" disabled={dis('placementFee')} value={f.placementFee ?? ''} onChange={txt('placementFee')} placeholder="12500.50" /></F>
          <F label="Guarantee period (days)"><In type="number" min={0} max={730} disabled={dis('guaranteeDays')} value={f.guaranteeDays ?? ''} onChange={(e) => up('guaranteeDays', num(e.target.value))} /></F>
          <F label="Overtime policy" className="sm:col-span-2 lg:col-span-3"><In disabled={dis('overtimePolicy')} value={f.overtimePolicy ?? ''} onChange={txt('overtimePolicy')} placeholder="e.g. 1.25× after 8 hours, 1.5× on Fridays, per client policy" /></F>
          <F label="Commercial terms" className="sm:col-span-2 lg:col-span-3"><Ta disabled={dis('commercialTerms')} value={f.commercialTerms ?? ''} onChange={txt('commercialTerms')} /></F>
          <F label="Internal notes" className="sm:col-span-2 lg:col-span-3"><Ta value={f.notes ?? ''} onChange={txt('notes')} className="!min-h-16" /></F>
        </div>
        <div className="flex justify-end gap-2"><Btn type="button" variant="secondary" onClick={onClose}>Cancel</Btn><Btn type="submit" disabled={busy}>{busy ? 'Saving…' : contract ? 'Save changes' : 'Create contract'}</Btn></div>
      </form>
    </Modal>
  )
}

type LineDraft = { roleTitle: string; level: string; location: string; unit: RateUnit; billRate: string; costRate: string; overtimeMultiplier: string }
const blankLine = (): LineDraft => ({ roleTitle: '', level: '', location: '', unit: 'month', billRate: '', costRate: '', overtimeMultiplier: '' })

/** A new rate card version. Publishing it supersedes the current active card from the effective date; history is kept. */
export function RateCardModal({ contract, onClose, onSaved }: { contract: Contract; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState('')
  const [from, setFrom] = useState('')
  const [notes, setNotes] = useState('')
  const [lines, setLines] = useState<LineDraft[]>([blankLine()])
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const setLine = (i: number, k: keyof LineDraft, v: string) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, [k]: v } : l)))
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setErr(null)
    const body: RateCardInput = { name, effectiveFrom: from, currency: contract.currency, notes: nul(notes), lines: lines.map((l) => ({ roleTitle: l.roleTitle, level: nul(l.level), location: nul(l.location), unit: l.unit, billRate: l.billRate.trim(), costRate: nul(l.costRate), overtimeMultiplier: num(l.overtimeMultiplier) })) }
    try { await admin.createRateCard(contract.id, body); onSaved() } catch (x) { setErr(errMsg(x)) } finally { setBusy(false) }
  }
  return (
    <Modal open onClose={onClose} title={`New rate card · ${contract.reference}`} wide>
      <form onSubmit={submit} className="grid gap-3">
        {err && <Alert>{err}</Alert>}
        <div className="grid gap-3 sm:grid-cols-3">
          <F label="Name"><In required minLength={2} value={name} onChange={(e) => setName(e.target.value)} placeholder="2027 rates" /></F>
          <F label="Effective from" hint="Must be after the current card's start"><In required type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></F>
          <F label="Currency"><In disabled value={contract.currency} /></F>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr className="text-left text-xs uppercase tracking-wide text-stone"><th className="px-1 py-1">Role</th><th className="px-1">Level</th><th className="px-1">Location</th><th className="px-1">Unit</th><th className="px-1">Bill rate</th><th className="px-1">Cost rate</th><th className="px-1">OT ×</th><th /></tr></thead>
            <tbody>
              {lines.map((l, i) => (
                <tr key={i}>
                  <Cell><In required minLength={2} value={l.roleTitle} onChange={(e) => setLine(i, 'roleTitle', e.target.value)} placeholder="Senior Java Developer" /></Cell>
                  <Cell><In value={l.level} onChange={(e) => setLine(i, 'level', e.target.value)} className="!w-24" /></Cell>
                  <Cell><In value={l.location} onChange={(e) => setLine(i, 'location', e.target.value)} className="!w-28" /></Cell>
                  <Cell><Sel value={l.unit} onChange={(e) => setLine(i, 'unit', e.target.value)} className="!w-28">{RATE_UNITS.map((u) => <option key={u}>{u}</option>)}</Sel></Cell>
                  <Cell><In required inputMode="decimal" pattern="^\d+(\.\d+)?$" value={l.billRate} onChange={(e) => setLine(i, 'billRate', e.target.value)} className="!w-28" placeholder="1800.00" /></Cell>
                  <Cell><In inputMode="decimal" pattern="^\d+(\.\d+)?$" value={l.costRate} onChange={(e) => setLine(i, 'costRate', e.target.value)} className="!w-28" /></Cell>
                  <Cell><In type="number" min={1} max={5} step="0.05" value={l.overtimeMultiplier} onChange={(e) => setLine(i, 'overtimeMultiplier', e.target.value)} className="!w-20" /></Cell>
                  <Cell>{lines.length > 1 && <button type="button" aria-label="Remove line" onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))} className="rounded p-1 text-stone hover:text-red-600"><Trash2 className="size-4" /></button>}</Cell>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div><Btn type="button" variant="ghost" size="sm" onClick={() => setLines((ls) => [...ls, blankLine()])}><Plus className="size-3.5" /> Add line</Btn></div>
        <F label="Notes"><Ta value={notes} onChange={(e) => setNotes(e.target.value)} className="!min-h-14" /></F>
        <div className="flex justify-end gap-2"><Btn type="button" variant="secondary" onClick={onClose}>Cancel</Btn><Btn type="submit" disabled={busy}>{busy ? 'Publishing…' : 'Publish rate card'}</Btn></div>
      </form>
    </Modal>
  )
}
const Cell = ({ children }: { children: React.ReactNode }) => <td className="px-1 py-1 align-top">{children}</td>

/** A client purchase order; amount and currency are fixed once created (raise a new PO instead). */
export function PurchaseOrderModal({ client, contracts, onClose, onSaved }: { client: ClientDetail; contracts: Contract[]; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<PurchaseOrderInput>({ clientId: client.id, contractId: contracts.find((c) => c.status === 'active')?.id ?? null, poNumber: '', amount: '', currency: client.currency, alertThresholdPercent: 80 })
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const up = <K extends keyof PurchaseOrderInput>(k: K, v: PurchaseOrderInput[K]) => setF((p) => ({ ...p, [k]: v }))
  const submit = async (e: React.FormEvent) => { e.preventDefault(); setBusy(true); setErr(null); try { await admin.createPurchaseOrder({ ...f, amount: f.amount.trim() }); onSaved() } catch (x) { setErr(errMsg(x)) } finally { setBusy(false) } }
  return (
    <Modal open onClose={onClose} title={`New purchase order · ${client.name}`}>
      <form onSubmit={submit} className="grid gap-3">
        {err && <Alert>{err}</Alert>}
        <div className="grid gap-3 sm:grid-cols-2">
          <F label="PO number"><In required value={f.poNumber} onChange={(e) => up('poNumber', e.target.value)} /></F>
          <F label="Contract"><Sel value={f.contractId ?? ''} onChange={(e) => up('contractId', nul(e.target.value))}><option value="">Not linked</option>{contracts.map((c) => <option key={c.id} value={c.id}>{c.reference} · {c.title}</option>)}</Sel></F>
          <F label="Amount"><In required inputMode="decimal" pattern="^\d+(\.\d+)?$" value={f.amount as string} onChange={(e) => up('amount', e.target.value)} placeholder="250000.00" /></F>
          <F label="Currency"><Sel value={f.currency} onChange={(e) => up('currency', e.target.value)}>{CURRENCIES.map((c) => <option key={c}>{c}</option>)}</Sel></F>
          <F label="Start date"><In type="date" value={f.startDate ?? ''} onChange={(e) => up('startDate', nul(e.target.value))} /></F>
          <F label="End date"><In type="date" value={f.endDate ?? ''} onChange={(e) => up('endDate', nul(e.target.value))} /></F>
          <F label="Alert when consumed (%)"><In type="number" min={1} max={100} value={f.alertThresholdPercent ?? 80} onChange={(e) => up('alertThresholdPercent', Number(e.target.value))} /></F>
          <F label="Notes" className="sm:col-span-2"><Ta value={f.notes ?? ''} onChange={(e) => up('notes', nul(e.target.value))} className="!min-h-14" /></F>
        </div>
        <div className="flex justify-end gap-2"><Btn type="button" variant="secondary" onClick={onClose}>Cancel</Btn><Btn type="submit" disabled={busy}>{busy ? 'Saving…' : 'Create PO'}</Btn></div>
      </form>
    </Modal>
  )
}
