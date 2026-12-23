import { X } from 'lucide-react'
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { cn } from '../../lib/cn'

export function Card({ title, action, children, className }: { title?: ReactNode; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cn('min-w-0 rounded-xl border border-line bg-white', className)}>
      {(title || action) && (
        <header className="flex items-center justify-between gap-3 border-b border-line px-4 py-3">
          <h2 className="text-sm font-semibold text-ink">{title}</h2>
          {action}
        </header>
      )}
      <div className="p-4">{children}</div>
    </section>
  )
}

export function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: string }) {
  return (
    <div className="rounded-xl border border-line bg-white p-4">
      <p className="text-xs font-semibold tracking-wide text-stone uppercase">{label}</p>
      <p className="mt-1 font-display text-3xl text-ink">{value}</p>
      {hint && <p className="mt-1 text-xs text-stone">{hint}</p>}
    </div>
  )
}

const tones: Record<string, string> = {
  new: 'bg-orange/10 text-orange-deep', screening: 'bg-indigo-100 text-indigo-800', reviewing: 'bg-amber-100 text-amber-800', shortlisted: 'bg-sky-100 text-sky-800', interviewing: 'bg-violet-100 text-violet-800', interviewed: 'bg-violet-200 text-violet-900', offered: 'bg-emerald-100 text-emerald-800', hired: 'bg-emerald-600 text-white', rejected: 'bg-stone-200 text-stone-700', withdrawn: 'bg-stone-100 text-stone-500', on_hold: 'bg-yellow-100 text-yellow-800',
  searching: 'bg-indigo-100 text-indigo-800', normalizing: 'bg-indigo-100 text-indigo-800', matching: 'bg-indigo-100 text-indigo-800', ready_for_review: 'bg-amber-100 text-amber-800', partially_completed: 'bg-amber-100 text-amber-800', discovered: 'bg-orange/10 text-orange-deep', contact_approved: 'bg-sky-100 text-sky-800', contacted: 'bg-violet-100 text-violet-800', interested: 'bg-emerald-100 text-emerald-800', applied: 'bg-emerald-600 text-white', not_interested: 'bg-stone-200 text-stone-700', authorization_required: 'bg-amber-100 text-amber-800', not_supported: 'bg-stone-200 text-stone-700', unavailable: 'bg-red-100 text-red-800', not_connected: 'bg-stone-100 text-stone-600',
  queued: 'bg-sky-100 text-sky-800', extracting_text: 'bg-indigo-100 text-indigo-800', analyzing: 'bg-indigo-100 text-indigo-800', structuring: 'bg-indigo-100 text-indigo-800', processing: 'bg-indigo-100 text-indigo-800', running: 'bg-indigo-100 text-indigo-800', succeeded: 'bg-emerald-100 text-emerald-800', failed: 'bg-red-100 text-red-800', dead: 'bg-red-600 text-white', skipped: 'bg-stone-100 text-stone-600', pending: 'bg-stone-100 text-stone-600', sent: 'bg-emerald-100 text-emerald-800', delivered: 'bg-emerald-600 text-white', synced: 'bg-emerald-100 text-emerald-800', none: 'bg-stone-100 text-stone-500', connected: 'bg-emerald-100 text-emerald-800', not_configured: 'bg-stone-100 text-stone-600', error: 'bg-red-100 text-red-800',
  approved: 'bg-emerald-100 text-emerald-800', hold: 'bg-yellow-100 text-yellow-800', high: 'bg-red-100 text-red-800', normal: 'bg-stone-100 text-stone-600', low: 'bg-stone-100 text-stone-500', matched: 'bg-emerald-100 text-emerald-800', partial: 'bg-amber-100 text-amber-800', missing: 'bg-red-100 text-red-800', unverified: 'bg-stone-100 text-stone-600',
  super_admin: 'bg-ink text-white', admin: 'bg-charcoal-2 text-white', recruiter: 'bg-sky-100 text-sky-800', interviewer: 'bg-violet-100 text-violet-800', viewer: 'bg-stone-100 text-stone-600',
  draft: 'bg-stone-100 text-stone-700', published: 'bg-emerald-100 text-emerald-800', paused: 'bg-amber-100 text-amber-800', closed: 'bg-stone-200 text-stone-700', archived: 'bg-stone-100 text-stone-500',
  under_review: 'bg-amber-100 text-amber-800', submitted_to_client: 'bg-sky-200 text-sky-900', interview_scheduled: 'bg-violet-100 text-violet-800', interview_completed: 'bg-violet-200 text-violet-900', offer: 'bg-emerald-100 text-emerald-800', accepted: 'bg-sky-100 text-sky-800', processed: 'bg-emerald-100 text-emerald-800', needs_review: 'bg-amber-100 text-amber-800', stored: 'bg-emerald-100 text-emerald-800', staged: 'bg-sky-100 text-sky-800', upload_failed: 'bg-red-100 text-red-800', revoked: 'bg-red-100 text-red-800', heuristic: 'bg-amber-100 text-amber-800', verified: 'bg-emerald-100 text-emerald-800', manual: 'bg-ink text-white', form: 'bg-sky-100 text-sky-800', ai: 'bg-indigo-100 text-indigo-800', extracted: 'bg-indigo-100 text-indigo-800', medium: 'bg-amber-100 text-amber-800',
  scheduled: 'bg-sky-100 text-sky-800', completed: 'bg-emerald-100 text-emerald-800', cancelled: 'bg-stone-200 text-stone-700', no_show: 'bg-red-100 text-red-800', in_progress: 'bg-amber-100 text-amber-800',
}
export function Badge({ value, label }: { value: string; label?: string }) {
  return <span className={cn('inline-flex rounded-full px-2 py-0.5 text-xs font-semibold capitalize', tones[value] ?? 'bg-stone-100 text-stone-700')}>{label ?? value.replace(/_/g, ' ')}</span>
}

