import { useState } from 'react'
import { admin, fmtDate } from '../api'
import { Alert, Card, Pager, Sel, Table, Td, useAsync } from '../components/ui'

export function ActivitiesPage() {
  const [page, setPage] = useState(1)
  const [entity, setEntity] = useState('')
  const { data, error } = useAsync(() => admin.activity(page, entity || undefined), [page, entity])
  return (
    <Card title="Activity log" action={<Sel value={entity} onChange={(e) => { setEntity(e.target.value); setPage(1) }} className="!min-h-8 !w-auto text-xs"><option value="">All</option>{['application', 'job', 'candidate', 'interview', 'resume', 'contact_enquiry', 'employer_enquiry', 'website_content', 'admin_user'].map((t) => <option key={t} value={t}>{t}</option>)}</Sel>}>
      {error && <Alert>{error}</Alert>}
      <Table head={['When', 'Actor', 'Action', 'Entity', 'Details']} empty="No activity recorded.">
        {(data?.items ?? []).map((a) => (
          <tr key={a.id} className="hover:bg-offwhite">
            <Td className="whitespace-nowrap text-stone">{fmtDate(a.created_at, true)}</Td>
            <Td>{a.actor_email ?? a.actor_type}</Td>
            <Td className="font-mono text-xs">{a.action}</Td>
            <Td className="text-xs">{a.entity_type ?? '—'}{a.entity_id && <div className="truncate text-mist" title={a.entity_id}>{a.entity_id.slice(0, 8)}…</div>}</Td>
            <Td className="max-w-md truncate text-xs text-stone" title={a.details ? JSON.stringify(a.details) : ''}>{a.details ? JSON.stringify(a.details) : ''}</Td>
          </tr>
        ))}
      </Table>
      <Pager page={page} total={data?.total ?? 0} limit={50} onPage={setPage} />
    </Card>
  )
}
