import { Link } from 'react-router'
import { admin, fmtDate, stageLabels } from '../api'
import { Alert, Badge, Card, Score, Stat, Table, Td, screeningInProgress, useAsync, useAutoReload } from '../components/ui'

/** Overview: live recruitment counters (from the database), integration health and the work queue for today. */
export function DashboardPage() {
  const { data, error, loading, reload } = useAsync(() => admin.dashboard(), [])
  const ov = useAsync(() => admin.overview(), [])
  // Screening runs in the background (minutes on a local model): keep the recent list fresh until every row has a result.
  const screeningRunning = Boolean(data?.recentApplications.some((a) => screeningInProgress(a.ai_status)))
  useAutoReload(reload, screeningRunning)
  useAutoReload(ov.reload, screeningRunning)
  if (loading) return <p className="text-sm text-stone">Loading…</p>
  if (error || !data) return <p className="text-sm text-red-700">{error ?? 'Failed to load'}</p>
  const s = data.stats
  const r = ov.data?.stats ?? {}
  return (
    <div className="grid gap-4">
      {ov.data && (ov.data.stats.failed_jobs > 0 || ov.data.stats.failed_screenings > 0) && <Alert>{ov.data.stats.failed_jobs} background job(s) and {ov.data.stats.failed_screenings} screening(s) failed. <Link to="/admin/automation" className="underline">Open Automation Workflows</Link> to retry.</Alert>}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-8">
        <Stat label="Total applications" value={r.total_applications ?? s.applications} hint={`${r.new_today ?? 0} today`} />
        <Stat label="Pending screening" value={r.pending_screening ?? 0} hint="in the background queue" />
        <Stat label="Pending approval" value={r.pending_approval ?? 0} hint="awaiting a human decision" />
        <Stat label="Shortlisted" value={r.shortlisted ?? 0} hint="ready to schedule" />
        <Stat label="Upcoming interviews" value={r.upcoming_interviews ?? s.upcoming_interviews} hint={`${r.completed_interviews ?? 0} completed`} />
        <Stat label="Open positions" value={r.open_positions ?? s.published_jobs} hint={`${s.draft_jobs} draft`} />
        <Stat label="Open enquiries" value={s.open_enquiries} hint={`${s.visitors_7d} visitors / 7d`} />
        <div className="rounded-xl border border-line bg-ink p-4 text-white">
          <p className="text-xs font-semibold uppercase tracking-wide text-white/60">Quick actions</p>
          <div className="mt-2 flex flex-col gap-1 text-sm">
            <Link to="/admin/pipeline" className="underline">Open the pipeline</Link>
            <Link to="/admin/screening?status=reviewing" className="underline">Review screened candidates</Link>
            <Link to="/admin/jobs/new" className="underline">Create a job</Link>
          </div>
        </div>
      </div>
      {ov.data && (
        <div className="flex flex-wrap gap-2 text-xs">
          <span className="inline-flex items-center gap-1 rounded-full bg-white px-2.5 py-1 ring-1 ring-line">AI model <Badge value={ov.data.ai.configured ? 'connected' : 'cancelled'} label={ov.data.ai.configured ? `${ov.data.ai.provider} · ${ov.data.ai.model}` : 'rule-based fallback'} /></span>
          <span className="inline-flex items-center gap-1 rounded-full bg-white px-2.5 py-1 ring-1 ring-line">Google Calendar <Badge value={ov.data.google.configured ? 'connected' : 'cancelled'} label={ov.data.google.configured ? 'configured' : 'not configured'} /></span>
          <span className="inline-flex items-center gap-1 rounded-full bg-white px-2.5 py-1 ring-1 ring-line">Email <Badge value={ov.data.email.provider === 'none' ? 'cancelled' : 'connected'} label={ov.data.email.provider} /></span>
          <span className="inline-flex items-center gap-1 rounded-full bg-white px-2.5 py-1 ring-1 ring-line">Auto-screening <Badge value={ov.data.automation.autoScreening ? 'connected' : 'cancelled'} label={ov.data.automation.autoScreening ? 'on' : 'off'} /></span>
          <Link to="/admin/integrations" className="self-center underline">Integrations</Link>
        </div>
      )}
      <div className="grid gap-4 lg:grid-cols-3">
        <Card title="Recent applications" className="lg:col-span-2" action={<Link to="/admin/applications" className="text-xs underline">View all</Link>}>
          <Table head={['Candidate', 'Role', 'Status', 'Match', 'Submitted']} empty="No applications yet.">
            {data.recentApplications.map((a) => (
              <tr key={a.id} className="hover:bg-offwhite">
                <Td><Link to={`/admin/applications/${a.id}`} className="font-semibold hover:underline">{a.full_name}</Link><div className="text-xs text-stone">{a.email}</div></Td>
                <Td>{a.job_title}</Td>
                <Td><Badge value={a.status} /></Td>
                <Td><Score value={a.ai_score} status={a.ai_status} size="sm" /></Td>
                <Td className="text-stone">{fmtDate(a.submitted_at, true)}</Td>
              </tr>
            ))}
          </Table>
        </Card>
        <div className="grid gap-4">
          <Card title="Pipeline">
            <ul className="grid gap-1.5 text-sm">
              {(Object.keys(stageLabels) as (keyof typeof stageLabels)[]).map((st) => {
                const n = data.pipeline.find((p) => p.status === st)?.count ?? 0
                return (
                  <li key={st} className="flex items-center justify-between"><Badge value={st} label={stageLabels[st]} /><Link to={`/admin/pipeline?stage=${st}`} className="font-semibold tabular-nums hover:underline">{n}</Link></li>
                )
              })}
            </ul>
          </Card>
          <Card title="Upcoming interviews" action={<Link to="/admin/interviews" className="text-xs underline">Calendar</Link>}>
            {data.upcomingInterviews.length === 0 ? <p className="text-sm text-stone">None scheduled.</p> : (
              <ul className="divide-y divide-line text-sm">
                {data.upcomingInterviews.map((i) => (
                  <li key={i.id} className="py-2"><p className="font-semibold">{i.full_name}</p><p className="text-xs text-stone">{i.job_title} · {fmtDate(i.scheduled_at, true)} · {i.mode}</p></li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
    </div>
  )
}
