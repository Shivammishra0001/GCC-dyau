import { Activity, BarChart3, Bell, Briefcase, Building2, Landmark, CalendarDays, Copy, Database, FileText, FolderInput, Inbox, KanbanSquare, LayoutDashboard, LogOut, Mail, Menu, Plug, Radar, Search, Settings, Sparkles, Target, UserCog, Users, Workflow, X, Handshake, Link2, Building, FolderKanban } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router'
import { Logo } from '../components/brand/Logo'
import { cn } from '../lib/cn'
import { admin, type FeatureKey, type Role } from './api'
import { useAdminAuth } from './auth'
import { useFeatures } from './features'

type NavItem = { to: string; label: string; icon: typeof LayoutDashboard; roles?: Role[]; feature?: FeatureKey }
const ALL: Role[] = ['super_admin', 'admin', 'recruiter', 'interviewer', 'viewer', 'hr_manager', 'operations_manager', 'project_manager', 'finance_manager', 'finance_executive']
const STAFF: Role[] = ['super_admin', 'admin', 'hr_manager', 'recruiter']
const ADMINS: Role[] = ['super_admin', 'admin']
const HR_ADMINS: Role[] = ['super_admin', 'admin', 'hr_manager']
/**
 * Sidebar groups mirror the recruitment workflow. Visibility follows the server-side permission matrix (services/rbac.ts) —
 * an item shows when ANY held role is listed — and module switches (feature flags); the API enforces both regardless.
 */
export const navGroups: { title: string; items: NavItem[] }[] = [
  { title: 'HR Workspace', items: [
    { to: '/admin/hr', label: 'HR Overview', icon: Building2, roles: [...STAFF, 'operations_manager'], feature: 'hr_workspace' },
  ] },
  { title: 'Recruitment Operations', items: [
    { to: '/admin/dashboard', label: 'Overview', icon: LayoutDashboard, roles: ALL },
    { to: '/admin/pipeline', label: 'Candidate Pipeline', icon: KanbanSquare, roles: ALL },
    { to: '/admin/jobs', label: 'Job Management', icon: Briefcase, roles: [...STAFF, 'viewer', 'operations_manager'] },
    { to: '/admin/applications', label: 'Applications', icon: Inbox, roles: ALL },
    { to: '/admin/candidates', label: 'Candidates', icon: Users, roles: [...STAFF, 'viewer'] },
    { to: '/admin/interviews', label: 'Interview Scheduling', icon: CalendarDays, roles: ALL },
    { to: '/admin/communications', label: 'Communications', icon: Mail, roles: STAFF },
  ] },
  { title: 'Talent Data Bank', items: [
    { to: '/admin/talent', label: 'Talent Overview', icon: Database, roles: ALL },
    { to: '/admin/talent/candidates', label: 'Talent Search', icon: Search, roles: ALL },
    { to: '/admin/talent/match', label: 'Match to Job', icon: Target, roles: ALL },
    { to: '/admin/talent/duplicates', label: 'Duplicates', icon: Copy, roles: ALL },
    { to: '/admin/talent/imports', label: 'Bulk Import', icon: FolderInput, roles: STAFF },
    { to: '/admin/placements', label: 'Placements', icon: Handshake, roles: [...STAFF, 'viewer', 'operations_manager', 'finance_manager'], feature: 'attribution' },
    { to: '/admin/referrals', label: 'Referral Links', icon: Link2, roles: STAFF, feature: 'attribution' },
  ] },
  { title: 'Clients & Projects', items: [
    { to: '/admin/clients', label: 'Clients & Contracts', icon: Building, roles: [...STAFF, 'viewer', 'operations_manager', 'finance_manager', 'finance_executive', 'project_manager'], feature: 'clients' },
    { to: '/admin/projects', label: 'Projects', icon: FolderKanban, roles: [...STAFF, 'viewer', 'operations_manager', 'finance_manager', 'finance_executive', 'project_manager'], feature: 'projects' },
  ] },
  { title: 'AI & Automation', items: [
    { to: '/admin/screening', label: 'AI Resume Screening', icon: Sparkles, roles: [...STAFF, 'viewer'] },
    { to: '/admin/scraping', label: 'Scraping', icon: Radar, roles: ALL },
    { to: '/admin/automation', label: 'Automation Workflows', icon: Workflow, roles: ADMINS },
  ] },
  { title: 'Management', items: [
    { to: '/admin/team', label: 'Team Members', icon: UserCog, roles: HR_ADMINS },
    { to: '/admin/organisation', label: 'Organisation', icon: Landmark, roles: ALL, feature: 'hr_workspace' },
    { to: '/admin/reports', label: 'Reports & Analytics', icon: BarChart3, roles: [...STAFF, 'viewer', 'operations_manager', 'finance_manager'] },
    { to: '/admin/activities', label: 'Activity Log', icon: Activity, roles: HR_ADMINS },
    { to: '/admin/content', label: 'Website Content', icon: FileText, roles: ADMINS },
    { to: '/admin/integrations', label: 'Integrations', icon: Plug, roles: ALL },
    { to: '/admin/settings', label: 'Settings', icon: Settings, roles: ALL },
  ] },
]
const nav = navGroups.flatMap((g) => g.items)

