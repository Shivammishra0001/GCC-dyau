import { useState, type FormEvent } from 'react'
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router'
import { Logo } from '../../components/brand/Logo'
import { ApiError } from '../../lib/api'
import { admin } from '../api'
import { useAdminAuth } from '../auth'
import { Alert, Btn, F, In } from '../components/ui'

function Shell({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-charcoal p-4">
      <title>{`${title} · Dyau Admin`}</title>
      <meta name="robots" content="noindex, nofollow" />
      <div className="w-full max-w-sm rounded-2xl bg-white p-7 shadow-2xl">
        <div className="flex items-center gap-3"><Logo linkTo="/" height={36} /><div><p className="text-sm font-semibold text-ink">Dyau Admin</p><p className="text-xs text-stone">{title}</p></div></div>
        <div className="mt-6">{children}</div>
      </div>
    </div>
  )
}

export function LoginPage() {
  const { user, setUser, loading } = useAdminAuth()
  const navigate = useNavigate()
  const location = useLocation() as { state?: { from?: string } }
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  if (!loading && user) return <Navigate to="/admin/dashboard" replace />

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const r = await admin.login(email.trim(), password)
      setUser(r.user)
      // the server names the workspace for the user's roles (HR → /admin/hr, admins → /admin/dashboard); a deep link wins
      navigate(location.state?.from && location.state.from.startsWith('/admin') ? location.state.from : (r.workspace?.startsWith('/admin') ? r.workspace : '/admin/dashboard'), { replace: true })
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Sign-in failed')
    } finally {
      setBusy(false)
    }
  }
  return (
    <Shell title="Sign in">
      <form onSubmit={onSubmit} className="grid gap-4">
        {error && <Alert>{error}</Alert>}
        <F label="Email"><In type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} /></F>
        <F label="Password"><In type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></F>
        <Btn type="submit" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</Btn>
        <Link to="/admin/forgot-password" className="text-center text-xs text-stone underline">Forgot your password?</Link>
      </form>
    </Shell>
  )
}

export function ForgotPasswordPage() {
  const [email, setEmail] = useState('')
  const [done, setDone] = useState(false)
  const onSubmit = async (e: FormEvent) => {
    e.preventDefault()
    await admin.forgotPassword(email.trim()).catch(() => {})
    setDone(true)
  }
  return (
    <Shell title="Reset password">
      {done ? (
        <Alert kind="success">If that address belongs to an administrator, a reset link has been sent. It expires in 30 minutes.</Alert>
      ) : (
        <form onSubmit={onSubmit} className="grid gap-4">
          <F label="Email"><In type="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></F>
          <Btn type="submit">Send reset link</Btn>
        </form>
      )}
      <Link to="/admin/login" className="mt-4 block text-center text-xs text-stone underline">Back to sign in</Link>
    </Shell>
  )
}

export function ResetPasswordPage() {
  const [params] = useSearchParams()
  const token = params.get('token') ?? ''
  const [pw, setPw] = useState('')
  const [pw2, setPw2] = useState('')
  const [msg, setMsg] = useState<{ kind: 'error' | 'success'; text: string } | null>(null)
  const onSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (pw !== pw2) return setMsg({ kind: 'error', text: 'Passwords do not match.' })
    try {
      await admin.resetPassword(token, pw)
      setMsg({ kind: 'success', text: 'Password updated. You can sign in now.' })
    } catch (err) {
      setMsg({ kind: 'error', text: err instanceof ApiError ? err.message : 'Reset failed' })
    }
  }
  return (
    <Shell title="Choose a new password">
      <form onSubmit={onSubmit} className="grid gap-4">
        {msg && <Alert kind={msg.kind}>{msg.text}</Alert>}
        <F label="New password" hint="At least 8 characters; 12+ recommended."><In type="password" autoComplete="new-password" minLength={8} required value={pw} onChange={(e) => setPw(e.target.value)} /></F>
        <F label="Confirm password"><In type="password" autoComplete="new-password" required value={pw2} onChange={(e) => setPw2(e.target.value)} /></F>
        <Btn type="submit" disabled={!token}>Set password</Btn>
        <Link to="/admin/login" className="text-center text-xs text-stone underline">Back to sign in</Link>
      </form>
    </Shell>
  )
}
