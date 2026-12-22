import { useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { admin, fmtDate, stageLabels } from '../api'
import { DecisionBar, ScreeningPanel } from '../components/ScreeningPanel'
import { Alert, Badge, Card, Pager, Score, Sel, Table, Td, screeningInProgress, useAsync, useAutoReload } from '../components/ui'

/** AI Resume Screening: every application with its parsing/scoring state, and the explainable result for the selected one. */
export function ScreeningPage() {
  const [params, setParams] = useSearchParams()
  const page = Number(params.get('page') ?? 1)
  const status = params.get('status') ?? 'reviewing'
  const [selected, setSelected] = useState<string | null>(params.get('open'))
  const { data, error, reload } = useAsync(() => admin.applications({ page, status: status || undefined }), [page, status])
  useAutoReload(reload, Boolean(data?.items.some((a) => screeningInProgress(a.ai_status))))
  const sel = (data?.items ?? []).find((a) => a.id === selected) ?? null
  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
      <Card title="Applications" action={<Sel value={status} onChange={(e) => setParams({ status: e.target.value })} className="!min-h-8 !w-auto text-xs"><option value="">All stages</option>{Object.entries(stageLabels).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Sel>}>
        {error && <Alert>{error}</Alert>}
        <p className="mb-2 text-xs text-stone">Scores are advisory and explain themselves (evidence, gaps, verification items). Nothing moves past Admin Review without a person's decision.</p>
        <Table head={['Candidate', 'Role', 'Stage', 'Screening', 'Score', 'Applied']} empty="No applications in this stage.">
          {(data?.items ?? []).map((a) => (
            <tr key={a.id} className={`cursor-pointer hover:bg-offwhite ${selected === a.id ? 'bg-orange/5' : ''}`} onClick={() => setSelected(a.id)}>
              <Td><span className="font-semibold">{a.full_name}</span><div className="text-xs text-stone">{a.email}</div></Td>
              <Td>{a.job_title}</Td>
              <Td><Badge value={a.status} label={stageLabels[a.status]} /></Td>
              <Td><Badge value={a.ai_status ?? 'pending'} /></Td>
              <Td><Score value={a.ai_score} status={a.ai_status} size="sm" /></Td>
              <Td className="text-stone">{fmtDate(a.submitted_at)}</Td>
            </tr>
          ))}
        </Table>
        <Pager page={page} total={data?.total ?? 0} limit={25} onPage={(p) => setParams({ status, page: String(p) })} />
      </Card>
      <div className="grid gap-4 self-start">
        {sel ? (
          <>
            <Card title={<span>{sel.full_name} <span className="font-normal text-stone">· {sel.job_title}</span></span>} action={<Link to={`/admin/applications/${sel.id}`} className="text-xs underline">Open application</Link>}>
              <ScreeningPanel applicationId={sel.id} onChanged={reload} />
            </Card>
            <Card title="Human decision"><DecisionBar applicationId={sel.id} status={sel.status} onDone={() => { reload() }} /></Card>
          </>
        ) : <Card><p className="text-sm text-stone">Select an application to see its screening result, evidence and suggested interview questions.</p></Card>}
      </div>
    </div>
  )
}
