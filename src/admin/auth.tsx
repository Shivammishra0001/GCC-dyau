import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Navigate, useLocation } from 'react-router'
import { ApiError } from '../lib/api'
import { admin, type AdminUser } from './api'

type AuthState = { user: AdminUser | null; loading: boolean; refresh: () => Promise<void>; logout: () => Promise<void>; setUser: (u: AdminUser | null) => void }
const AuthContext = createContext<AuthState>({ user: null, loading: true, refresh: async () => {}, logout: async () => {}, setUser: () => {} })
export const useAdminAuth = () => useContext(AuthContext)

/** Session state comes from the server (/api/admin/auth/me) — never from localStorage. */
export function AdminAuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AdminUser | null>(null)
  const [loading, setLoading] = useState(true)
  const refresh = useCallback(async () => {
    try {
      setUser((await admin.me()).user)
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) setUser(null)
    } finally {
      setLoading(false)
    }
  }, [])
  const logout = useCallback(async () => {
    try {
      await admin.logout()
    } finally {
      setUser(null)
    }
  }, [])
  useEffect(() => {
    refresh()
  }, [refresh])
  const value = useMemo(() => ({ user, loading, refresh, logout, setUser }), [user, loading, refresh, logout])
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function RequireAdmin({ children }: { children: ReactNode }) {
  const { user, loading } = useAdminAuth()
  const location = useLocation()
  if (loading) return <div className="flex min-h-screen items-center justify-center text-sm text-stone">Checking session…</div>
  if (!user) return <Navigate to="/admin/login" replace state={{ from: location.pathname }} />
  return <>{children}</>
}
