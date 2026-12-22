import { CalendarClock, Filter, GripVertical, RefreshCw, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState, type DragEvent, type FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router'
import { ApiError } from '../../lib/api'
import { cn } from '../../lib/cn'
import { admin, fmtDate, stageLabels, type AppStatus, type Interviewer, type PipelineCard } from '../api'
import { useAdminAuth } from '../auth'
import { ScheduleInterviewModal } from '../components/InterviewForm'
import { DecisionBar, ScreeningPanel } from '../components/ScreeningPanel'
import { Alert, Badge, Btn, In, Initials, Score, Sel } from '../components/ui'

const POLL_MS = 15_000
const stageHint: Partial<Record<AppStatus, string>> = { new: 'Received; resume processing starts automatically.', screening: 'Parsing the CV and matching against the job.', reviewing: 'Needs a human decision: approve, hold or reject.', shortlisted: 'Approved — schedule an interview.', interviewing: 'Interview booked; invitation and reminders queued.', interviewed: 'Collect feedback, then offer or hire.', hired: 'Final stage.' }

/** Kanban board of live applications. Drag between columns (or use the drawer's Move control); the server validates every transition. */
export function PipelinePage() {
  const { user } = useAdminAuth()
  const [params, setParams] = useSearchParams()
  const filters = useMemo(() => Object.fromEntries(params.entries()) as Record<string, string>, [params])
  const [board, setBoard] = useState<{ stages: AppStatus[]; sideStages: AppStatus[]; items: PipelineCard[] } | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [jobs, setJobs] = useState<{ id: string; title: string }[]>([])
  const [team, setTeam] = useState<Interviewer[]>([])
  const [active, setActive] = useState<string | null>(params.get('open'))
  const [dragging, setDragging] = useState<string | null>(null)
  const [over, setOver] = useState<AppStatus | null>(null)
  const [showSide, setShowSide] = useState(false)
  const load = useCallback(() => admin.pipeline(filters).then((b) => { setBoard(b); setErr(null) }).catch((e: Error) => setErr(e.message)), [filters])
  useEffect(() => { load(); const t = window.setInterval(load, POLL_MS); return () => window.clearInterval(t) }, [load])
  useEffect(() => { admin.allJobs().then((j) => setJobs(j.map((x) => ({ id: x.id, title: x.title })))).catch(() => {}); admin.interviewers().then(setTeam).catch(() => {}) }, [])
  const canMove = Boolean(user && ['super_admin', 'admin', 'recruiter'].includes(user.role))
  const upd = (patch: Record<string, string>) => { const n = new URLSearchParams(params); for (const [k, v] of Object.entries(patch)) { if (v) n.set(k, v); else n.delete(k) } setParams(n) }

  const move = async (id: string, to: AppStatus) => {
    const card = board?.items.find((c) => c.id === id)
    if (!card || card.status === to) return
    const prev = board
    setBoard((b) => b && { ...b, items: b.items.map((c) => (c.id === id ? { ...c, status: to } : c)) })
    try { await admin.moveStage(id, to) } catch (e) { setBoard(prev); setErr(e instanceof ApiError ? e.message : 'Move failed') ; window.setTimeout(() => setErr(null), 6000) }
    load()
  }
  const onDrop = (e: DragEvent, to: AppStatus) => { e.preventDefault(); const id = e.dataTransfer.getData('text/application-id') || dragging; setOver(null); setDragging(null); if (id) move(id, to) }

  const columns = board ? board.stages : []
  const side = board ? board.sideStages : []
  const items = board?.items ?? []
  const byStage = (s: AppStatus) => items.filter((c) => c.status === s)
  const activeCard = items.find((c) => c.id === active) ?? null

  return (
    <div className="grid min-w-0 gap-3">
      <form onSubmit={(e: FormEvent) => e.preventDefault()} className="grid min-w-0 gap-2 rounded-xl border border-line bg-white p-3 md:grid-cols-[1fr_11rem_11rem_7rem_7rem_6rem_auto]">
        <In placeholder="Search name or email" value={filters.q ?? ''} onChange={(e) => upd({ q: e.target.value })} aria-label="Search" />
        <Sel value={filters.jobId ?? ''} onChange={(e) => upd({ jobId: e.target.value })} aria-label="Job"><option value="">All jobs</option>{jobs.map((j) => <option key={j.id} value={j.id}>{j.title}</option>)}</Sel>
        <Sel value={filters.recruiterId ?? ''} onChange={(e) => upd({ recruiterId: e.target.value })} aria-label="Recruiter"><option value="">Any recruiter</option>{team.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</Sel>
        <In placeholder="Skill" value={filters.skill ?? ''} onChange={(e) => upd({ skill: e.target.value })} aria-label="Skill" />
        <In type="number" min={0} placeholder="Min score" value={filters.minScore ?? ''} onChange={(e) => upd({ minScore: e.target.value })} aria-label="Minimum score" />
        <In type="number" min={0} placeholder="Min yrs" value={filters.minExperience ?? ''} onChange={(e) => upd({ minExperience: e.target.value })} aria-label="Minimum experience" />
        <div className="flex gap-1"><Btn size="sm" variant="secondary" onClick={() => setParams({})}><Filter className="size-3.5" /> Clear</Btn><Btn size="sm" variant="secondary" onClick={load} aria-label="Refresh"><RefreshCw className="size-3.5" /></Btn></div>
      </form>
      {err && <Alert>{err}</Alert>}
      <div className="flex items-center justify-between text-xs text-stone">
        <span>{items.length} applications{filters.q || filters.jobId ? ' (filtered)' : ''} · refreshes every {POLL_MS / 1000}s{!canMove && ' · read-only for your role'}</span>
        <button type="button" onClick={() => setShowSide((s) => !s)} className="underline">{showSide ? 'Hide' : 'Show'} rejected / withdrawn / on hold</button>
      </div>
      <div className="-mx-4 min-w-0 overflow-x-auto px-4 pb-2 md:-mx-6 md:px-6">
        <div className="flex min-w-max gap-3">
          {[...columns, ...(showSide ? side : [])].map((stage) => (
            <section key={stage} aria-label={stageLabels[stage]} onDragOver={(e) => { if (canMove) { e.preventDefault(); setOver(stage) } }} onDragLeave={() => setOver(null)} onDrop={(e) => onDrop(e, stage)}
              className={cn('flex w-72 shrink-0 flex-col rounded-xl border bg-offwhite transition-colors', over === stage ? 'border-orange bg-orange/5' : 'border-line', side.includes(stage) && 'opacity-80')}>
              <header className="px-3 pt-3 pb-2">
                <div className="flex items-center justify-between"><h2 className="text-xs font-bold tracking-wide uppercase">{stageLabels[stage]}</h2><span className="rounded-full bg-white px-2 py-0.5 text-[11px] font-semibold ring-1 ring-line">{byStage(stage).length}</span></div>
                {stageHint[stage] && <p className="mt-0.5 text-[11px] text-mist">{stageHint[stage]}</p>}
              </header>
              <div className="flex max-h-[65vh] flex-col gap-2 overflow-y-auto px-2 pb-2">
                {byStage(stage).map((c) => (
                  <article key={c.id} draggable={canMove} onDragStart={(e) => { e.dataTransfer.setData('text/application-id', c.id); e.dataTransfer.effectAllowed = 'move'; setDragging(c.id) }} onDragEnd={() => { setDragging(null); setOver(null) }}
                    className={cn('relative rounded-lg border border-line bg-white p-2.5 shadow-sm', dragging === c.id && 'opacity-50', c.priority === 'high' && 'border-l-4 border-l-red-500')}>
                    <button type="button" onClick={() => setActive(c.id)} className="w-full text-left">
                      <div className="flex items-start gap-2">
                        <Initials name={c.full_name} />
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-semibold text-ink">{c.full_name}</p>
                          <p className="truncate text-xs text-stone">{c.job_title}</p>
                        </div>
                        <Score value={c.ai_score} status={c.ai_status} size="sm" />
                      </div>
                      <div className="mt-2 flex flex-wrap gap-1">
                        {(c.skills ?? []).slice(0, 4).map((s) => <span key={s} className="rounded bg-sand px-1.5 py-0.5 text-[10px] font-medium">{s}</span>)}
                        {c.experience_years != null && <span className="rounded bg-sand px-1.5 py-0.5 text-[10px] font-medium">{Math.round(Number(c.experience_years))} yrs</span>}
                      </div>
                      <div className="mt-2 flex items-center justify-between text-[10px] text-mist">
                        <span>{fmtDate(c.submitted_at)}{c.recruiter_name ? ` · ${c.recruiter_name}` : ''}</span>
                        <span className="flex items-center gap-1">{c.ai_status !== 'completed' && c.ai_status !== 'skipped' && <Badge value={c.ai_status} />}{c.next_interview_at && <span title={`Interview ${fmtDate(c.next_interview_at, true)}`}><CalendarClock className="size-3" /></span>}{c.priority === 'high' && <Badge value="high" />}</span>
                      </div>
                    </button>
                    {canMove && <span className="sr-only">Drag to move</span>}
                    {canMove && <GripVertical aria-hidden="true" className="float-right -mt-4 size-3.5 text-mist" />}
                  </article>
                ))}
                {byStage(stage).length === 0 && <p className="px-1 py-4 text-center text-[11px] text-mist">Empty</p>}
              </div>
            </section>
          ))}
        </div>
      </div>
      {activeCard && <CandidateDrawer card={activeCard} stages={[...columns, ...side]} team={team} canMove={canMove} onClose={() => setActive(null)} onMove={(to) => move(activeCard.id, to)} onChanged={load} />}
    </div>
  )
}

function CandidateDrawer({ card: c, stages, team, canMove, onClose, onMove, onChanged }: { card: PipelineCard; stages: AppStatus[]; team: Interviewer[]; canMove: boolean; onClose: () => void; onMove: (s: AppStatus) => void; onChanged: () => void }) {
  const [schedule, setSchedule] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)
  useEffect(() => { const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose(); document.addEventListener('keydown', k); return () => document.removeEventListener('keydown', k) }, [onClose])
  const assign = async (patch: { recruiterId?: string | null; priority?: 'low' | 'normal' | 'high' }) => { try { await admin.assign(c.id, patch); onChanged() } catch (e) { setMsg(e instanceof ApiError ? e.message : 'Failed') } }
  return (
    <div className="fixed inset-0 z-[70] flex justify-end bg-black/30" onClick={onClose}>
      <aside role="dialog" aria-modal="true" aria-label={`${c.full_name} details`} className="h-full w-full max-w-xl overflow-y-auto bg-white shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <header className="sticky top-0 flex items-start justify-between gap-3 border-b border-line bg-white px-5 py-3">
          <div className="flex items-center gap-3"><Initials name={c.full_name} className="size-10 text-sm" /><div><h2 className="font-semibold">{c.full_name}</h2><p className="text-xs text-stone">{c.job_title} · {c.job_location}</p></div></div>
          <div className="flex items-center gap-2"><Badge value={c.status} label={stageLabels[c.status]} /><button type="button" onClick={onClose} aria-label="Close" className="rounded-full p-1.5 hover:bg-sand"><X className="size-4" /></button></div>
        </header>
        <div className="grid gap-4 px-5 py-4 text-sm">
          {msg && <Alert>{msg}</Alert>}
          <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs">
            <div><span className="text-stone">Email</span><br /><a href={`mailto:${c.email}`} className="underline">{c.email}</a></div>
            <div><span className="text-stone">Applied</span><br />{fmtDate(c.submitted_at, true)}</div>
            <div><span className="text-stone">Experience</span><br />{c.experience_years != null ? `${Math.round(Number(c.experience_years))} years (parsed)` : 'unknown'}</div>
            <div><span className="text-stone">Next interview</span><br />{c.next_interview_at ? fmtDate(c.next_interview_at, true) : '—'}</div>
          </div>
          {canMove && (
            <div className="grid grid-cols-2 gap-2">
              <label className="text-xs"><span className="mb-1 block font-semibold">Assigned recruiter</span><Sel value={c.assigned_recruiter_id ?? ''} onChange={(e) => assign({ recruiterId: e.target.value || null })} className="!min-h-9"><option value="">Unassigned</option>{team.filter((t) => t.role !== 'interviewer').map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</Sel></label>
              <label className="text-xs"><span className="mb-1 block font-semibold">Priority</span><Sel value={c.priority} onChange={(e) => assign({ priority: e.target.value as 'low' | 'normal' | 'high' })} className="!min-h-9"><option value="low">Low</option><option value="normal">Normal</option><option value="high">High</option></Sel></label>
            </div>
          )}
          <section className="rounded-xl border border-line p-3">
            <h3 className="mb-2 text-xs font-bold tracking-wide uppercase">Screening</h3>
            <ScreeningPanel applicationId={c.id} compact onChanged={onChanged} />
          </section>
          {c.status === 'reviewing' || c.status === 'screening' || c.status === 'new' || c.status === 'on_hold' ? (
            <section className="rounded-xl border border-line p-3"><h3 className="mb-2 text-xs font-bold tracking-wide uppercase">Decision</h3><DecisionBar applicationId={c.id} status={c.status} onDone={onChanged} /></section>
          ) : null}
          {canMove && ['shortlisted', 'interviewing', 'interviewed', 'on_hold'].includes(c.status) && <Btn onClick={() => setSchedule(true)}>Schedule interview</Btn>}
          {canMove && (
            <label className="text-xs"><span className="mb-1 block font-semibold">Move to stage</span>
              <Sel value={c.status} onChange={(e) => onMove(e.target.value as AppStatus)} className="!min-h-9">{stages.map((s) => <option key={s} value={s}>{stageLabels[s]}</option>)}</Sel>
              <span className="mt-1 block text-mist">Shortlisting requires an approval; interviews move the card automatically.</span>
            </label>
          )}
          <div className="flex flex-wrap gap-3 text-xs"><Link to={`/admin/applications/${c.id}`} className="underline">Full application</Link><Link to={`/admin/candidates/${c.candidate_id}`} className="underline">Candidate profile</Link>{c.resume_id && <a href={admin.resumePreviewUrl(c.resume_id)} target="_blank" rel="noreferrer" className="underline">Open CV</a>}</div>
        </div>
      </aside>
      <ScheduleInterviewModal applicationId={c.id} candidate={c.full_name} open={schedule} onClose={() => setSchedule(false)} onDone={onChanged} />
    </div>
  )
}
