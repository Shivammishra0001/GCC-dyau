import { Eye } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router'
import { ApiError } from '../../lib/api'
import { admin, appStatuses, fmtBytes, fmtDate, hasRole, roundLabels, stageLabels, type AppStatus, type Enquiry } from '../api'
import { useAdminAuth } from '../auth'
import { ScheduleInterviewModal } from '../components/InterviewForm'
import { ResumeViewer } from '../components/ResumeViewer'
import { DecisionBar, ScreeningPanel } from '../components/ScreeningPanel'
import { Alert, Badge, Btn, Card, F, In, Pager, Score, Sel, Ta, Table, Td, screeningInProgress, useAsync, useAutoReload } from '../components/ui'
import { InterviewQuestionsCard } from '../components/attribution/InterviewQuestionsCard'
import { useFeature } from '../features'

/** Mirrors the manual transition table in server/services/workflow.ts so the UI only offers moves the API accepts. */
const manualMoves: Record<AppStatus, AppStatus[]> = { new: ['screening', 'reviewing', 'rejected', 'on_hold', 'withdrawn'], screening: ['reviewing', 'rejected', 'on_hold', 'withdrawn'], reviewing: ['rejected', 'on_hold', 'withdrawn'], shortlisted: ['interviewing', 'rejected', 'on_hold', 'withdrawn'], interviewing: ['interviewed', 'rejected', 'on_hold', 'withdrawn'], interviewed: ['offered', 'hired', 'interviewing', 'rejected', 'on_hold', 'withdrawn'], offered: ['hired', 'rejected', 'withdrawn'], hired: [], rejected: ['reviewing'], withdrawn: ['reviewing'], on_hold: ['reviewing', 'shortlisted', 'rejected'] }

export function ApplicationsPage() {
  const [params, setParams] = useSearchParams()
  const tab = params.get('tab') ?? 'applications'
  const setTab = (t: string) => setParams(t === 'applications' ? {} : { tab: t })
  return (
    <div className="grid gap-4">
      <div className="flex gap-1">
        {[['applications', 'Job applications'], ['enquiries', 'Contact enquiries'], ['employers', 'Hiring briefs'], ['subscribers', 'Subscribers']].map(([k, l]) => (
          <button key={k} type="button" onClick={() => setTab(k)} className={`rounded-full px-3 py-1 text-xs font-semibold ${tab === k ? 'bg-ink text-white' : 'bg-white text-stone ring-1 ring-line hover:text-ink'}`}>{l}</button>
        ))}
      </div>
      {tab === 'applications' && <ApplicationList />}
      {tab === 'enquiries' && <EnquiryList kind="contact" />}
      {tab === 'employers' && <EnquiryList kind="employer" />}
      {tab === 'subscribers' && <Subscribers />}
    </div>
  )
}

