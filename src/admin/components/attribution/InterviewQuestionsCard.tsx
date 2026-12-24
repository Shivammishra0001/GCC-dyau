import { Sparkles } from 'lucide-react'
import { useState } from 'react'
import { admin, fmtDate, type QuestionSet } from '../../api'
import { ApiError } from '../../../lib/api'
import { Alert, Badge, Btn, Card, useAsync } from '../ui'

/** AI-drafted interview questions for one application. Several drafts can coexist; the interviewer picks what to use. */
export function InterviewQuestionsCard({ applicationId }: { applicationId: string }) {
  const { data, error, reload } = useAsync(() => admin.interviewQuestions(applicationId), [applicationId])
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const run = async () => {
    setBusy(true); setErr(null)
    try { const s = await admin.generateInterviewQuestions(applicationId); setOpen(s.id); reload() } catch (x) { setErr(x instanceof ApiError ? x.message : String(x)) } finally { setBusy(false) }
  }
  const sets = data?.items ?? []
  const current: QuestionSet | undefined = sets.find((s) => s.id === open) ?? sets[0]
  return (
    <Card title="Interview questions" action={<Btn size="sm" variant="secondary" onClick={run} disabled={busy}><Sparkles className="size-3.5" /> {busy ? 'Drafting…' : sets.length ? 'New draft' : 'Draft questions'}</Btn>}>
      {(error || err) && <Alert>{error ?? err}</Alert>}
      {!current && !error && <p className="text-sm text-stone">No draft yet. Questions are tailored to the role requirements and the candidate's stated experience, and are suggestions for the interviewer.</p>}
      {current && (
        <div className="grid gap-2 text-sm">
          {sets.length > 1 && <div className="flex flex-wrap gap-1 text-xs">{sets.map((s) => <button key={s.id} type="button" onClick={() => setOpen(s.id)} className={`rounded-full border px-2 py-0.5 ${s.id === current.id ? 'border-ink bg-ink text-white' : 'border-line text-stone'}`}>{fmtDate(s.created_at, true)}</button>)}</div>}
          <ol className="grid gap-2">
            {current.questions.map((q, i) => (
              <li key={i} className="rounded-lg bg-offwhite p-3">
                <div className="flex items-start gap-2"><span className="text-xs font-semibold text-stone">{i + 1}.</span><p className="flex-1">{q.question}</p><Badge value={q.dimension} /></div>
                <p className="mt-1 text-xs text-stone">Looking for: {q.intent}{q.evidence ? ` · Based on: ${q.evidence}` : ''}</p>
              </li>
            ))}
          </ol>
          <p className="text-[11px] text-stone">Draft by {current.model} · {current.generated_by_name ?? 'staff'} · {fmtDate(current.created_at, true)}</p>
        </div>
      )}
    </Card>
  )
}
