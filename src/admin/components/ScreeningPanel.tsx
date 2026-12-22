import { RefreshCw } from 'lucide-react'
import { useCallback, useState } from 'react'
import { ApiError } from '../../lib/api'
import { admin, fmtDate, type Evaluation, type Screening } from '../api'
import { useAdminAuth } from '../auth'
import { Alert, Badge, Btn, Score, screeningInProgress, useAsync, useAutoReload } from './ui'

const weightLabel: Record<string, string> = { mandatorySkills: 'Mandatory skills', experience: 'Experience', preferredSkills: 'Preferred skills', projects: 'Projects', certifications: 'Certifications' }
const weightOrder = ['mandatorySkills', 'experience', 'preferredSkills', 'projects', 'certifications']

/**
 * Explainable screening result for one application: score breakdown, evidence per requirement,
 * verification items and suggested questions. Nothing here is a decision — the decision buttons live
 * in DecisionBar and only humans with the right role can use them.
 */
export function ScreeningPanel({ applicationId, compact, onChanged }: { applicationId: string; compact?: boolean; onChanged?: () => void }) {
  const { data, error, reload, loading } = useAsync(() => admin.screening(applicationId), [applicationId])
  // Parsing + evaluation run in the background; a local model can take several minutes. Refresh until a result or failure arrives.
  const running = screeningInProgress(data?.ai_status)
  const refresh = useCallback(() => { reload(); onChanged?.() }, [reload, onChanged])
  useAutoReload(refresh, running, 8_000)
  const { user } = useAdminAuth()
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)
  const rerun = async () => {
    setBusy(true); setMsg(null)
    try { await admin.rescreen(applicationId); setMsg('Re-screening queued. This panel refreshes automatically until the new result arrives (a local model can take a few minutes).'); window.setTimeout(() => { reload(); onChanged?.() }, 1500) } catch (e) { setMsg(e instanceof ApiError ? e.message : 'Failed') } finally { setBusy(false) }
  }
  if (error) return <Alert>{error}</Alert>
  if (!data) return <p className="text-sm text-stone">Loading screening…</p>
  const ev = data.evaluations[0]
  const canRerun = user && ['super_admin', 'admin', 'recruiter'].includes(user.role)
  return (
    <div className="grid gap-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Score value={data.ai_score} status={data.ai_status} />
          <Badge value={data.ai_status} />
          {ev && <span className="text-xs text-stone">{ev.provider === 'deterministic' ? 'Rule-based matcher' : `AI · ${ev.model}`} · v{ev.evaluation_version} · {fmtDate(ev.created_at, true)}</span>}
        </div>
        {canRerun && <Btn size="sm" variant="secondary" onClick={rerun} disabled={busy || loading}><RefreshCw className="size-3.5" /> Re-screen</Btn>}
      </div>
      {msg && <Alert kind="info">{msg}</Alert>}
      {!data.aiConfigured && <p className="rounded-lg border border-dashed border-line bg-offwhite px-3 py-2 text-xs text-stone">No AI model configured. Scores come from the deterministic keyword matcher, which only checks wording. Configure Anthropic, Ollama or Hugging Face on the server (Integrations page explains how) to enable model-based evaluation.</p>}
      {data.ai_status === 'failed' && <Alert>Screening failed. Check Automation Workflows → background jobs for the error, then re-screen.</Alert>}
      {!ev && data.ai_status !== 'failed' && <p className="text-stone">{data.ai_status === 'skipped' ? 'Automatic screening is switched off for this job or globally.' : running ? 'Screening is running in the background: the CV is being parsed and matched against the job. The score appears here automatically.' : 'Screening has not run yet.'}</p>}
      {ev && <EvaluationView ev={ev} compact={compact} />}
      {data.extraction && !compact && (
        <details className="rounded-lg border border-line p-3">
          <summary className="cursor-pointer text-xs font-semibold">Parsed resume data <span className="font-normal text-stone">({data.extraction.extractor}, {data.extraction.textLength.toLocaleString()} characters)</span></summary>
          {data.extraction.structured && (
            <dl className="mt-2 grid gap-2 text-xs sm:grid-cols-2">
              <div><dt className="font-semibold">Skills found</dt><dd className="text-stone">{data.extraction.structured.skills.join(', ') || '—'}</dd></div>
              <div><dt className="font-semibold">Tools</dt><dd className="text-stone">{data.extraction.structured.tools.join(', ') || '—'}</dd></div>
              <div><dt className="font-semibold">Certifications</dt><dd className="text-stone">{data.extraction.structured.certifications.join(', ') || '—'}</dd></div>
              <div><dt className="font-semibold">Experience (estimated)</dt><dd className="text-stone">{data.extraction.structured.totalExperienceYears ?? 'unclear'} years</dd></div>
              <div className="sm:col-span-2"><dt className="font-semibold">Experience lines</dt><dd className="text-stone">{data.extraction.structured.experience.map((e, i) => <p key={i}>{e.summary}</p>)}{!data.extraction.structured.experience.length && '—'}</dd></div>
              <div className="sm:col-span-2"><dt className="font-semibold">Education</dt><dd className="text-stone">{data.extraction.structured.education.map((e, i) => <p key={i}>{e.summary}</p>)}{!data.extraction.structured.education.length && '—'}</dd></div>
            </dl>
          )}
        </details>
      )}
    </div>
  )
}