/** Screening states that still produce a score later; the UI keeps refreshing while any row is in one of these. */
export const SCREENING_IN_PROGRESS = ['pending', 'queued', 'processing'] as const
export const screeningInProgress = (status?: string | null) => (SCREENING_IN_PROGRESS as readonly string[]).includes(status ?? '')

/**
 * Score pill: 0–100 match score with a colour band. Advisory only — the label says so on hover.
 * Without a score it explains why: still screening (local models can take minutes), failed, or AI switched off.
 */
export function Score({ value, status, size = 'md' }: { value?: string | number | null; status?: string | null; size?: 'sm' | 'md' }) {
  if (value == null) {
    if (screeningInProgress(status)) return <span className="inline-flex items-center gap-1 text-xs text-stone" title="Resume parsing and matching are running in the background. This view refreshes automatically."><span aria-hidden="true" className="size-1.5 animate-pulse rounded-full bg-indigo-500" />screening…</span>
    if (status === 'failed') return <span className="text-xs font-semibold text-red-700" title="Screening failed. Open the application and re-screen, or check Automation Workflows for the error.">failed</span>
    if (status === 'skipped') return <span className="text-xs text-mist" title="Automatic screening is switched off for this job or globally.">AI off</span>
    return <span className="text-xs text-mist">no score</span>
  }
  const n = Math.round(Number(value))
  const tone = n >= 75 ? 'bg-emerald-600 text-white' : n >= 50 ? 'bg-amber-400 text-ink' : 'bg-stone-300 text-ink'
  return <span title="Advisory match score. A person makes every decision." className={cn('inline-flex items-center justify-center rounded-full font-bold tabular-nums', tone, size === 'sm' ? 'min-w-8 px-1.5 py-0.5 text-[11px]' : 'min-w-10 px-2 py-1 text-xs')}>{n}</span>
}

export function Toggle({ checked, onChange, label, hint }: { checked: boolean; onChange: (v: boolean) => void; label: string; hint?: string }) {
  return (
    <label className="flex cursor-pointer items-start gap-3">
      <button type="button" role="switch" aria-checked={checked} onClick={() => onChange(!checked)} className={cn('relative mt-0.5 h-6 w-11 shrink-0 rounded-full transition-colors', checked ? 'bg-ink' : 'bg-stone-300')}>
        <span className={cn('absolute top-0.5 left-0.5 size-5 rounded-full bg-white shadow transition-transform', checked && 'translate-x-5')} />
      </button>
      <span><span className="block text-sm font-semibold text-ink">{label}</span>{hint && <span className="block text-xs text-stone">{hint}</span>}</span>
    </label>
  )
}

export const Initials = ({ name, className }: { name: string; className?: string }) => {
  const parts = name.trim().split(/\s+/)
  const txt = ((parts[0]?.[0] ?? '') + (parts[parts.length - 1]?.[0] ?? '')).toUpperCase()
  return <span aria-hidden="true" className={cn('inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-sand text-xs font-bold text-ink', className)}>{txt}</span>
}

