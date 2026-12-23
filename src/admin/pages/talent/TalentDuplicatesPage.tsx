import { GitMerge, RotateCcw, X } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'
import { ApiError } from '../../../lib/api'
import { admin, fmtDate, type DuplicatePair, type DuplicateSide } from '../../api'
import { useAdminAuth } from '../../auth'
import { Alert, Badge, Btn, Card, Modal, Pager, Sel, useAsync } from '../../components/ui'

/**
 * Duplicate review. Pairs are flagged automatically (same file, phone or LinkedIn); every decision — merge, dismiss,
 * undo — is a recruiter/administrator action and is recorded. Merging keeps the chosen record and archives the other
 * as a pointer with a full snapshot for undo.
 */
export function TalentDuplicatesPage() {
  const { user } = useAdminAuth()
  const canMerge = Boolean(user && ['super_admin', 'admin'].includes(user.role))
  const canManage = Boolean(user && ['super_admin', 'admin', 'recruiter'].includes(user.role))
  const [page, setPage] = useState(1)
  const [status, setStatus] = useState('pending')
  const { data, error, reload } = useAsync(() => admin.talentDuplicates({ page, status: status || undefined }), [page, status])
  const [flash, setFlash] = useState<{ kind: 'success' | 'error'; text: string } | null>(null)
  const [merging, setMerging] = useState<DuplicatePair | null>(null)
  const act = async (fn: () => Promise<unknown>, ok: string) => { try { await fn(); setFlash({ kind: 'success', text: ok }); reload() } catch (e) { setFlash({ kind: 'error', text: e instanceof ApiError ? e.message : String(e) }) } }
  return (
    <div className="grid gap-4">
      <div>
        <h2 className="font-display text-2xl text-ink">Duplicates</h2>
        <p className="text-sm text-stone">Possible duplicate records detected by file checksum, phone number or LinkedIn URL. Nothing is merged without a decision here.</p>
      </div>
      {flash && <Alert kind={flash.kind}>{flash.text}</Alert>}
      {error && <Alert>{error}</Alert>}
      <Card title={`${data?.total ?? 0} pair${data?.total === 1 ? '' : 's'}`} action={<Sel aria-label="Filter" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1) }} className="!w-auto !py-1 text-xs"><option value="pending">Pending</option><option value="merged">Merged</option><option value="dismissed">Dismissed</option><option value="">All</option></Sel>}>
        {data && data.items.length === 0 && <p className="text-sm text-stone">No {status || ''} duplicate pairs.</p>}
        <ul className="grid gap-3">
          {(data?.items ?? []).map((d) => (
            <li key={d.id} className="rounded-xl border border-line p-3">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="text-stone">Matched on <strong className="text-ink">{d.reasons.join(', ')}</strong> · {fmtDate(d.created_at, true)}</span>
                <span className="flex items-center gap-2"><Badge value={d.status} />{d.resolved_by && <span className="text-stone">by {d.resolved_by} · {fmtDate(d.resolved_at, true)}</span>}</span>
              </div>
              <div className="grid gap-2 md:grid-cols-2"><Side s={d.a} /><Side s={d.b} /></div>
              {d.status === 'pending' && canManage && (
                <div className="mt-2 flex flex-wrap justify-end gap-2">
                  <Btn size="sm" variant="secondary" onClick={() => act(() => admin.talentDismissDuplicate(d.id), 'Marked as not a duplicate.')}><X className="size-3.5" /> Not a duplicate</Btn>
                  {canMerge && <Btn size="sm" onClick={() => setMerging(d)}><GitMerge className="size-3.5" /> Merge…</Btn>}
                </div>
              )}
            </li>
          ))}
        </ul>
        <Pager page={page} total={data?.total ?? 0} limit={25} onPage={setPage} />
      </Card>
      {data && data.merges.length > 0 && (
        <Card title="Merge history">
          <ul className="grid gap-1 text-sm">
            {data.merges.map((m) => (
              <li key={m.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-line py-1.5 first:border-0">
                <span><span className="text-stone">{m.merged_name ?? m.merged_id}</span> <span className="font-mono text-[11px] text-stone">{m.merged_reference}</span> → <Link className="font-semibold hover:underline" to={`/admin/talent/candidates/${m.primary_id}`}>{m.primary_name}</Link> <span className="font-mono text-[11px] text-stone">{m.primary_reference}</span><span className="text-xs text-stone"> · {m.merged_by ?? 'system'} · {fmtDate(m.created_at, true)}</span></span>
                {m.undone_at ? <span className="text-xs text-stone">undone {fmtDate(m.undone_at, true)}</span> : canMerge && <Btn size="sm" variant="secondary" onClick={() => act(() => admin.talentUndoMerge(m.id), 'Merge undone; both records are active again.')}><RotateCcw className="size-3.5" /> Undo</Btn>}
              </li>
            ))}
          </ul>
        </Card>
      )}
      <MergeModal pair={merging} onClose={() => setMerging(null)} onDone={(msg) => { setMerging(null); setFlash({ kind: 'success', text: msg }); reload() }} />
    </div>
  )
}

