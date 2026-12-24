import { useState, type FormEvent } from 'react'
import { ApiError } from '../../lib/api'
import { admin, fmtDate, hasRole, portalRoles, roleLabels, type LegalEntity, type Role, type TeamMember } from '../api'
import { useAdminAuth } from '../auth'
import { Alert, Badge, Btn, Card, F, In, Modal, Sel, Table, Td, useAsync } from '../components/ui'

const roleHelp: Record<Role, string> = {
  super_admin: 'Everything, including settings.', admin: 'Full recruitment, team, content and integrations.', recruiter: 'Jobs, applications, decisions, interviews, communications.',
  interviewer: 'Only applications they are assigned to interview.', viewer: 'Read-only recruitment data.',
  hr_manager: 'Recruitment plus team management (within their role ceiling), organisation and the HR workspace.',
  operations_manager: 'Read recruitment data; projects and deployments once those modules are enabled.', project_manager: 'Timesheet and assignment approvals once those modules are enabled.',
  finance_manager: 'Payroll and invoicing approvals once those modules are enabled.', finance_executive: 'Payroll and invoice preparation once those modules are enabled.',
  employee: 'Employee self-service portal (not yet enabled). No admin access.', client: 'Client portal (not yet enabled). No admin access.',
}

/** One account per person, several roles each. Who can grant what is decided by the API (assignable roles). */
export function TeamPage() {
  const { user } = useAdminAuth()
  const { data, error, reload } = useAsync(() => admin.team(), [])
  const assignable = useAsync(() => admin.assignableRoles(), [])
  const entities = useAsync(() => admin.entities(), [])
  const canScope = hasRole(user, 'super_admin', 'admin', 'hr_manager')
  const [open, setOpen] = useState(false)
  const [editing, setEditing] = useState<TeamMember | null>(null)
  const [secret, setSecret] = useState<{ email: string; password: string } | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const patch = async (m: TeamMember, p: Parameters<typeof admin.updateMember>[1]) => { setMsg(null); try { await admin.updateMember(m.id, p); reload() } catch (e) { setMsg(e instanceof ApiError ? e.message : 'Failed') } }
  const reset = async (m: TeamMember) => { if (!window.confirm(`Reset the password for ${m.email}? Their sessions end immediately.`)) return; try { const r = await admin.resetMemberPassword(m.id); setSecret({ email: m.email, password: r.tempPassword }) } catch (e) { setMsg(e instanceof ApiError ? e.message : 'Failed') } }
  const entityName = (id: string) => entities.data?.find((e) => e.id === id)?.code ?? '…'
  return (
    <div className="grid gap-4">
      <Card title="Team members" action={<Btn size="sm" onClick={() => setOpen(true)}>Add member</Btn>}>
        {error && <Alert>{error}</Alert>}
        {msg && <Alert>{msg}</Alert>}
        {secret && <Alert kind="success"><strong>One-time password for {secret.email}:</strong> <code className="rounded bg-white px-1 py-0.5">{secret.password}</code> — share it securely; it is not shown again and must be changed at first sign-in.</Alert>}
        <Table head={['Member', 'Roles', 'Entity scope', 'Workload', 'Calendar', 'Last sign-in', 'Status', '']} empty="No members.">
          {(data ?? []).map((m) => (
            <tr key={m.id} className="hover:bg-offwhite">
              <Td><span className="font-semibold">{m.name}</span><div className="text-xs text-stone">{m.email} · {m.timezone}</div></Td>
              <Td><div className="flex flex-wrap gap-1">{(m.roles ?? [m.role]).map((r) => <Badge key={r} value={r} label={roleLabels[r]} />)}</div></Td>
              <Td className="text-xs">{m.entity_scopes?.length ? m.entity_scopes.map(entityName).join(', ') : <span className="text-mist">all entities</span>}</Td>
              <Td className="text-xs">{m.open_assignments} open · {m.upcoming_interviews} interviews</Td>
              <Td>{m.calendar_status ? <Badge value={m.calendar_status} /> : <span className="text-xs text-mist">not connected</span>}</Td>
              <Td className="text-stone">{fmtDate(m.last_login_at, true)}</Td>
              <Td>{m.is_active ? <Badge value="connected" label="active" /> : <Badge value="cancelled" label="inactive" />}</Td>
              <Td>{m.role !== 'super_admin' && m.id !== user?.id && <div className="flex gap-1"><Btn size="sm" variant="secondary" onClick={() => setEditing(m)}>Roles</Btn><Btn size="sm" variant="secondary" onClick={() => patch(m, { is_active: !m.is_active })}>{m.is_active ? 'Deactivate' : 'Reactivate'}</Btn><Btn size="sm" variant="ghost" onClick={() => reset(m)}>Reset password</Btn></div>}</Td>
            </tr>
          ))}
        </Table>
      </Card>
      <Card title="Roles">
        <ul className="grid gap-1 text-sm sm:grid-cols-2">{(Object.keys(roleHelp) as Role[]).map((r) => <li key={r}><Badge value={r} label={roleLabels[r]} /> <span className="text-stone">{roleHelp[r]}</span></li>)}</ul>
        <p className="mt-2 text-xs text-stone">Permissions are enforced by the API on every request; the sidebar only hides what a role cannot use. A person holds one account with as many roles as their job needs. You can grant: {(assignable.data ?? []).map((r) => roleLabels[r]).join(', ') || '—'}.</p>
      </Card>
      <AddMember open={open} assignable={assignable.data ?? []} onClose={() => setOpen(false)} onDone={(r) => { setSecret(r); reload() }} />
      {editing && <RolesModal member={editing} assignable={assignable.data ?? []} entities={entities.data ?? []} canScope={canScope} onClose={() => setEditing(null)} onDone={() => { setEditing(null); reload() }} />}
    </div>
  )
}

