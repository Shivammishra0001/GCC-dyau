import { useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { ApiError } from '../../lib/api'
import { admin, fmtDate, type Template } from '../api'
import { useAdminAuth } from '../auth'
import { Alert, Badge, Btn, Card, F, In, Pager, Sel, Ta, Table, Td, Toggle, useAsync } from '../components/ui'

export function CommunicationsPage() {
  const [params, setParams] = useSearchParams()
  const tab = params.get('tab') ?? 'log'
  return (
    <div className="grid gap-4">
      <div className="flex gap-1">{[['log', 'Delivery log'], ['templates', 'Templates']].map(([k, l]) => <button key={k} type="button" onClick={() => setParams({ tab: k })} className={`rounded-full px-3 py-1 text-xs font-semibold ${tab === k ? 'bg-ink text-white' : 'bg-white text-stone ring-1 ring-line hover:text-ink'}`}>{l}</button>)}</div>
      {tab === 'log' ? <DeliveryLog /> : <Templates />}
    </div>
  )
}

function DeliveryLog() {
  const [page, setPage] = useState(1)
  const [status, setStatus] = useState('')
  const { data, error } = useAsync(() => admin.deliveries({ page, status: status || undefined }), [page, status])
  return (
    <Card title="Emails" action={<Sel value={status} onChange={(e) => { setStatus(e.target.value); setPage(1) }} className="!min-h-8 !w-auto text-xs"><option value="">All</option>{['queued', 'sent', 'delivered', 'failed', 'skipped'].map((s) => <option key={s}>{s}</option>)}</Sel>}>
      {error && <Alert>{error}</Alert>}
      <p className="mb-2 text-xs text-stone">Every automated message is logged here before it is sent. <em>Skipped</em> means no email provider is configured; <em>sent</em> is only recorded when the provider accepted the message.</p>
      <Table head={['When', 'Template', 'To', 'Subject', 'Status', 'Related']} empty="No messages yet.">
        {(data?.items ?? []).map((d) => (
          <tr key={d.id} className="hover:bg-offwhite">
            <Td className="text-stone">{fmtDate(d.sent_at ?? d.created_at, true)}</Td>
            <Td><span className="font-mono text-xs">{d.template_key}</span></Td>
            <Td>{d.recipient}</Td>
            <Td className="max-w-xs"><span className="line-clamp-2">{d.subject}</span>{d.error && <div className="text-xs text-red-700">{d.error}</div>}</Td>
            <Td><Badge value={d.status} /></Td>
            <Td className="text-xs">{d.related_type === 'application' && d.related_id ? <Link to={`/admin/applications/${d.related_id}`} className="underline">application</Link> : d.related_type ?? '—'}</Td>
          </tr>
        ))}
      </Table>
      <Pager page={page} total={data?.total ?? 0} limit={50} onPage={setPage} />
    </Card>
  )
}

function Templates() {
  const { user } = useAdminAuth()
  const { data, error, reload } = useAsync(() => admin.templates(), [])
  const [edit, setEdit] = useState<Template | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const canEdit = user && ['super_admin', 'admin'].includes(user.role)
  const save = async () => { if (!edit) return; try { await admin.saveTemplate(edit.key, { subject: edit.subject, body_text: edit.body_text, enabled: edit.enabled }); setMsg('Template saved.'); setEdit(null); reload() } catch (e) { setMsg(e instanceof ApiError ? e.message : 'Failed') } }
  return (
    <div className="grid gap-4 lg:grid-cols-[20rem_1fr]">
      <Card title="Templates">
        {error && <Alert>{error}</Alert>}
        <ul className="divide-y divide-line text-sm">{(data ?? []).map((t) => <li key={t.key}><button type="button" onClick={() => { setEdit({ ...t }); setMsg(null) }} className={`flex w-full items-center justify-between py-2 text-left ${edit?.key === t.key ? 'font-semibold' : ''}`}><span><span className="font-mono text-xs">{t.key}</span><span className="block text-xs text-stone">{t.description}</span></span>{!t.enabled && <Badge value="cancelled" label="off" />}</button></li>)}</ul>
      </Card>
      <Card title={edit ? `Edit: ${edit.key}` : 'Select a template'} action={edit && canEdit ? <Btn size="sm" onClick={save}>Save</Btn> : undefined}>
        {msg && <Alert kind={msg.includes('saved') ? 'success' : 'error'}>{msg}</Alert>}
        {edit ? (
          <div className="grid gap-3">
            <Toggle checked={edit.enabled} onChange={(v) => setEdit({ ...edit, enabled: v })} label="Enabled" hint="Disabled templates are logged as skipped instead of sent." />
            <F label="Subject"><In value={edit.subject} onChange={(e) => setEdit({ ...edit, subject: e.target.value })} readOnly={!canEdit} /></F>
            <F label="Body (plain text)" hint={`Variables: ${edit.variables.map((v) => `{{${v}}}`).join(' ')}`}><Ta rows={14} value={edit.body_text} onChange={(e) => setEdit({ ...edit, body_text: e.target.value })} readOnly={!canEdit} /></F>
            {!canEdit && <p className="text-xs text-stone">Only administrators can edit templates.</p>}
          </div>
        ) : <p className="text-sm text-stone">Templates drive every automated email. Variables in double braces are filled from the application, job and interview.</p>}
      </Card>
    </div>
  )
}