function ApplicationList() {
  const [params, setParams] = useSearchParams()
  const page = Number(params.get('page') ?? 1)
  const status = params.get('status') ?? ''
  const jobId = params.get('jobId') ?? ''
  const q = params.get('q') ?? ''
  const mine = params.get('assignedTo') === 'me'
  const [draft, setDraft] = useState(q)
  const { data, error, reload } = useAsync(() => admin.applications({ page, status: status || undefined, jobId: jobId || undefined, q: q || undefined, assignedTo: mine ? 'me' : undefined }), [page, status, jobId, q, mine])
  useAutoReload(reload, Boolean(data?.items.some((a) => screeningInProgress(a.ai_status))))
  const jobs = useAsync(() => admin.allJobs(), [])
  const upd = (patch: Record<string, string>) => {
    const next = new URLSearchParams(params)
    for (const [k, v] of Object.entries(patch)) {
      if (v) next.set(k, v)
      else next.delete(k)
    }
    if (!('page' in patch)) next.delete('page')
    setParams(next)
  }
  return (
    <Card>
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); upd({ q: draft }) }} className="mb-3 grid gap-2 md:grid-cols-[1fr_12rem_14rem_auto_auto]">
        <In placeholder="Search name or email" value={draft} onChange={(e) => setDraft(e.target.value)} />
        <Sel value={status} onChange={(e) => upd({ status: e.target.value })}><option value="">All stages</option>{appStatuses.map((s) => <option key={s} value={s}>{stageLabels[s]}</option>)}</Sel>
        <Sel value={jobId} onChange={(e) => upd({ jobId: e.target.value })}><option value="">All jobs</option>{(jobs.data ?? []).map((j) => <option key={j.id} value={j.id}>{j.title}</option>)}</Sel>
        <Btn type="submit" variant="secondary">Search</Btn>
        <Btn type="button" variant={mine ? 'primary' : 'secondary'} aria-pressed={mine} onClick={() => upd({ assignedTo: mine ? '' : 'me' })}>{mine ? 'Assigned to me' : 'All recruiters'}</Btn>
      </form>
      {error && <Alert>{error}</Alert>}
      <Table head={['Candidate', 'Role', 'Stage', 'Score', 'CV', 'Submitted']} empty="No applications match.">
        {(data?.items ?? []).map((a) => (
          <tr key={a.id} className="hover:bg-offwhite">
            <Td><Link to={`/admin/applications/${a.id}`} className="font-semibold hover:underline">{a.full_name}</Link><div className="text-xs text-stone">{a.email}{a.phone ? ` · ${a.phone}` : ''}</div></Td>
            <Td>{a.job_title}<div className="text-xs text-stone">{a.job_location}{a.recruiter_name ? ` · ${a.recruiter_name}` : ''}</div></Td>
            <Td><Badge value={a.status} label={stageLabels[a.status]} /></Td>
            <Td><Score value={a.ai_score} status={a.ai_status} size="sm" /></Td>
            <Td>{a.resume_id ? <a href={admin.resumePreviewUrl(a.resume_id)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs underline"><Eye className="size-3.5" /> Preview</a> : '—'}</Td>
            <Td className="text-stone">{fmtDate(a.submitted_at, true)}</Td>
          </tr>
        ))}
      </Table>
      <Pager page={page} total={data?.total ?? 0} limit={25} onPage={(p) => upd({ page: String(p) })} />
    </Card>
  )
}

