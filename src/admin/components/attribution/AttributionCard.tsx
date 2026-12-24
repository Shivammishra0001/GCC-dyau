import { Sparkles, UserCheck } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'
import { admin, channelLabel, fmtDate, hasRole, type Attribution, type CandidateAiSummary } from '../../api'
import { ApiError } from '../../../lib/api'
import { useAdminAuth } from '../../auth'
import { Alert, Badge, Btn, Card, F, In, Modal, Sel, useAsync } from '../ui'

/**
 * Who brought this candidate in (first touch, frozen) and who works them now (assignment). Corrections are audited and
 * limited to HR / admins; the full history is shown so a dispute can be settled from the record, not from memory.
 */
export function AttributionCard({ candidateId, recruiters, canManage }: { candidateId: string; recruiters: { id: string; name: string }[]; canManage: boolean }) {
  const { user } = useAdminAuth()
  const canCorrect = hasRole(user, 'super_admin', 'admin', 'hr_manager')
  const { data, error, reload } = useAsync(() => admin.attribution(candidateId), [candidateId])
  const [modal, setModal] = useState<'correct' | 'assign' | null>(null)
  const [flash, setFlash] = useState<string | null>(null)
  return (
    <Card title="Ownership" action={<span className="flex gap-2">
      {canManage && <Btn size="sm" variant="secondary" onClick={() => setModal('assign')}>Assign</Btn>}
      {canCorrect && <Btn size="sm" variant="secondary" onClick={() => setModal('correct')}>Correct</Btn>}
    </span>}>
      {error && <Alert>{error}</Alert>}
      {flash && <Alert kind="success">{flash}</Alert>}
      {data && <Body a={data} />}
      {data && modal && <OwnershipModal kind={modal} a={data} candidateId={candidateId} recruiters={recruiters} onClose={() => setModal(null)} onDone={(m) => { setModal(null); setFlash(m); reload() }} />}
    </Card>
  )
}

