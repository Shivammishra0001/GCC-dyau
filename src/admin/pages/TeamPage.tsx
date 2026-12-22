import { useState, type FormEvent } from 'react'
import { ApiError } from '../../lib/api'
import { admin, fmtDate, roleLabels, type Role, type TeamMember } from '../api'
import { useAdminAuth } from '../auth'
import { Alert, Badge, Btn, Card, F, In, Modal, Sel, Table, Td, useAsync } from '../components/ui'

const assignable: Role[] = ['admin', 'recruiter', 'interviewer', 'viewer']
const roleHelp: Record<Role, string> = { super_admin: 'Everything, including settings.', admin: 'Full recruitment, team, content and integrations.', recruiter: 'Jobs, applications, decisions, interviews, communications.', interviewer: 'Only applications they are assigned to interview; feedback and notes.', viewer: 'Read-only pipeline, jobs and reports.' }

export function TeamPage() {
  const { user } = useAdminAuth()
  const { data, error, reload } = useAsync(() => admin.team(), [])
  const [open, setOpen] = useState(false)
  const [secret, setSecret] = useState<{ email: string; password: string } | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const patch = async (m: TeamMember, p: Parameters<typeof admin.updateMember>[1]) => { try { await admin.updateMember(m.id, p); reload() } catch (e) { setMsg(e instanceof ApiError ? e.message : 'Failed') } }
  const reset = async (m: TeamMember) => { if (!window.confirm(`Reset the password for ${m.email}? Their sessions end immediately.`)) return; const r = await admin.resetMemberPassword(m.id); setSecret({ email: m.email, password: r.tempPassword }) }
  return (
    <div className="grid gap-4">
      <Card title="Team members" action={<Btn size="sm" onClick={() => setOpen(true)}>Add member</Btn>}>
        {error && <Alert>{error}</Alert>}
        {msg && <Alert>{msg}</Alert>}
        {secret && <Alert kind="success"><strong>One-time password for {secret.email}:</strong> <code className="rounded bg-white px-1 py-0.5">{secret.password}</code> — share it securely; it is not shown again and must be changed at first sign-in.</Alert>}
        <Table head={['Member', 'Role', 'Workload', 'Calendar', 'Last sign-in', 'Status', '']} empty="No members.">
          {(data ?? []).map((m) => (
            <tr key={m.id} className="hover:bg-offwhite">
              <Td><span className="font-semibold">{m.name}</span><div className="text-xs text-stone">{m.email} · {m.timezone}</div></Td>
              <Td>{m.role === 'super_admin' ? <Badge value="super_admin" /> : <Sel value={m.role} onChange={(e) => patch(m, { role: e.target.value as Role })} className="!min-h-8 !w-auto text-xs">{assignable.map((r) => <option key={r} value={r}>{roleLabels[r]}</option>)}</Sel>}</Td>
              <Td className="text-xs">{m.open_assignments} open · {m.upcoming_interviews} interviews</Td>
              <Td>{m.calendar_status ? <Badge value={m.calendar_status} /> : <span className="text-xs text-mist">not connected</span>}</Td>
              <Td className="text-stone">{fmtDate(m.last_login_at, true)}</Td>
              <Td>{m.is_active ? <Badge value="connected" label="active" /> : <Badge value="cancelled" label="inactive" />}</Td>
              <Td>{m.role !== 'super_admin' && m.id !== user?.id && <div className="flex gap-1"><Btn size="sm" variant="secondary" onClick={() => patch(m, { is_active: !m.is_active })}>{m.is_active ? 'Deactivate' : 'Reactivate'}</Btn><Btn size="sm" variant="ghost" onClick={() => reset(m)}>Reset password</Btn></div>}</Td>
            </tr>
          ))}
        </Table>
      </Card>
      <Card title="Roles">
        <ul className="grid gap-1 text-sm sm:grid-cols-2">{(Object.keys(roleHelp) as Role[]).map((r) => <li key={r}><Badge value={r} label={roleLabels[r]} /> <span className="text-stone">{roleHelp[r]}</span></li>)}</ul>
        <p className="mt-2 text-xs text-stone">Permissions are enforced by the API on every request; the sidebar only hides what a role cannot use.</p>
      </Card>
      <AddMember open={open} onClose={() => setOpen(false)} onDone={(r) => { setSecret(r); reload() }} />
    </div>
  )
}

function AddMember({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: (r: { email: string; password: string }) => void }) {
  const [f, setF] = useState({ name: '', email: '', role: 'recruiter' as Role, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone })
  const [err, setErr] = useState<string | null>(null)
  const submit = async (e: FormEvent) => { e.preventDefault(); setErr(null); try { const r = await admin.createMember(f); onDone({ email: f.email, password: r.tempPassword }); onClose(); setF({ ...f, name: '', email: '' }) } catch (e2) { setErr(e2 instanceof ApiError ? e2.message : 'Failed') } }
  return (
    <Modal open={open} onClose={onClose} title="Add team member">
      <form onSubmit={submit} className="grid gap-3">
        {err && <Alert>{err}</Alert>}
        <F label="Name"><In required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></F>
        <F label="Email"><In type="email" required value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></F>
        <F label="Role" hint={roleHelp[f.role]}><Sel value={f.role} onChange={(e) => setF({ ...f, role: e.target.value as Role })}>{assignable.map((r) => <option key={r} value={r}>{roleLabels[r]}</option>)}</Sel></F>
        <F label="Timezone"><In value={f.timezone} onChange={(e) => setF({ ...f, timezone: e.target.value })} /></F>
        <p className="text-xs text-stone">A one-time password is generated and shown once. No email is sent automatically.</p>
        <div className="flex justify-end gap-2"><Btn variant="secondary" type="button" onClick={onClose}>Cancel</Btn><Btn type="submit">Create</Btn></div>
      </form>
    </Modal>
  )
}
