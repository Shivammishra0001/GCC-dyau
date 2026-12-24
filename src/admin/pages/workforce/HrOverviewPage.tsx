import { Briefcase, CalendarDays, Database, FilePlus2, Inbox, KanbanSquare, Radar, RefreshCw, Users } from 'lucide-react'
import { Link } from 'react-router'
import { admin, fmtDate, stageLabels, type HrOverview } from '../../api'
import { useAdminAuth } from '../../auth'
import { Alert, Badge, Btn, Card, Stat, Table, Td, useAsync, useAutoReload } from '../../components/ui'

/**
 * HR & recruiter workspace. Every figure is a live database count; the "mine" row is scoped to the signed-in user.
 * Workstreams link to the existing modules (reuse, not duplication). Items that arrive in later phases are listed as
 * planned so nobody mistakes them for working functionality.
 */
export function HrOverviewPage() {
  const { user } = useAdminAuth()
  const { data, error, reload } = useAsync(() => admin.hrOverview(), [])
  useAutoReload(reload, true, 30_000)
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-display text-2xl text-ink">HR workspace</h2>
          <p className="text-sm text-stone">Requirements, candidates, interviews and submissions in one place{user ? ` — signed in as ${user.name}` : ''}.</p>
        </div>
        <div className="flex gap-2">
          <Btn variant="secondary" size="sm" onClick={reload}><RefreshCw className="size-3.5" /> Refresh</Btn>
          <Link to="/admin/jobs/new" className="inline-flex items-center gap-1 rounded-lg bg-ink px-3 py-1.5 text-xs font-semibold text-white hover:bg-charcoal-2"><FilePlus2 className="size-3.5" /> Post a job</Link>
        </div>
      </div>
      {error && <Alert>{error}</Alert>}
      {data && <Counters d={data} />}
      <div className="grid gap-4 lg:grid-cols-3">
        <Workstreams />
        {data && <Pipeline d={data} />}
        {data && <MyInterviews d={data} />}
      </div>
      {data && <RecentSubmissions d={data} />}
    </div>
  )
}

function Counters({ d }: { d: HrOverview }) {
  const c = d.counts, m = d.mine
  return (
    <>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-6">
        <Stat label="Open requirements" value={c.open_requirements} hint={`${c.open_vacancies} vacancies · ${c.draft_requirements} draft`} />
        <Stat label="New applications" value={c.new_applications} hint={`${c.applications_7d} in 7 days`} />
        <Stat label="In process" value={c.in_process} hint="shortlisted → interviewed" />
        <Stat label="Offers open" value={c.offers_open} hint={`${c.hires_this_month} hired this month`} />
        <Stat label="Interviews next 7 days" value={c.interviews_7d} />
        <Stat label="Talent data bank" value={c.talent_bank} hint={`${c.submissions_7d} submissions / 7d · ${c.submissions_needing_review} need review`} />
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="My requirements" value={m.my_requirements} hint="jobs assigned to me" />
        <Stat label="My open applications" value={m.my_open_applications} hint="assigned to me" />
        <Stat label="My candidates" value={m.my_candidates} hint="talent bank profiles I own" />
        <Stat label="Follow-ups due" value={m.my_follow_ups_due} hint="on my applications" />
      </div>
    </>
  )
}

