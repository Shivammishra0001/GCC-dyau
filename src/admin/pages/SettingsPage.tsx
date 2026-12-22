import { useState, type FormEvent } from 'react'
import { ApiError } from '../../lib/api'
import { admin, fmtDate, roleLabels } from '../api'
import { useAdminAuth } from '../auth'
import { Alert, Btn, Card, F, In } from '../components/ui'

export function SettingsPage() {
  const { user } = useAdminAuth()
  const [f, setF] = useState({ current: '', next: '', confirm: '' })
  const [msg, setMsg] = useState<{ kind: 'error' | 'success'; text: string } | null>(null)
  const change = async (e: FormEvent) => {
    e.preventDefault()
    if (f.next !== f.confirm) return setMsg({ kind: 'error', text: 'New passwords do not match.' })
    try {
      await admin.changePassword(f.current, f.next)
      setMsg({ kind: 'success', text: 'Password changed.' })
      setF({ current: '', next: '', confirm: '' })
    } catch (err) {
      setMsg({ kind: 'error', text: err instanceof ApiError ? err.message : 'Failed' })
    }
  }
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card title="Account">
        <dl className="grid gap-2 text-sm">
          <div><dt className="text-xs text-stone">Name</dt><dd>{user?.name}</dd></div>
          <div><dt className="text-xs text-stone">Email</dt><dd>{user?.email}</dd></div>
          <div><dt className="text-xs text-stone">Role</dt><dd>{user ? roleLabels[user.role] : '—'}</dd></div>
          <div><dt className="text-xs text-stone">Last sign-in</dt><dd>{fmtDate(user?.last_login_at, true)}</dd></div>
        </dl>
        <p className="mt-4 text-xs text-stone">To change the administrator email, run <code>pnpm admin:setup --email new@address --password …</code> on the server; there is no public registration.</p>
      </Card>
      <Card title="Change password">
        <form onSubmit={change} className="grid gap-3">
          {msg && <Alert kind={msg.kind}>{msg.text}</Alert>}
          <F label="Current password"><In type="password" autoComplete="current-password" required value={f.current} onChange={(e) => setF({ ...f, current: e.target.value })} /></F>
          <F label="New password" hint="At least 8 characters; 12+ recommended"><In type="password" autoComplete="new-password" minLength={8} required value={f.next} onChange={(e) => setF({ ...f, next: e.target.value })} /></F>
          <F label="Confirm new password"><In type="password" autoComplete="new-password" required value={f.confirm} onChange={(e) => setF({ ...f, confirm: e.target.value })} /></F>
          <Btn type="submit" className="justify-self-start">Update password</Btn>
        </form>
      </Card>
      <Card title="Security" className="lg:col-span-2">
        <ul className="grid gap-1 text-sm text-stone">
          <li>Sessions are server-side (PostgreSQL) with an HTTP-only, SameSite cookie and a {`12`}-hour rolling expiry.</li>
          <li>Passwords are hashed with bcrypt (cost 12). Login is rate-limited and locks after 5 failures in 15 minutes.</li>
          <li>Resumes are stored privately and streamed only to authenticated administrators; every preview and download is logged.</li>
          <li>Website content, enquiries and settings are edited under <strong>Content</strong>; analytics and the activity log are read-only.</li>
        </ul>
      </Card>
    </div>
  )
}