function RolePicker({ primary, extra, assignable, onChange }: { primary: Role; extra: Role[]; assignable: Role[]; onChange: (primary: Role, extra: Role[]) => void }) {
  return (
    <>
      <F label="Primary role" hint={roleHelp[primary]}><Sel value={primary} onChange={(e) => onChange(e.target.value as Role, extra.filter((r) => r !== e.target.value))}>{assignable.filter((r) => !portalRoles.includes(r)).map((r) => <option key={r} value={r}>{roleLabels[r]}</option>)}</Sel></F>
      <F label="Additional roles" hint="The same account can act in several roles; permissions add up.">
        <div className="grid gap-1 sm:grid-cols-2">
          {assignable.filter((r) => r !== primary).map((r) => (
            <label key={r} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={extra.includes(r)} onChange={(e) => onChange(primary, e.target.checked ? [...extra, r] : extra.filter((x) => x !== r))} /> {roleLabels[r]}</label>
          ))}
        </div>
      </F>
    </>
  )
}

function AddMember({ open, assignable, onClose, onDone }: { open: boolean; assignable: Role[]; onClose: () => void; onDone: (r: { email: string; password: string }) => void }) {
  const [f, setF] = useState({ name: '', email: '', role: 'recruiter' as Role, roles: [] as Role[], timezone: Intl.DateTimeFormat().resolvedOptions().timeZone })
  const [err, setErr] = useState<string | null>(null)
  const submit = async (e: FormEvent) => { e.preventDefault(); setErr(null); try { const r = await admin.createMember(f); onDone({ email: f.email, password: r.tempPassword }); onClose(); setF({ ...f, name: '', email: '', roles: [] }) } catch (e2) { setErr(e2 instanceof ApiError ? e2.message : 'Failed') } }
  return (
    <Modal open={open} onClose={onClose} title="Add team member">
      <form onSubmit={submit} className="grid gap-3">
        {err && <Alert>{err}</Alert>}
        <F label="Name"><In required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></F>
        <F label="Email"><In type="email" required value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></F>
        <RolePicker primary={f.role} extra={f.roles} assignable={assignable} onChange={(role, roles) => setF({ ...f, role, roles })} />
        <F label="Timezone"><In value={f.timezone} onChange={(e) => setF({ ...f, timezone: e.target.value })} /></F>
        <p className="text-xs text-stone">A one-time password is generated and shown once. No email is sent automatically.</p>
        <div className="flex justify-end gap-2"><Btn variant="secondary" type="button" onClick={onClose}>Cancel</Btn><Btn type="submit">Create</Btn></div>
      </form>
    </Modal>
  )
}

function RolesModal({ member, assignable, entities, canScope, onClose, onDone }: { member: TeamMember; assignable: Role[]; entities: LegalEntity[]; canScope: boolean; onClose: () => void; onDone: () => void }) {
  const [primary, setPrimary] = useState<Role>(member.role)
  const [extra, setExtra] = useState<Role[]>((member.roles ?? []).filter((r) => r !== member.role))
  const [scope, setScope] = useState<string[]>(member.entity_scopes ?? [])
  const [err, setErr] = useState<string | null>(null)
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setErr(null)
    try {
      await admin.updateMember(member.id, { role: primary, roles: extra })
      if (canScope) await admin.setUserScopes(member.id, scope)
      onDone()
    } catch (e2) { setErr(e2 instanceof ApiError ? e2.message : 'Failed') }
  }
  return (
    <Modal open onClose={onClose} title={`Roles — ${member.name}`}>
      <form onSubmit={submit} className="grid gap-3">
        {err && <Alert>{err}</Alert>}
        <RolePicker primary={primary} extra={extra} assignable={assignable} onChange={(p, x) => { setPrimary(p); setExtra(x) }} />
        {canScope && (
          <F label="Legal entity scope" hint={entities.length ? 'Leave every box unticked for access to all entities.' : 'No legal entities defined yet (Organisation page).'}>
            <div className="grid gap-1 sm:grid-cols-2">
              {entities.map((en) => <label key={en.id} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={scope.includes(en.id)} onChange={(e) => setScope(e.target.checked ? [...scope, en.id] : scope.filter((x) => x !== en.id))} /> {en.code} — {en.name}</label>)}
            </div>
          </F>
        )}
        <div className="flex justify-end gap-2"><Btn variant="secondary" type="button" onClick={onClose}>Cancel</Btn><Btn type="submit">Save</Btn></div>
      </form>
    </Modal>
  )
}