export function Table({ head, children, empty }: { head: ReactNode[]; children: ReactNode; empty?: string }) {
  const rows = Array.isArray(children) ? children.filter(Boolean) : children ? [children] : []
  return (
    <div className="min-w-0 max-w-full overflow-x-auto">
      <table className="w-full min-w-[40rem] text-sm">
        <thead>
          <tr className="border-b border-line text-left text-xs font-semibold tracking-wide text-stone uppercase">
            {head.map((h, i) => (
              <th key={i} className="px-3 py-2 font-semibold">{h}</th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {rows.length ? rows : (
            <tr>
              <td colSpan={head.length} className="px-3 py-8 text-center text-stone">{empty ?? 'Nothing here yet.'}</td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  )
}
export const Td = ({ children, className, title }: { children?: ReactNode; className?: string; title?: string }) => <td title={title} className={cn('px-3 py-2.5 align-top', className)}>{children}</td>

export function Btn({ children, variant = 'primary', size = 'md', className, ...rest }: { children: ReactNode; variant?: 'primary' | 'secondary' | 'danger' | 'ghost'; size?: 'sm' | 'md' } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  const v = { primary: 'bg-ink text-white hover:bg-charcoal-2', secondary: 'border border-line bg-white text-ink hover:border-ink', danger: 'bg-red-600 text-white hover:bg-red-700', ghost: 'text-ink hover:bg-sand' }[variant]
  return (
    <button type="button" {...rest} className={cn('inline-flex items-center justify-center gap-1.5 rounded-lg font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50', size === 'sm' ? 'min-h-8 px-2.5 text-xs' : 'min-h-10 px-4 text-sm', v, className)}>
      {children}
    </button>
  )
}

const field = 'w-full rounded-lg border border-line bg-white px-3 py-2 text-sm text-ink placeholder:text-mist focus:border-ink focus:outline-none focus:ring-2 focus:ring-orange/40 min-h-10'
export function F({ label, children, hint, className, tag }: { label: string; children: ReactNode; hint?: string; className?: string; tag?: ReactNode }) {
  return (
    <label className={cn('block', className)}>
      <span className="mb-1 flex items-center gap-2 text-xs font-semibold text-ink">{label}{tag}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-stone">{hint}</span>}
    </label>
  )
}
export const In = (p: React.InputHTMLAttributes<HTMLInputElement>) => <input {...p} className={cn(field, p.className)} />
export const Ta = (p: React.TextareaHTMLAttributes<HTMLTextAreaElement>) => <textarea {...p} className={cn(field, 'min-h-24', p.className)} />
export const Sel = (p: React.SelectHTMLAttributes<HTMLSelectElement>) => <select {...p} className={cn(field, p.className)} />

export function Modal({ open, onClose, title, children, wide }: { open: boolean; onClose: () => void; title: string; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open, onClose])
  if (!open) return null
  return (
    <div className="fixed inset-0 z-[80] flex items-start justify-center overflow-y-auto bg-black/50 p-4 md:items-center" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={title} className={cn('w-full rounded-2xl bg-white shadow-2xl', wide ? 'max-w-5xl' : 'max-w-xl')} onClick={(e) => e.stopPropagation()}>
        <header className="flex items-center justify-between border-b border-line px-5 py-3">
          <h2 className="font-semibold text-ink">{title}</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-full p-1.5 hover:bg-sand"><X className="size-4" /></button>
        </header>
        <div className="p-5">{children}</div>
      </div>
    </div>
  )
}

export function Alert({ kind = 'error', children }: { kind?: 'error' | 'success' | 'info'; children: ReactNode }) {
  const c = { error: 'border-red-200 bg-red-50 text-red-800', success: 'border-emerald-200 bg-emerald-50 text-emerald-800', info: 'border-line bg-offwhite text-ink' }[kind]
  return <div role={kind === 'error' ? 'alert' : 'status'} className={cn('rounded-lg border px-3 py-2 text-sm', c)}>{children}</div>
}

export function Pager({ page, total, limit, onPage }: { page: number; total: number; limit: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / limit))
  if (pages <= 1) return null
  return (
    <div className="mt-3 flex items-center justify-between text-xs text-stone">
      <span>Page {page} of {pages} · {total} total</span>
      <div className="flex gap-1">
        <Btn size="sm" variant="secondary" disabled={page <= 1} onClick={() => onPage(page - 1)}>Previous</Btn>
        <Btn size="sm" variant="secondary" disabled={page >= pages} onClick={() => onPage(page + 1)}>Next</Btn>
      </div>
    </div>
  )
}

/** Calls `reload` every `ms` while `active` is true — used to pick up background screening results without a manual refresh. */
export function useAutoReload(reload: () => void, active: boolean, ms = 10_000) {
  useEffect(() => {
    if (!active) return
    const t = window.setInterval(reload, ms)
    return () => window.clearInterval(t)
  }, [reload, active, ms])
}

export function useAsync<T>(fn: () => Promise<T>, deps: unknown[]) {
  const [state, setState] = useState<{ data: T | null; error: string | null; loading: boolean }>({ data: null, error: null, loading: true })
  const reload = useCallback(() => {
    setState((s) => ({ ...s, loading: s.data == null }))
    fn().then((data) => setState({ data, error: null, loading: false })).catch((e: Error) => setState((s) => ({ data: s.data, error: e.message, loading: false })))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)
  useEffect(() => {
    reload()
  }, [reload])
  return { ...state, reload }
}