function EnquiryList({ kind }: { kind: 'contact' | 'employer' }) {
  const [status, setStatus] = useState('')
  const { data, error, reload } = useAsync(() => admin.enquiries(kind, status || undefined), [kind, status])
  const [viewing, setViewing] = useState<{ id: string; original_filename: string; mime_type: string; size_bytes: number } | null>(null)
  const setSt = (e: Enquiry, s: Enquiry['status']) => admin.setEnquiryStatus(kind, e.id, s).then(reload)
  const nav = useNavigate()
  const { user } = useAdminAuth()
  const clientsOn = useFeature('clients')
  const canClients = hasRole(user, 'super_admin', 'admin', 'hr_manager', 'operations_manager', 'finance_manager')
  const [convertErr, setConvertErr] = useState<string | null>(null)
  const convert = async (e: Enquiry) => { try { const c = await admin.createClientFromEnquiry(e.id); nav(`/admin/clients/${c.id}`) } catch (x) { setConvertErr(x instanceof ApiError ? x.message : String(x)) } }
  return (
    <Card action={<Sel value={status} onChange={(e) => setStatus(e.target.value)} className="!min-h-8 !w-auto text-xs"><option value="">All</option><option value="new">New</option><option value="in_progress">In progress</option><option value="closed">Closed</option></Sel>}>
      {error && <Alert>{error}</Alert>}
      {convertErr && <Alert>{convertErr}</Alert>}
      <Table head={kind === 'contact' ? ['From', 'Message', 'CV', 'Status', 'Received'] : ['Company', 'Brief', 'Contact', 'Status', 'Received']} empty="No enquiries.">
        {(data ?? []).map((e) => (
          <tr key={e.id} className="hover:bg-offwhite">
            {kind === 'contact' ? (
              <>
                <Td><span className="font-semibold">{e.full_name}</span><div className="text-xs text-stone">{e.email} · {e.audience}</div>{e.context && <div className="text-xs text-mist">{e.context}</div>}</Td>
                <Td className="max-w-md whitespace-pre-line">{e.message}</Td>
                <Td>{e.resume_id ? <button type="button" className="text-xs underline" onClick={() => admin.resumePreviewUrl(e.resume_id!) && setViewing({ id: e.resume_id!, original_filename: 'CV', mime_type: 'application/pdf', size_bytes: 0 })}>Preview</button> : '—'}</Td>
              </>
            ) : (
              <>
                <Td><span className="font-semibold">{e.company}</span><div className="text-xs text-stone">{e.name}</div></Td>
                <Td className="max-w-md"><div className="font-medium">{e.roles}</div>{e.details && <div className="whitespace-pre-line text-xs text-stone">{e.details}</div>}{e.location && <div className="text-xs text-mist">{e.location}</div>}</Td>
                <Td className="text-xs"><a href={`mailto:${e.email}`} className="underline">{e.email}</a>{e.phone && <div>{e.phone}</div>}{clientsOn && canClients && <div className="mt-1"><Btn size="sm" variant="ghost" onClick={() => convert(e)}>Convert to client</Btn></div>}</Td>
              </>
            )}
            <Td><Sel value={e.status} onChange={(ev) => setSt(e, ev.target.value as Enquiry['status'])} className="!min-h-8 text-xs"><option value="new">New</option><option value="in_progress">In progress</option><option value="closed">Closed</option></Sel></Td>
            <Td className="text-stone">{fmtDate(e.created_at, true)}</Td>
          </tr>
        ))}
      </Table>
      <ResumeViewer resume={viewing} onClose={() => setViewing(null)} />
    </Card>
  )
}

function Subscribers() {
  const { data } = useAsync(() => admin.subscribers(), [])
  return (
    <Card title={`Newsletter subscribers (${data?.length ?? 0})`}>
      <Table head={['Email', 'Subscribed', 'Status']} empty="No subscribers yet.">
        {(data ?? []).map((s) => (
          <tr key={s.id}><Td>{s.email}</Td><Td className="text-stone">{fmtDate(s.created_at, true)}</Td><Td>{s.unsubscribed_at ? 'Unsubscribed' : 'Active'}</Td></tr>
        ))}
      </Table>
    </Card>
  )
}

