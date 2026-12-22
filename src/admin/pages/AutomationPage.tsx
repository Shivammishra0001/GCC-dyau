import { useEffect, useState } from 'react'
import { ApiError } from '../../lib/api'
import { admin, fmtDate, type AutomationSettings } from '../api'
import { Alert, Badge, Btn, Card, F, In, Pager, Sel, Table, Td, Toggle, useAsync } from '../components/ui'

const weightKeys: { k: keyof AutomationSettings['weights']; l: string }[] = [{ k: 'mandatorySkills', l: 'Mandatory skills' }, { k: 'experience', l: 'Experience relevance' }, { k: 'preferredSkills', l: 'Preferred skills' }, { k: 'projects', l: 'Projects / achievements' }, { k: 'certifications', l: 'Certifications' }]

/** Automation Workflows: global switches, scoring weights, reminder timings and the background job monitor. */
export function AutomationPage() {
  const { data, error, reload } = useAsync(() => admin.automation(), [])
  const [draft, setDraft] = useState<AutomationSettings | null>(null)
  const s = draft ?? data?.settings ?? null
  const setS = setDraft
  const [msg, setMsg] = useState<{ kind: 'error' | 'success'; text: string } | null>(null)
  const save = async () => { if (!s) return; try { await admin.saveAutomation(s); setMsg({ kind: 'success', text: 'Saved. New applications use these settings immediately.' }); reload() } catch (e) { setMsg({ kind: 'error', text: e instanceof ApiError ? e.message : 'Failed' }) } }
  const sum = s ? Math.round(Object.values(s.weights).reduce((a, b) => a + b, 0) * 100) : 0
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card title="Workflow switches" action={<Btn size="sm" onClick={save} disabled={!s}>Save</Btn>}>
        {error && <Alert>{error}</Alert>}
        {msg && <Alert kind={msg.kind}>{msg.text}</Alert>}
        {s && (
          <div className="grid gap-3">
            <Toggle checked={s.autoScreening} onChange={(v) => setS({ ...s, autoScreening: v })} label="Automatic resume screening" hint="Parse and score every new application in the background." />
            <Toggle checked={s.autoMoveToReview} onChange={(v) => setS({ ...s, autoMoveToReview: v })} label="Move to Admin Review after screening" hint="Off keeps cards in Resume Screening until a person moves them." />
            <Toggle checked={s.notifyRecruiterOnReview} onChange={(v) => setS({ ...s, notifyRecruiterOnReview: v })} label="Notify the assigned recruiter" hint="In-app notification plus email (when an email provider is configured)." />
            <Toggle checked={s.emailCandidateOnReceipt} onChange={(v) => setS({ ...s, emailCandidateOnReceipt: v })} label="Email candidates an application receipt" />
            <Toggle checked={s.emailCandidateOnDecision} onChange={(v) => setS({ ...s, emailCandidateOnDecision: v })} label="Email candidates on approve / hold / reject" hint="Interview invitations are always sent only after an approval and a scheduled slot." />
            <F label="Interview reminders (hours before)" hint="Comma-separated, e.g. 24, 1"><In value={s.reminderHours.join(', ')} onChange={(e) => setS({ ...s, reminderHours: e.target.value.split(',').map((x) => Number(x.trim())).filter((n) => n > 0) })} /></F>
          </div>
        )}
      </Card>
      <Card title={<span>Scoring weights <span className={`ml-2 text-xs ${sum === 100 ? 'text-emerald-700' : 'text-red-700'}`}>total {sum}%</span></span>}>
        {s && (
          <div className="grid gap-2">
            {weightKeys.map(({ k, l }) => (
              <label key={k} className="grid grid-cols-[1fr_6rem] items-center gap-3 text-sm"><span>{l}</span><In type="number" min={0} max={100} value={Math.round(s.weights[k] * 100)} onChange={(e) => setS({ ...s, weights: { ...s.weights, [k]: Number(e.target.value) / 100 } })} /></label>
            ))}
            <p className="text-xs text-stone">Default 40 / 30 / 15 / 10 / 5. A job can override these in its editor. Weights apply to new evaluations; re-screen to apply to existing ones.</p>
          </div>
        )}
      </Card>
      <div className="min-w-0 lg:col-span-2"><QueueMonitor stats={data?.queue ?? {}} workerEnabled={data?.workerEnabled ?? false} /></div>
    </div>
  )
}

function QueueMonitor({ stats, workerEnabled }: { stats: Record<string, number>; workerEnabled: boolean }) {
  const [page, setPage] = useState(1)
  const [status, setStatus] = useState('')
  const { data, error, reload } = useAsync(() => admin.queueJobs({ page, status: status || undefined }), [page, status])
  useEffect(() => { const t = window.setInterval(reload, 10_000); return () => window.clearInterval(t) }, [reload])
  return (
    <Card title="Background jobs" action={<div className="flex items-center gap-2 text-xs"><span>{workerEnabled ? 'Worker running in this API process' : 'Worker disabled (QUEUE_WORKER=false)'}</span><Sel value={status} onChange={(e) => { setStatus(e.target.value); setPage(1) }} className="!min-h-8 !w-auto"><option value="">All</option>{['queued', 'running', 'succeeded', 'failed', 'dead', 'cancelled'].map((x) => <option key={x}>{x}</option>)}</Sel></div>}>
      <div className="mb-3 flex flex-wrap gap-2 text-xs">{Object.entries(stats).map(([k, v]) => <span key={k} className="inline-flex items-center gap-1 rounded-full bg-offwhite px-2 py-1"><Badge value={k} /> {v}</span>)}{!Object.keys(stats).length && <span className="text-stone">No jobs yet.</span>}</div>
      {error && <Alert>{error}</Alert>}
      <Table head={['#', 'Type', 'Status', 'Attempts', 'Run at', 'Error', '']} empty="No jobs.">
        {(data?.items ?? []).map((j) => (
          <tr key={j.id} className="hover:bg-offwhite">
            <Td className="text-stone">{j.id}</Td>
            <Td><span className="font-mono text-xs">{j.type}</span><div className="text-[11px] text-mist">{j.idempotency_key}</div></Td>
            <Td><Badge value={j.status} /></Td>
            <Td>{j.attempts}/{j.max_attempts}</Td>
            <Td className="text-stone">{fmtDate(j.run_at, true)}</Td>
            <Td className="max-w-xs text-xs text-red-700" title={j.last_error ?? ''}><span className="line-clamp-2">{j.last_error}</span></Td>
            <Td>{(j.status === 'failed' || j.status === 'dead') && <Btn size="sm" variant="secondary" onClick={() => admin.retryJob(j.id).then(reload)}>Retry</Btn>}</Td>
          </tr>
        ))}
      </Table>
      <Pager page={page} total={data?.total ?? 0} limit={50} onPage={setPage} />
    </Card>
  )
}
