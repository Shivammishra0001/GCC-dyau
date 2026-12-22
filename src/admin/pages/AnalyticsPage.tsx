import { useState } from 'react'
import { admin } from '../api'
import { Alert, Card, Stat, Table, Td, useAsync } from '../components/ui'

/** Website analytics from first-party events (server/services/analytics.ts). Nothing here is estimated. */
export function AnalyticsPage() {
  const [days, setDays] = useState(30)
  const { data, error, loading } = useAsync(() => admin.analytics(days), [days])
  if (error) return <Alert>{error}</Alert>
  if (loading || !data) return <p className="text-sm text-stone">Loading…</p>
  const t = data.totals
  const max = Math.max(1, ...data.daily.map((d) => d.page_views))
  const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : '—')
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-stone">Collected by the site's own beacon. Bots are excluded from totals; no personal data is stored.</p>
        <div className="flex gap-1">{[7, 30, 90].map((d) => <button key={d} type="button" onClick={() => setDays(d)} className={`rounded-full px-3 py-1 text-xs font-semibold ${days === d ? 'bg-ink text-white' : 'bg-white text-stone ring-1 ring-line'}`}>{d} days</button>)}</div>
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-8">
        <Stat label="Visits" value={t.visits} /><Stat label="Unique visitors" value={t.unique_visitors} /><Stat label="Page views" value={t.page_views} /><Stat label="Job views" value={t.job_views} />
        <Stat label="Application starts" value={t.application_starts} /><Stat label="Applications" value={t.applications} hint={`${pct(t.applications, t.application_starts)} of starts`} /><Stat label="Hire Talent clicks" value={t.hire_talent_clicks} /><Stat label="Employer enquiries" value={t.employer_enquiries} hint={`${t.enquiries} contact enquiries`} />
      </div>
      <Card title="Daily page views">
        {data.daily.length === 0 ? <p className="text-sm text-stone">No events in this window yet.</p> : (
          <div className="flex h-40 items-end gap-1" role="img" aria-label="Daily page views bar chart">
            {data.daily.map((d) => (
              <div key={d.day} className="group relative flex-1"><div className="rounded-t bg-orange/80" style={{ height: `${(d.page_views / max) * 150}px` }} /><div className="pointer-events-none absolute -top-8 left-1/2 hidden -translate-x-1/2 rounded bg-ink px-1.5 py-0.5 text-[10px] whitespace-nowrap text-white group-hover:block">{d.day}: {d.page_views} views · {d.visitors} visitors</div></div>
            ))}
          </div>
        )}
      </Card>
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        <Card title="Popular pages"><Table head={['Path', 'Views']}>{data.pages.map((p) => <tr key={p.path}><Td className="font-mono text-xs">{p.path}</Td><Td className="tabular-nums">{p.views}</Td></tr>)}</Table></Card>
        <Card title="Traffic sources"><Table head={['Source', 'Visits']}>{data.sources.map((s) => <tr key={s.source}><Td>{s.source}</Td><Td className="tabular-nums">{s.visits}</Td></tr>)}</Table></Card>
        <Card title="Devices"><Table head={['Device', 'Visits']}>{data.devices.map((d) => <tr key={d.device}><Td className="capitalize">{d.device}</Td><Td className="tabular-nums">{d.visits}</Td></tr>)}</Table></Card>
        <Card title="Visitor countries" ><p className="mb-2 text-xs text-stone">From the edge network's country header; "??" means unknown.</p><Table head={['Country', 'Visitors']}>{data.countries.map((c) => <tr key={c.country}><Td>{c.country}</Td><Td className="tabular-nums">{c.visitors}</Td></tr>)}</Table></Card>
        <Card title="Job pages"><Table head={['Job', 'Views', 'Applications']}>{data.jobs.map((j) => <tr key={j.job_id}><Td>{j.title ?? j.job_id}</Td><Td className="tabular-nums">{j.views}</Td><Td className="tabular-nums">{j.applications}</Td></tr>)}</Table></Card>
        <Card title="Application funnel (sessions)"><ul className="grid gap-2 text-sm"><li className="flex justify-between"><span>Viewed a job</span><strong>{data.funnel.viewed}</strong></li><li className="flex justify-between"><span>Started an application</span><strong>{data.funnel.started} <span className="font-normal text-stone">({pct(data.funnel.started, data.funnel.viewed)})</span></strong></li><li className="flex justify-between"><span>Submitted</span><strong>{data.funnel.submitted} <span className="font-normal text-stone">({pct(data.funnel.submitted, data.funnel.started)})</span></strong></li></ul></Card>
      </div>
    </div>
  )
}