export function ApplicationDetailPage() {
  const { id = '' } = useParams()
  const { user } = useAdminAuth()
  const canReview = Boolean(user && ['super_admin', 'admin', 'recruiter'].includes(user.role))
  const { data: a, error, reload } = useAsync(() => admin.application(id), [id])
  const attribution = useFeature('attribution')
  useAutoReload(reload, screeningInProgress(a?.ai_status))
  const [note, setNote] = useState('')
  const [statusNote, setStatusNote] = useState('')
  const [msg, setMsg] = useState<string | null>(null)
  const [viewing, setViewing] = useState<{ id: string; original_filename: string; mime_type: string; size_bytes: number } | null>(null)
  const [schedule, setSchedule] = useState(false)
  if (error) return <Alert>{error}</Alert>
  if (!a) return <p className="text-sm text-stone">Loading…</p>
  const setStatus = async (s: AppStatus) => {
    try {
      await admin.setApplicationStatus(a.id, s, statusNote || undefined)
      setStatusNote('')
      reload()
    } catch (e) {
      setMsg(e instanceof ApiError ? e.message : 'Failed')
    }
  }
  const addNote = async (e: FormEvent) => {
    e.preventDefault()
    if (!note.trim()) return
    await admin.addNote(a.id, note.trim())
    setNote('')
    reload()
  }
  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <div className="grid gap-4 lg:col-span-2">
        <Card title={<span>{a.full_name} <span className="font-normal text-stone">· {a.job_title}</span></span>} action={<span className="flex items-center gap-2"><Score value={a.ai_score} status={a.ai_status} size="sm" /><Badge value={a.status} label={stageLabels[a.status]} /></span>}>
          {msg && <Alert>{msg}</Alert>}
          <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
            <div><dt className="text-xs text-stone">Email</dt><dd><a href={`mailto:${a.email}`} className="underline">{a.email}</a></dd></div>
            <div><dt className="text-xs text-stone">Phone</dt><dd>{a.phone ?? '—'}</dd></div>
            <div><dt className="text-xs text-stone">Location</dt><dd>{a.candidate_location ?? '—'}</dd></div>
            <div><dt className="text-xs text-stone">LinkedIn</dt><dd>{a.linkedin ? <a href={a.linkedin} target="_blank" rel="noreferrer" className="underline">{a.linkedin}</a> : '—'}</dd></div>
            <div><dt className="text-xs text-stone">Submitted</dt><dd>{fmtDate(a.submitted_at, true)} · {a.source}</dd></div>
            <div><dt className="text-xs text-stone">Candidate profile</dt><dd><Link to={`/admin/candidates/${a.candidate_id}`} className="underline">Open profile</Link></dd></div>
            <div><dt className="text-xs text-stone">Assigned recruiter</dt><dd>{a.recruiter_name ?? 'Unassigned'}{a.priority && a.priority !== 'normal' ? <> · <Badge value={a.priority} /></> : null}</dd></div>
            <div><dt className="text-xs text-stone">Screening decision</dt><dd>{a.screening_decision ? <><Badge value={a.screening_decision} /> <span className="text-xs text-stone">{fmtDate(a.screened_at, true)}</span></> : 'Pending'}</dd></div>
          </dl>
          {a.cover_message && <div className="mt-4 rounded-lg bg-offwhite p-3 text-sm whitespace-pre-line">{a.cover_message}</div>}
        </Card>
        <Card title="AI screening">
          <ScreeningPanel applicationId={a.id} onChanged={reload} />
        </Card>
        {attribution && <InterviewQuestionsCard applicationId={a.id} />}
        <Card title="Resume">
          {a.resumes.length === 0 ? <p className="text-sm text-stone">No CV attached.</p> : (
            <ul className="divide-y divide-line text-sm">
              {a.resumes.map((r) => (
                <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <span><span className="font-semibold">{r.original_filename}</span><span className="ml-2 text-xs text-stone">{fmtBytes(r.size_bytes)} · {fmtDate(r.uploaded_at, true)}</span></span>
                  <span className="flex gap-2"><Btn size="sm" variant="secondary" onClick={() => setViewing(r)}>Preview</Btn><a href={admin.resumeDownloadUrl(r.id)} className="inline-flex min-h-8 items-center rounded-lg bg-ink px-2.5 text-xs font-semibold text-white">Download</a></span>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card title="Internal notes">
          <form onSubmit={addNote} className="mb-3 grid gap-2"><Ta rows={2} placeholder="Add a note visible only to administrators" value={note} onChange={(e) => setNote(e.target.value)} /><Btn type="submit" variant="secondary" className="justify-self-end">Add note</Btn></form>
          <ul className="divide-y divide-line text-sm">
            {a.notes.length === 0 && <li className="py-2 text-stone">No notes yet.</li>}
            {a.notes.map((n) => (
              <li key={n.id} className="py-2"><p className="whitespace-pre-line">{n.body}</p><p className="text-xs text-stone">{n.author_email ?? 'admin'} · {fmtDate(n.created_at, true)}</p></li>
            ))}
          </ul>
        </Card>
      </div>
      <div className="grid gap-4 self-start">
        {['new', 'screening', 'reviewing', 'on_hold'].includes(a.status) && (
          <Card title="Decision"><DecisionBar applicationId={a.id} status={a.status} onDone={reload} /></Card>
        )}
        {canReview && manualMoves[a.status].length > 0 && (
          <Card title="Move stage">
            <div className="grid gap-2">
              <F label="Note (optional)"><In value={statusNote} onChange={(e) => setStatusNote(e.target.value)} placeholder="Reason or next step" /></F>
              <div className="flex flex-wrap gap-1">
                {manualMoves[a.status].map((s) => (
                  <Btn key={s} size="sm" variant={s === 'rejected' || s === 'withdrawn' ? 'danger' : 'secondary'} onClick={() => setStatus(s)}>{stageLabels[s]}</Btn>
                ))}
              </div>
              <p className="text-[11px] text-stone">Shortlisting happens through Approve; interviews move the stage automatically.</p>
            </div>
          </Card>
        )}
        <Card title="Interviews" action={canReview && ['shortlisted', 'interviewing', 'interviewed', 'on_hold'].includes(a.status) ? <Btn size="sm" onClick={() => setSchedule(true)}>Schedule</Btn> : undefined}>
          {a.interviews.length === 0 ? <p className="text-sm text-stone">{['shortlisted', 'interviewing', 'interviewed', 'on_hold'].includes(a.status) ? 'None scheduled.' : 'Approve the candidate to enable scheduling.'}</p> : (
            <ul className="divide-y divide-line text-sm">
              {a.interviews.map((i) => (
                <li key={i.id} className="py-2">
                  <div className="flex items-center justify-between"><span className="font-semibold">{fmtDate(i.scheduled_at, true)}</span><Badge value={i.status} /></div>
                  <p className="text-xs text-stone">{i.round ? `${roundLabels[i.round] ?? i.round} (round ${i.round_number}) · ` : ''}{i.mode.replace('_', ' ')} · {i.duration_min} min{i.interviewer_display || i.interviewer ? ` · ${i.interviewer_display ?? i.interviewer}` : ''}</p>
                  {i.meet_url && <a href={i.meet_url} target="_blank" rel="noreferrer" className="text-xs underline">{i.meet_url}</a>}
                  {!i.meet_url && i.location && <p className="text-xs text-stone">{i.location}</p>}
                  {i.calendar_status && i.calendar_status !== 'none' && <p className="text-[11px]">Calendar: <Badge value={i.calendar_status} />{i.calendar_error && <span className="text-red-700"> {i.calendar_error}</span>}</p>}
                  <Link to="/admin/interviews" className="text-[11px] underline">Manage</Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
        {a.decisions.length > 0 && (
          <Card title="Decisions">
            <ul className="divide-y divide-line text-xs">{a.decisions.map((d) => <li key={d.id} className="py-1.5"><Badge value={d.decision} /> {d.reason && <span className="text-stone">{d.reason}</span>}<div className="text-mist">{d.reviewer_email ?? 'admin'} · {fmtDate(d.created_at, true)}</div></li>)}</ul>
          </Card>
        )}
        <Card title="History">
          <ul className="divide-y divide-line text-xs">
            {a.history.map((h) => (
              <li key={h.id} className="py-1.5"><span className="font-semibold capitalize">{h.from_status ? `${h.from_status} → ` : ''}{h.to_status}</span>{h.note && <span className="text-stone"> — {h.note}</span>}<div className="text-mist">{h.changed_by_email ?? 'candidate'} · {fmtDate(h.created_at, true)}</div></li>
            ))}
          </ul>
        </Card>
      </div>
      <ResumeViewer resume={viewing} onClose={() => setViewing(null)} />
      <ScheduleInterviewModal applicationId={a.id} candidate={a.full_name} open={schedule} onClose={() => setSchedule(false)} onDone={reload} />
    </div>
  )
}