export function EvaluationView({ ev, compact }: { ev: Evaluation; compact?: boolean }) {
  const r = ev.result
  return (
    <div className="grid gap-3">
      <p className="rounded-lg bg-offwhite px-3 py-2">{r.summary}</p>
      <div className="grid gap-1.5">
        {Object.entries(r.breakdown).sort((a, b) => weightOrder.indexOf(a[0]) - weightOrder.indexOf(b[0])).map(([k, v]) => (
          <div key={k} className="grid grid-cols-[9rem_1fr_3rem] items-center gap-2 text-xs">
            <span className="text-stone">{weightLabel[k] ?? k} <span className="text-mist">({Math.round((ev.weights[k as keyof typeof ev.weights] ?? 0) * 100)}%)</span></span>
            <span className="h-2 overflow-hidden rounded-full bg-sand"><span className="block h-full rounded-full bg-ink" style={{ width: `${Math.max(0, Math.min(100, v))}%` }} /></span>
            <span className="text-right font-semibold tabular-nums">{Math.round(v)}</span>
          </div>
        ))}
      </div>
      <p className="text-xs text-stone">Confidence: <Badge value={r.confidence} /> · Experience: {r.experienceRelevance.summary}</p>
      {r.semantic && <p className="text-xs text-stone" title="Cosine similarity between the job text and the resume, rescaled to 0–100 for ranking. A separate signal from the score above; not a probability of success.">Semantic match ({r.semantic.model}): <Score value={r.semantic.score} size="sm" /> <span className="text-mist">cosine {r.semantic.cosine}</span></p>}
      <div className={compact ? 'grid gap-3' : 'grid gap-3 md:grid-cols-2'}>
        <div>
          <p className="mb-1 text-xs font-semibold">Matched ({r.matched.length})</p>
          <ul className="grid gap-1 text-xs">{r.matched.slice(0, compact ? 5 : 50).map((m, i) => <li key={i}><Badge value={m.status} /> <span className="font-semibold">{m.requirement}</span>{m.evidence && <span className="block text-stone">{m.evidence}</span>}</li>)}{!r.matched.length && <li className="text-stone">None.</li>}</ul>
        </div>
        <div>
          <p className="mb-1 text-xs font-semibold">Missing / unverified ({r.missing.length})</p>
          <ul className="grid gap-1 text-xs">{r.missing.slice(0, compact ? 5 : 50).map((m, i) => <li key={i}><Badge value={m.status} /> <span className="font-semibold">{m.requirement}</span>{m.note && <span className="block text-stone">{m.note}</span>}</li>)}{!r.missing.length && <li className="text-stone">None.</li>}</ul>
        </div>
      </div>
      {!compact && (
        <div className="grid gap-3 md:grid-cols-2">
          <div><p className="mb-1 text-xs font-semibold">Verify with the candidate</p><ul className="list-disc pl-4 text-xs text-stone">{r.humanVerification.map((h, i) => <li key={i}>{h}</li>)}</ul></div>
          <div><p className="mb-1 text-xs font-semibold">Suggested interview questions</p><ol className="list-decimal pl-4 text-xs text-stone">{r.interviewQuestions.map((q, i) => <li key={i}>{q}</li>)}</ol></div>
        </div>
      )}
    </div>
  )
}

/** Approve / hold / reject. The server rejects these for roles without applications.decide. */
export function DecisionBar({ applicationId, status, onDone }: { applicationId: string; status: string; onDone: () => void }) {
  const { user } = useAdminAuth()
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  if (!user || !['super_admin', 'admin', 'recruiter'].includes(user.role)) return <p className="text-xs text-stone">Your role can view screening results but not record decisions.</p>
  if (['hired', 'withdrawn'].includes(status)) return null
  const go = async (d: 'approved' | 'hold' | 'rejected') => {
    if (d === 'rejected' && !window.confirm('Reject this candidate? They will be emailed if decision emails are enabled.')) return
    setBusy(d); setErr(null)
    try { await admin.decide(applicationId, d, reason || undefined); setReason(''); onDone() } catch (e) { setErr(e instanceof ApiError ? e.message : 'Failed') } finally { setBusy(null) }
  }
  return (
    <div className="grid gap-2">
      {err && <Alert>{err}</Alert>}
      <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason / note for the record (optional)" className="min-h-9 w-full rounded-lg border border-line px-3 text-sm" />
      <div className="flex flex-wrap gap-2">
        <Btn size="sm" onClick={() => go('approved')} disabled={busy !== null} className="bg-emerald-700 hover:bg-emerald-800">{busy === 'approved' ? 'Saving…' : 'Approve → Shortlist'}</Btn>
        <Btn size="sm" variant="secondary" onClick={() => go('hold')} disabled={busy !== null}>Put on hold</Btn>
        <Btn size="sm" variant="danger" onClick={() => go('rejected')} disabled={busy !== null}>Reject</Btn>
      </div>
      <p className="text-[11px] text-stone">Approval is required before any interview invitation can be sent. Decisions are logged with your name.</p>
    </div>
  )
}

export type { Screening }
