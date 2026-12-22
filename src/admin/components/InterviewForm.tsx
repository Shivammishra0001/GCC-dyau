import { useEffect, useState, type FormEvent } from 'react'
import { ApiError } from '../../lib/api'
import { admin, roundLabels, type Availability, type Interviewer } from '../api'
import { Alert, Btn, F, In, Modal, Sel, Ta, useAsync } from './ui'

const toLocalInput = (iso: string) => { const d = new Date(iso); const p = (n: number) => String(n).padStart(2, '0'); return { date: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`, time: `${p(d.getHours())}:${p(d.getMinutes())}` } }

/**
 * Schedules an interview through the automation endpoint: interviewer, round, duration; shows free
 * slots from the interviewer's Google Calendar when connected; the server double-checks conflicts,
 * creates the Calendar/Meet event in the background and queues invitation + reminder emails.
 */
export function ScheduleInterviewModal({ applicationId, candidate, open, onClose, onDone }: { applicationId: string; candidate: string; open: boolean; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ date: '', time: '10:00', durationMin: 45, mode: 'video', round: 'initial_screening', location: '', interviewerId: '', notes: '' })
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [avail, setAvail] = useState<Availability | null>(null)
  const interviewers = useAsync(() => (open ? admin.interviewers() : Promise.resolve([] as Interviewer[])), [open])
  const chosen = (interviewers.data ?? []).find((i) => i.id === f.interviewerId)
  const availKey = open && f.interviewerId && chosen?.calendar_connected ? `${f.interviewerId}:${f.durationMin}` : ''
  useEffect(() => {
    if (!availKey) return
    let alive = true
    const [interviewerId, durationMin] = availKey.split(':')
    admin.availability({ interviewerId, durationMin: Number(durationMin), days: 7 }).then((a) => { if (alive) setAvail({ ...a, key: availKey } as Availability & { key: string }) }).catch(() => {})
    return () => { alive = false }
  }, [availKey])
  const availForKey = avail && (avail as Availability & { key?: string }).key === availKey ? avail : null
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true); setErr(null)
    try {
      await admin.scheduleInterview({ applicationId, interviewerId: f.interviewerId || null, scheduledAt: new Date(`${f.date}T${f.time}`).toISOString(), durationMin: Number(f.durationMin), mode: f.mode, round: f.round, location: f.location || null, notes: f.notes || null, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone })
      onDone(); onClose()
    } catch (e2) { setErr(e2 instanceof ApiError ? e2.message : 'Could not schedule') } finally { setBusy(false) }
  }
  return (
    <Modal open={open} onClose={onClose} title={`Schedule interview — ${candidate}`}>
      <form onSubmit={submit} className="grid gap-3">
        {err && <Alert>{err}</Alert>}
        <div className="grid grid-cols-2 gap-3">
          <F label="Interviewer" hint={chosen ? (chosen.calendar_connected ? 'Google Calendar connected: free slots shown below.' : 'No calendar connected: conflicts are checked against interviews in this system only.') : 'Optional'}>
            <Sel value={f.interviewerId} onChange={(e) => setF({ ...f, interviewerId: e.target.value })}><option value="">— none —</option>{(interviewers.data ?? []).map((i) => <option key={i.id} value={i.id}>{i.name} ({i.role.replace('_', ' ')}){i.calendar_connected ? ' · calendar' : ''}</option>)}</Sel>
          </F>
          <F label="Round"><Sel value={f.round} onChange={(e) => setF({ ...f, round: e.target.value })}>{Object.entries(roundLabels).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Sel></F>
          <F label="Date"><In type="date" required value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></F>
          <F label="Time"><In type="time" required value={f.time} onChange={(e) => setF({ ...f, time: e.target.value })} /></F>
          <F label="Duration (min)"><In type="number" min={5} max={480} value={f.durationMin} onChange={(e) => setF({ ...f, durationMin: Number(e.target.value) })} /></F>
          <F label="Mode"><Sel value={f.mode} onChange={(e) => setF({ ...f, mode: e.target.value })}><option value="video">Video (Google Meet when calendar is connected)</option><option value="phone">Phone</option><option value="in_person">In person</option></Sel></F>
        </div>
        {availForKey && availForKey.configured && (
          <div>
            <p className="mb-1 text-xs font-semibold">Free slots (next 7 days, {availForKey.timezone})</p>
            {availForKey.slots.length === 0 ? <p className="text-xs text-stone">No free slots in working hours.</p> : (
              <div className="flex max-h-28 flex-wrap gap-1 overflow-y-auto">
                {availForKey.slots.slice(0, 40).map((s) => { const l = toLocalInput(s.start); const active = l.date === f.date && l.time === f.time; return <button key={s.start} type="button" onClick={() => setF({ ...f, date: l.date, time: l.time })} className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ${active ? 'bg-ink text-white ring-ink' : 'bg-white text-ink ring-line hover:ring-ink'}`}>{new Date(s.start).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</button> })}
              </div>
            )}
          </div>
        )}
        <F label={f.mode === 'in_person' ? 'Address' : 'Meeting link (leave blank to let Google Meet generate one)'}><In value={f.location} onChange={(e) => setF({ ...f, location: e.target.value })} /></F>
        <F label="Instructions for the candidate (included in the invitation)"><Ta rows={2} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></F>
        <div className="flex justify-end gap-2"><Btn variant="secondary" type="button" onClick={onClose}>Cancel</Btn><Btn type="submit" disabled={busy}>{busy ? 'Scheduling…' : 'Schedule and send invitation'}</Btn></div>
      </form>
    </Modal>
  )
}