/** Admin shell: fixed sidebar (collapsible on mobile), top bar with notifications and sign-out. */
export function AdminLayout() {
  const { user, logout } = useAdminAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const [openAt, setOpenAt] = useState<string | null>(null)
  // the drawer is open only for the location it was opened on, so navigation closes it without an effect
  const open = openAt === location.key
  const setOpen = (v: boolean) => setOpenAt(v ? location.key : null)
  const [notif, setNotif] = useState<{ unread: number; items: { id: string; title: string; body: string | null; link: string | null; created_at: string; read_at: string | null }[] }>({ unread: 0, items: [] })
  const [showNotif, setShowNotif] = useState(false)
  const features = useFeatures()

  useEffect(() => {
    const load = () => admin.notifications().then(setNotif).catch(() => {})
    load()
    const t = window.setInterval(load, 60_000)
    return () => window.clearInterval(t)
  }, [location.pathname])

  // longest matching prefix wins so /admin/talent/candidates shows “Talent Search”, not “Talent Overview”
  const title = [...nav].filter((n) => location.pathname.startsWith(n.to)).sort((a, b) => b.to.length - a.to.length)[0]?.label ?? 'Admin'

  return (
    <div className="min-h-screen bg-offwhite text-ink">
      <title>{`${title} · Dyau Admin`}</title>
      <meta name="robots" content="noindex, nofollow" />
      <aside className={cn('fixed inset-y-0 left-0 z-40 w-60 border-r border-line bg-white transition-transform lg:translate-x-0', open ? 'translate-x-0' : '-translate-x-full')}>
        <div className="flex h-14 items-center justify-between border-b border-line px-4">
          <Link to="/admin/dashboard" className="flex items-center gap-2"><Logo linkTo={null} height={28} /><span className="text-sm font-semibold tracking-wide">Admin</span></Link>
          <button type="button" className="rounded p-1 lg:hidden" onClick={() => setOpen(false)} aria-label="Close menu"><X className="size-5" /></button>
        </div>
        <nav className="h-[calc(100vh-3.5rem-5.5rem)] overflow-y-auto p-2">
          {navGroups.map((g) => {
            const held = user ? (user.roles ?? [user.role]) : []
            const items = g.items.filter((n) => (!n.roles || n.roles.some((r) => held.includes(r))) && (!n.feature || features[n.feature]))
            if (!items.length) return null
            return (
              <div key={g.title} className="mb-3">
                <p className="px-3 pt-2 pb-1 text-[10px] font-bold tracking-[0.14em] text-mist uppercase">{g.title}</p>
                {items.map((n) => (
                  <NavLink key={n.to} to={n.to} className={({ isActive }) => cn('mb-0.5 flex items-center gap-3 rounded-lg px-3 py-1.5 text-[13px] font-medium', isActive ? 'bg-ink text-white' : 'text-stone hover:bg-sand hover:text-ink')}>
                    <n.icon className="size-4" aria-hidden="true" /> {n.label}
                  </NavLink>
                ))}
              </div>
            )
          })}
        </nav>
        <div className="absolute inset-x-0 bottom-0 border-t border-line p-3 text-xs text-stone">
          <p className="truncate font-semibold text-ink">{user?.name}</p>
          <p className="truncate">{user?.email}</p>
          <p className="mt-0.5 capitalize">{(user?.roles ?? (user ? [user.role] : [])).map((r) => r.replace(/_/g, ' ')).join(' · ')}</p>
          <Link to="/" className="mt-2 inline-block text-xs underline">View website</Link>
        </div>
      </aside>
      {open && <div className="fixed inset-0 z-30 bg-black/30 lg:hidden" onClick={() => setOpen(false)} />}

      <div className="lg:pl-60">
        <header className="sticky top-0 z-20 flex h-14 items-center justify-between border-b border-line bg-white/90 px-4 backdrop-blur">
          <div className="flex items-center gap-3">
            <button type="button" className="rounded p-1 lg:hidden" onClick={() => setOpen(true)} aria-label="Open menu"><Menu className="size-5" /></button>
            <h1 className="text-sm font-semibold">{title}</h1>
          </div>
          <div className="relative flex items-center gap-2">
            <button type="button" onClick={() => setShowNotif((s) => !s)} aria-label={`Notifications (${notif.unread} unread)`} className="relative rounded-full p-2 hover:bg-sand">
              <Bell className="size-4" />
              {notif.unread > 0 && <span className="absolute -top-0.5 -right-0.5 min-w-4 rounded-full bg-orange px-1 text-center text-[10px] font-bold text-white">{notif.unread}</span>}
            </button>
            {showNotif && (
              <div className="absolute top-10 right-0 w-80 rounded-xl border border-line bg-white shadow-xl">
                <div className="flex items-center justify-between border-b border-line px-3 py-2 text-xs"><span className="font-semibold">Notifications</span><button type="button" className="underline" onClick={() => admin.readNotifications().then(() => admin.notifications().then(setNotif))}>Mark all read</button></div>
                <ul className="max-h-80 divide-y divide-line overflow-y-auto">
                  {notif.items.length === 0 && <li className="px-3 py-4 text-xs text-stone">No notifications.</li>}
                  {notif.items.map((n) => (
                    <li key={n.id} className={cn('px-3 py-2 text-xs', !n.read_at && 'bg-orange/5')}>
                      {n.link ? <Link to={n.link} onClick={() => setShowNotif(false)} className="font-semibold text-ink hover:underline">{n.title}</Link> : <span className="font-semibold">{n.title}</span>}
                      {n.body && <p className="text-stone">{n.body}</p>}
                      <p className="text-[10px] text-mist">{new Date(n.created_at).toLocaleString('en-GB')}</p>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <button type="button" onClick={() => logout().then(() => navigate('/admin/login'))} className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium hover:bg-sand">
              <LogOut className="size-4" aria-hidden="true" /> Sign out
            </button>
          </div>
        </header>
        <main className="p-4 md:p-6">
          <Outlet context={{ role: user?.role }} />
        </main>
      </div>
    </div>
  )
}
