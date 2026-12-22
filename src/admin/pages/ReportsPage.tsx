import { useState } from 'react'
import { Link } from 'react-router'
import { admin, stageLabels } from '../api'
import { Alert, Badge, Card, Sel, Stat, Table, Td, useAsync } from '../components/ui'

const n = (v: string | number | null | undefined, suffix = '') => (v == null ? '—' : `${Number(v)}${suffix}`)

/** Recruitment metrics computed in SQL from live data. Website traffic analytics stay on their own page. */
export function ReportsPage() {
  const [days, setDays] = useState(30)
  const { data, error } = useAsync(() => admin.report(days), [days])
  if (error) return <Alert>{error}</Alert>
  if (!data) return <p className="text-sm text-stone">Loading…</p>
  const conv = data.conversion
  const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : '—')
  return (
    <div className="grid gap-4">
      <div className="flex items-center justify-between"><p className="text-sm text-stone">Recruitment performance for the last {days} days. <Link to="/admin/analytics" className="underline">Website analytics →</Link></p><Sel value={days} onChange={(e) => setDays(Number(e.target.value))} className="!min-h-8 !w-auto text-xs"><option value={7}>7 days</option><option value={30}>30 days</option><option value={90}>90 days</option><option value={365}>1 year</option></Sel></div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <Stat label="Applications" value={conv.applications} />
        <Stat label="Shortlisted" value={conv.shortlisted} hint={pct(conv.shortlisted, conv.applications)} />
        <Stat label="Interviewed" value={conv.interviewed} hint={pct(conv.interviewed, conv.applications)} />
        <Stat label="Hired" value={conv.hired} hint={pct(conv.hired, conv.applications)} />
        <Stat label="Time to decision" value={n(data.timeToReview.median_hours, 'h')} hint={`median · avg ${n(data.timeToReview.avg_hours, 'h')} · ${data.timeToReview.decided} decided`} />
        <Stat label="Time to hire" value={n(data.timeToHire.avg_days, 'd')} hint={`average over ${data.timeToHire.hires} hires`} />
      </div>
      <div className="grid gap-4 lg:grid-cols-3">
        <Card title="Applications per job" className="lg:col-span-2">
          <Table head={['Job', 'Status', 'Applications', 'Shortlisted', 'Hired', 'Avg score']} empty="No applications in this period.">
            {data.perJob.map((j) => <tr key={j.id} className="hover:bg-offwhite"><Td><Link to={`/admin/jobs/${j.id}`} className="font-semibold hover:underline">{j.title}</Link></Td><Td><Badge value={j.status} /></Td><Td>{j.applications}</Td><Td>{j.shortlisted}</Td><Td>{j.hired}</Td><Td>{j.avg_score ?? '—'}</Td></tr>)}
          </Table>
        </Card>
        <Card title="Pipeline (all time)">
          <ul className="grid gap-1.5 text-sm">{(Object.keys(stageLabels) as (keyof typeof stageLabels)[]).map((s) => <li key={s} className="flex items-center justify-between"><Badge value={s} label={stageLabels[s]} /><Link to={`/admin/pipeline?stage=${s}`} className="font-semibold tabular-nums hover:underline">{data.pipeline.find((p) => p.status === s)?.count ?? 0}</Link></li>)}</ul>
        </Card>
        <Card title="Recruiter workload" className="lg:col-span-2">
          <Table head={['Member', 'Role', 'Open applications', 'Awaiting review', 'Upcoming interviews']} empty="No active members.">
            {data.workload.map((w) => <tr key={w.id}><Td className="font-semibold">{w.name}</Td><Td><Badge value={w.role} /></Td><Td>{w.open_applications}</Td><Td>{w.awaiting_review}</Td><Td>{w.upcoming_interviews}</Td></tr>)}
          </Table>
        </Card>
        <div className="grid gap-4">
          <Card title="Interviews (period)"><dl className="grid grid-cols-2 gap-2 text-sm"><div><dt className="text-xs text-stone">Scheduled</dt><dd className="font-display text-2xl">{data.interviews.scheduled}</dd></div><div><dt className="text-xs text-stone">Completed</dt><dd className="font-display text-2xl">{data.interviews.completed}</dd></div><div><dt className="text-xs text-stone">Cancelled</dt><dd className="font-display text-2xl">{data.interviews.cancelled}</dd></div><div><dt className="text-xs text-stone">No-show</dt><dd className="font-display text-2xl">{data.interviews.no_show}</dd></div></dl></Card>
          <Card title="Screening status"><ul className="grid gap-1 text-sm">{data.aiStatus.map((a) => <li key={a.ai_status} className="flex items-center justify-between"><Badge value={a.ai_status} /><span className="font-semibold tabular-nums">{a.count}</span></li>)}</ul></Card>
        </div>
      </div>
    </div>
  )
}
