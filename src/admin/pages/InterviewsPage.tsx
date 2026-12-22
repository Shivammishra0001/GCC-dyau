import { useMemo, useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import { ApiError } from '../../lib/api'
import { admin, fmtDate, roundLabels, type Interview } from '../api'
import { useAdminAuth } from '../auth'
import { Alert, Badge, Btn, Card, F, In, Modal, Sel, Ta, useAsync } from '../components/ui'

const startOfWeek = (d: Date) => { const x = new Date(d); x.setHours(0, 0, 0, 0); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x }

/** Week calendar of interviews with status updates and feedback. */
export function InterviewsPage() {
  const [week, setWeek] = useState(() => startOfWeek(new Date()))
  // eslint-disable-next-line react/purity -- today's date is read once per render for the "today" highlight only
  const end = useMemo(() => { const e = new Date(week); e.setDate(e.getDate() + 7); return e }, [week])
  const { data, error, reload } = useAsync(() => admin.interviews({ from: week.toISOString(), to: end.toISOString() }), [week.getTime()])
  const [active, setActive] = useState<Interview | null>(null)
  const days = useMemo(() => Array.from({ length: 7 }, (_, i) => { const d = new Date(week); d.setDate(d.getDate() + i); return d }), [week])
  return (
    <div className="grid gap-4">
      <div className="flex items-center justify-between">
        <div className="flex gap-1"><Btn size="sm" variant="secondary" onClick={() => setWeek((w) => { const d = new Date(w); d.setDate(d.getDate() - 7); return d })}>← Previous</Btn><Btn size="sm" variant="secondary" onClick={() => setWeek(startOfWeek(new Date()))}>This week</Btn><Btn size="sm" variant="secondary" onClick={() => setWeek((w) => { const d = new Date(w); d.setDate(d.getDate() + 7); return d })}>Next →</Btn></div>
        <p className="text-sm font-semibold">{fmtDate(week.toISOString())} – {fmtDate(new Date(end.getTime() - 1).toISOString())}</p>
      </div>
      {error && <Alert>{error}</Alert>}
      <div className="grid gap-2 md:grid-cols-7">
        {days.map((d) => {
          const items = (data ?? []).filter((i) => new Date(i.scheduled_at).toDateString() === d.toDateString())
          const today = d.toDateString() === new Date().toDateString()
          return (
            <div key={d.toISOString()} className={`min-h-32 rounded-xl border bg-white p-2 ${today ? 'border-orange' : 'border-line'}`}>
              <p className="text-xs font-semibold text-stone">{d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric' })}</p>
              <ul className="mt-1 grid gap-1">
                {items.map((i) => (
                  <li key={i.id}><button type="button" onClick={() => setActive(i)} className={`w-full rounded-lg px-2 py-1 text-left text-xs ${i.status === 'scheduled' ? 'bg-sky-50 hover:bg-sky-100' : 'bg-stone-100 hover:bg-stone-200'}`}><span className="font-semibold">{new Date(i.scheduled_at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}</span> {i.full_name}<div className="truncate text-stone">{i.job_title}</div></button></li>
                ))}
              </ul>
            </div>
          )
        })}
      </div>
      <p className="text-xs text-stone">Schedule interviews from the pipeline drawer or an application page (shortlisted candidates only). Invitations, calendar events and reminders are queued automatically.</p>
      {active && <InterviewModal interview={active} onClose={() => setActive(null)} onChanged={() => { reload(); setActive(null) }} />}
    </div>
  )
}

function InterviewModal({ interview: i, onClose, onChanged }: { interview: Interview; onClose: () => void; onChanged: () => void }) {
  const { user } = useAdminAuth()
  const canSchedule = Boolean(user && ['super_admin', 'admin', 'recruiter'].includes(user.role))
  const fb = useAsync(() => admin.feedback(i.id), [i.id])
  const [f, setF] = useState({ rating: '', recommendation: '', body: '' })
  const [notes, setNotes] = useState(i.notes ?? '')
  const [when, setWhen] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const run = async (fn: () => Promise<unknown>) => { setErr(null); try { await fn(); onChanged() } catch (e) { setErr(e instanceof ApiError ? e.message : 'Failed') } }
  const saveNotes = () => run(() => admin.updateInterview(i.id, { notes }))
  const close = (st: 'completed' | 'cancelled' | 'no_show') => { if (st === 'cancelled' && !window.confirm('Cancel this interview? The candidate will be emailed and the calendar event removed.')) return; run(() => admin.closeInterview(i.id, st)) }
  const reschedule = () => { if (!when) return; run(() => admin.rescheduleInterview(i.id, new Date(when).toISOString())) }
  const addFb = async (e: FormEvent) => { e.preventDefault(); if (!f.body.trim()) return; await admin.addFeedback(i.id, { rating: f.rating ? Number(f.rating) : null, recommendation: f.recommendation || null, body: f.body }); setF({ rating: '', recommendation: '', body: '' }); fb.reload() }
  return (
    <Modal open onClose={onClose} title={`${i.full_name} — ${i.job_title}`}>
      <div className="grid gap-3 text-sm">
        {err && <Alert>{err}</Alert>}
        <p><span className="font-semibold">{fmtDate(i.scheduled_at, true)}</span> · {i.duration_min} min · {i.mode.replace('_', ' ')}{i.round ? ` · ${roundLabels[i.round] ?? i.round}` : ''}{i.interviewer_display || i.interviewer ? ` · ${i.interviewer_display ?? i.interviewer}` : ''} <Badge value={i.status} /></p>
        {i.meet_url && <p><a href={i.meet_url} target="_blank" rel="noreferrer" className="underline">{i.meet_url}</a></p>}
        {!i.meet_url && i.location && <p className="text-stone">{i.location}</p>}
        {i.calendar_status && i.calendar_status !== 'none' && <p className="text-xs">Google Calendar: <Badge value={i.calendar_status} />{i.calendar_error && <span className="text-red-700"> {i.calendar_error}</span>}</p>}
        <p><Link to={`/admin/applications/${i.application_id}`} className="underline">Open application</Link></p>
        {i.status === 'scheduled' && (
          <div className="flex flex-wrap gap-2">
            <Btn size="sm" onClick={() => close('completed')}>Mark completed</Btn>
            {canSchedule && <Btn size="sm" variant="secondary" onClick={() => close('no_show')}>No show</Btn>}
            {canSchedule && <Btn size="sm" variant="danger" onClick={() => close('cancelled')}>Cancel interview</Btn>}
          </div>
        )}
        {i.status === 'scheduled' && canSchedule && (
          <div className="grid grid-cols-[1fr_auto] items-end gap-2"><F label="Reschedule to"><In type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} /></F><Btn size="sm" variant="secondary" onClick={reschedule} disabled={!when}>Reschedule</Btn></div>
        )}
        <div className="grid grid-cols-[1fr_auto] items-end gap-2"><F label="Internal notes"><Ta rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} /></F><Btn size="sm" variant="secondary" onClick={saveNotes}>Save notes</Btn></div>
        <Card title="Feedback">
          <ul className="mb-3 divide-y divide-line text-xs">
            {(fb.data ?? []).length === 0 && <li className="py-1 text-stone">No feedback yet.</li>}
            {(fb.data ?? []).map((x) => (<li key={x.id} className="py-1.5"><span className="font-semibold">{x.rating ? `${x.rating}/5` : ''} {x.recommendation ?? ''}</span><p className="whitespace-pre-line">{x.body}</p><p className="text-mist">{x.author_email ?? 'admin'} · {fmtDate(x.created_at, true)}</p></li>))}
          </ul>
          <form onSubmit={addFb} className="grid gap-2">
            <div className="grid grid-cols-2 gap-2"><F label="Rating"><Sel value={f.rating} onChange={(e) => setF({ ...f, rating: e.target.value })}><option value="">—</option>{[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n}</option>)}</Sel></F><F label="Recommendation"><Sel value={f.recommendation} onChange={(e) => setF({ ...f, recommendation: e.target.value })}><option value="">—</option><option>Strong hire</option><option>Hire</option><option>Hold</option><option>No hire</option></Sel></F></div>
            <F label="Feedback"><Ta rows={3} value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} /></F>
            <Btn type="submit" variant="secondary" className="justify-self-end">Add feedback</Btn>
          </form>
        </Card>
      </div>
    </Modal>
  )
}