const streams = [
  { to: '/admin/jobs', icon: Briefcase, label: 'Job requirements', hint: 'Create, edit and publish JDs; AI extraction from uploads' },
  { to: '/admin/scraping', icon: Radar, label: 'Candidate hunting', hint: 'Authorised sourcing runs against the talent bank and licensed feeds' },
  { to: '/admin/talent/candidates', icon: Database, label: 'AI Talent Data Bank', hint: 'Search, natural-language queries, matching' },
  { to: '/admin/applications?assignedTo=me', icon: Users, label: 'My candidates', hint: 'Applications assigned to me' },
  { to: '/admin/talent', icon: Inbox, label: 'Candidate submissions', hint: 'Inbox of CVs from the website, jobs and imports' },
  { to: '/admin/pipeline', icon: KanbanSquare, label: 'Recruitment pipeline', hint: 'Kanban across every stage' },
  { to: '/admin/interviews', icon: CalendarDays, label: 'Interview management', hint: 'Scheduling, Google Meet, feedback' },
]
const planned = [
  { label: 'Offers & onboarding', phase: 'Phase 4' }, { label: 'Employee deployment', phase: 'Phase 4' }, { label: 'My placements', phase: 'Phase 2' },
  { label: 'Recruiter performance & incentives', phase: 'Phase 8' },
]
function Workstreams() {
  return (
    <Card title="Workstreams">
      <ul className="grid gap-1.5">
        {streams.map((s) => (
          <li key={s.to}><Link to={s.to} className="flex items-start gap-3 rounded-lg px-2 py-1.5 hover:bg-offwhite"><s.icon className="mt-0.5 size-4 text-orange" aria-hidden="true" /><span><span className="block text-sm font-semibold text-ink">{s.label}</span><span className="block text-xs text-stone">{s.hint}</span></span></Link></li>
        ))}
      </ul>
      <p className="mt-3 text-[11px] font-semibold tracking-wide text-mist uppercase">Planned, not yet available</p>
      <ul className="mt-1 grid gap-0.5 text-xs text-stone">{planned.map((p) => <li key={p.label}>{p.label} <span className="text-mist">· {p.phase}</span></li>)}</ul>
    </Card>
  )
}

function Pipeline({ d }: { d: HrOverview }) {
  const order = ['new', 'screening', 'reviewing', 'shortlisted', 'interviewing', 'interviewed', 'offered', 'hired', 'on_hold']
  const rows = order.map((s) => ({ status: s, count: d.stages.find((x) => x.status === s)?.count ?? 0 }))
  const max = Math.max(1, ...rows.map((r) => r.count))
  return (
    <Card title="Pipeline by stage">
      <ul className="grid gap-1.5">
        {rows.map((r) => (
          <li key={r.status} className="grid grid-cols-[7rem_1fr_2rem] items-center gap-2 text-xs">
            <span className="truncate text-stone">{stageLabels[r.status as keyof typeof stageLabels] ?? r.status}</span>
            <span className="h-2 rounded-full bg-sand"><span className="block h-2 rounded-full bg-ink" style={{ width: `${(r.count / max) * 100}%` }} /></span>
            <span className="text-right font-semibold tabular-nums">{r.count}</span>
          </li>
        ))}
      </ul>
      <Link to="/admin/pipeline" className="mt-3 inline-block text-xs underline">Open the pipeline</Link>
    </Card>
  )
}

function MyInterviews({ d }: { d: HrOverview }) {
  return (
    <Card title="My upcoming interviews">
      {d.myInterviews.length === 0 ? <p className="text-xs text-stone">No scheduled interviews where you are the interviewer or the assigned recruiter.</p> : (
        <ul className="divide-y divide-line">
          {d.myInterviews.map((i) => (
            <li key={i.id} className="py-2 text-sm"><Link to={`/admin/applications/${i.application_id}`} className="font-semibold hover:underline">{i.full_name}</Link><div className="text-xs text-stone">{i.job_title} · {i.round ?? 'interview'} · {i.mode} · {fmtDate(i.scheduled_at, true)}</div></li>
          ))}
        </ul>
      )}
    </Card>
  )
}

function RecentSubmissions({ d }: { d: HrOverview }) {
  return (
    <Card title="Latest candidate submissions" action={<Link to="/admin/talent" className="text-xs underline">Open inbox</Link>}>
      <Table head={['Reference', 'Candidate', 'Kind', 'Status', 'Received']} empty="No submissions yet.">
        {d.recentSubmissions.map((s) => (
          <tr key={s.reference} className="hover:bg-offwhite">
            <Td className="font-mono text-xs">{s.reference}</Td>
            <Td><Link to={`/admin/talent/candidates/${s.candidate_id}`} className="font-semibold hover:underline">{s.full_name}</Link><div className="text-xs text-stone">{s.candidate_reference}</div></Td>
            <Td className="capitalize">{s.kind.replace(/_/g, ' ')}</Td>
            <Td><Badge value={s.status} /></Td>
            <Td className="text-stone">{fmtDate(s.created_at, true)}</Td>
          </tr>
        ))}
      </Table>
    </Card>
  )
}