function Body({ a }: { a: Attribution }) {
  return (
    <div className="grid gap-3 text-sm">
      <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
        <div><dt className="text-xs text-stone">Sourced by</dt><dd className="font-semibold">{a.sourced_by_name ?? <span className="font-normal text-stone">No recruiter credit</span>}{a.sourced_by_active === false && <span className="ml-1 text-xs text-stone">(inactive)</span>}</dd></div>
        <div><dt className="text-xs text-stone">First touch</dt><dd>{channelLabel(a.acquisition_channel)}{a.referral_label ? ` · ${a.referral_label}` : ''}<div className="text-xs text-stone">{fmtDate(a.sourced_at, true)}</div></dd></div>
        <div><dt className="text-xs text-stone">Currently assigned</dt><dd>{a.assigned_name ?? <span className="text-stone">Unassigned</span>}</dd></div>
        <div><dt className="text-xs text-stone">Placements</dt><dd>{a.placements.length === 0 ? <span className="text-stone">None</span> : a.placements.map((p) => <Link key={p.id} to="/admin/placements" className="mr-2 underline">{p.reference}</Link>)}</dd></div>
      </dl>
      {a.history.length > 0 && (
        <details className="text-xs">
          <summary className="cursor-pointer text-stone">History ({a.history.length})</summary>
          <ul className="mt-2 divide-y divide-line">
            {a.history.map((h) => (
              <li key={h.id} className="flex flex-wrap items-baseline gap-x-2 py-1.5">
                <Badge value={h.kind} />
                <span>{h.field === 'assigned_recruiter_id' ? 'Assigned' : 'Sourced by'}: {h.from_name ?? 'nobody'} → {h.to_name ?? 'nobody'}</span>
                {h.reason && <span className="text-stone">· {h.reason}</span>}
                <span className="ml-auto text-stone">{h.changed_by_name ?? 'system'} · {fmtDate(h.created_at, true)}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  )
}

function OwnershipModal({ kind, a, candidateId, recruiters, onClose, onDone }: { kind: 'correct' | 'assign'; a: Attribution; candidateId: string; recruiters: { id: string; name: string }[]; onClose: () => void; onDone: (msg: string) => void }) {
  const [who, setWho] = useState<string>((kind === 'correct' ? a.sourced_by : a.assigned_recruiter_id) ?? '')
  const [reason, setReason] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setErr(null)
    try {
      if (kind === 'correct') await admin.correctOwnership(candidateId, who || null, reason)
      else await admin.assignCandidate(candidateId, who || null, reason || undefined)
      onDone(kind === 'correct' ? 'Sourcing credit corrected and recorded in the history.' : 'Recruiter assignment updated.')
    } catch (x) { setErr(x instanceof ApiError ? x.message : String(x)) } finally { setBusy(false) }
  }
  return (
    <Modal open onClose={onClose} title={kind === 'correct' ? 'Correct sourcing credit' : 'Assign recruiter'}>
      <form onSubmit={submit} className="grid gap-3">
        {kind === 'correct' && <p className="text-xs text-stone">The original sourcing recruiter is fixed at first touch. Change it only when the record is wrong; the reason is kept with the change.</p>}
        <F label={kind === 'correct' ? 'Sourced by' : 'Assigned recruiter'}><Sel value={who} onChange={(e) => setWho(e.target.value)}><option value="">{kind === 'correct' ? 'No recruiter credit' : 'Unassigned'}</option>{recruiters.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</Sel></F>
        <F label="Reason" hint={kind === 'correct' ? 'required, at least 5 characters' : 'optional'}><In value={reason} onChange={(e) => setReason(e.target.value)} required={kind === 'correct'} minLength={kind === 'correct' ? 5 : undefined} maxLength={400} /></F>
        {err && <Alert>{err}</Alert>}
        <div className="flex justify-end gap-2"><Btn type="button" variant="secondary" onClick={onClose}>Cancel</Btn><Btn type="submit" disabled={busy}><UserCheck className="size-3.5" /> {busy ? 'Saving…' : 'Save'}</Btn></div>
      </form>
    </Modal>
  )
}

/** AI-drafted profile summary: generated on request, labelled with model and time, never used to decide anything. */
export function AiSummaryCard({ candidateId, initial, canManage }: { candidateId: string; initial: CandidateAiSummary | null; canManage: boolean }) {
  const [s, setS] = useState<CandidateAiSummary | null>(initial)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const run = async () => {
    setBusy(true); setErr(null)
    try { setS(await admin.candidateAiSummary(candidateId)) } catch (x) { setErr(x instanceof ApiError ? x.message : String(x)) } finally { setBusy(false) }
  }
  return (
    <Card title="AI summary" action={canManage && <Btn size="sm" variant="secondary" onClick={run} disabled={busy}><Sparkles className="size-3.5" /> {busy ? 'Drafting…' : s ? 'Redraft' : 'Draft summary'}</Btn>}>
      {err && <Alert>{err}</Alert>}
      {!s && !err && <p className="text-sm text-stone">No summary drafted yet. The draft is written from the stored profile only and is a reading aid, not an assessment.</p>}
      {s && (
        <div className="grid gap-2 text-sm">
          <p className="whitespace-pre-line">{s.summary}</p>
          {s.strengths.length > 0 && <div><p className="text-xs font-semibold uppercase tracking-wide text-stone">Strengths</p><ul className="list-disc pl-5">{s.strengths.map((x, i) => <li key={i}>{x}</li>)}</ul></div>}
          {s.gaps.length > 0 && <div><p className="text-xs font-semibold uppercase tracking-wide text-stone">To verify</p><ul className="list-disc pl-5">{s.gaps.map((x, i) => <li key={i}>{x}</li>)}</ul></div>}
          {s.suggested_roles.length > 0 && <p className="text-xs text-stone">Suggested roles: {s.suggested_roles.join(' · ')}</p>}
          <p className="text-[11px] text-stone">Draft by {s.model} · {fmtDate(s.generated_at, true)}</p>
        </div>
      )}
    </Card>
  )
}