function Side({ s }: { s: DuplicateSide }) {
  return (
    <div className="rounded-lg bg-offwhite p-2 text-sm">
      <Link className="font-semibold hover:underline" to={`/admin/talent/candidates/${s.id}`}>{s.full_name}</Link> <span className="font-mono text-[11px] text-stone">{s.reference}</span>{s.merged_into && <span className="ml-1 text-[11px] text-stone">(merged)</span>}
      <div className="text-xs text-stone">{s.email}{s.phone ? ` · ${s.phone}` : ''}</div>
      <div className="text-xs text-stone">{[s.current_designation, s.location].filter(Boolean).join(' · ') || '—'}</div>
      <div className="text-[11px] text-stone">{s.resumes} CV{s.resumes === 1 ? '' : 's'} · {s.applications} application{s.applications === 1 ? '' : 's'} · added {fmtDate(s.created_at)}</div>
    </div>
  )
}

function MergeModal({ pair, onClose, onDone }: { pair: DuplicatePair | null; onClose: () => void; onDone: (msg: string) => void }) {
  const [primary, setPrimary] = useState<'a' | 'b'>('a')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  if (!pair) return null
  const keep = primary === 'a' ? pair.a : pair.b
  const drop = primary === 'a' ? pair.b : pair.a
  const go = async () => {
    setBusy(true); setErr(null)
    try { await admin.talentMerge(keep.id, drop.id); onDone(`Merged ${drop.full_name} into ${keep.full_name}. You can undo this from the merge history.`) } catch (e) { setErr(e instanceof ApiError ? e.message : String(e)) } finally { setBusy(false) }
  }
  return (
    <Modal open onClose={onClose} title="Merge duplicate records">
      <div className="grid gap-3 text-sm">
        {err && <Alert>{err}</Alert>}
        <p className="text-stone">Choose the record to keep. CVs, applications, notes, tags, pools and history from the other record move to it; its empty fields are filled from the other; the other record is archived with a pointer. Verified fields on the kept record are never changed.</p>
        <div className="grid gap-2 md:grid-cols-2">
          {(['a', 'b'] as const).map((k) => { const s = pair[k]; return (
            <label key={k} className={`cursor-pointer rounded-lg border p-2 ${primary === k ? 'border-ink ring-2 ring-orange/30' : 'border-line'}`}>
              <input type="radio" name="primary" className="mr-2" checked={primary === k} onChange={() => setPrimary(k)} /><span className="font-semibold">Keep {s.full_name}</span>
              <div className="pl-5 text-xs text-stone">{s.reference} · {s.email} · {s.resumes} CV(s) · {s.applications} application(s) · added {fmtDate(s.created_at)}</div>
            </label>
          ) })}
        </div>
        <div className="flex justify-end gap-2"><Btn variant="secondary" onClick={onClose}>Cancel</Btn><Btn onClick={go} disabled={busy}>{busy ? 'Merging…' : `Merge into ${keep.full_name}`}</Btn></div>
      </div>
    </Modal>
  )
}
