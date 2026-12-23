import { Search } from 'lucide-react'
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router'
import { Input, Select } from '../../components/forms/Field'
import { Button } from '../../components/ui/Button'
import { Stagger, StaggerItem } from '../../components/motion/Reveal'
import { jobsPage } from '../../content/pages'
import { ApiError } from '../../lib/api'
import { loadJobs, type JobListPage } from '../../services/jobs'
import { cn } from '../../lib/cn'
import { formatSalary } from './format'

const PAGE_SIZE = 12
/** How often an open listing re-checks for newly published roles (also refetches whenever the tab regains focus). */
const REFRESH_MS = 60_000

/**
 * Job board with URL-synced filters and pagination. Every listing — default, searched or filtered — is fetched from the
 * API, which applies the one visibility rule and newest-first order; nothing is filtered or paged in the browser.
 * The list refreshes on focus and on a slow timer, so a tab left open picks up a job published from the admin.
 */
export function JobSearch() {
  const id = useId()
  const [params, setParams] = useSearchParams()
  const location = params.get('location') ?? ''
  const category = params.get('category') ?? ''
  const q = (params.get('q') ?? '').trim()
  const page = Math.max(1, Number(params.get('page') ?? 1) || 1)
  const [draft, setDraft] = useState({ location, category, q })
  const [data, setData] = useState<JobListPage | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const inflight = useRef<AbortController | null>(null)

  const fetchPage = useCallback(async (quiet = false) => {
    inflight.current?.abort()
    const ctrl = new AbortController()
    inflight.current = ctrl
    if (!quiet) setLoading(true)
    try {
      const r = await loadJobs({ q, country: location, category, page, limit: PAGE_SIZE }, ctrl.signal)
      if (ctrl.signal.aborted) return
      setData(r)
      setError(null)
    } catch (e) {
      if (ctrl.signal.aborted) return
      if (!quiet || !data) setError(e instanceof ApiError ? e.message : 'We could not load roles right now.')
    } finally {
      if (!ctrl.signal.aborted) setLoading(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, location, category, page])

  useEffect(() => {
    fetchPage()
    return () => inflight.current?.abort()
  }, [fetchPage])

  // keep an open listing current: refetch when the tab regains focus and on a slow timer while visible
  useEffect(() => {
    const onVisible = () => { if (document.visibilityState === 'visible') fetchPage(true) }
    const t = setInterval(() => { if (document.visibilityState === 'visible') fetchPage(true) }, REFRESH_MS)
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', onVisible)
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', onVisible); window.removeEventListener('focus', onVisible) }
  }, [fetchPage])

  const onSubmit = (e: FormEvent) => {
    e.preventDefault()
    const next = new URLSearchParams()
    if (draft.location) next.set('location', draft.location)
    if (draft.category) next.set('category', draft.category)
    if (draft.q.trim()) next.set('q', draft.q.trim())
    setParams(next)
  }
  const setPage = (p: number) => {
    const next = new URLSearchParams(params)
    if (p <= 1) next.delete('page')
    else next.set('page', String(p))
    setParams(next)
    document.getElementById('job-results')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }
  const clear = () => { setDraft({ location: '', category: '', q: '' }); setParams(new URLSearchParams()) }
  /** Category strip: applies immediately (no Search click), keeps keyword/location, resets to page 1 and syncs the dropdown. */
  const pickCategory = (c: string) => {
    const next = new URLSearchParams(params)
    if (c) next.set('category', c); else next.delete('category')
    next.delete('page')
    setDraft((d) => ({ ...d, category: c }))
    setParams(next)
  }

  const filtered = Boolean(q || location || category)
  const total = data?.total ?? 0
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE))
  const items = data?.items ?? []
  const countries = data?.facets.countries ?? []
  const categoryCounts = data?.facets.categoryCounts ?? []
  // the full category list (every sector, zero counts included) drives both the dropdown and the chip strip
  const categories = categoryCounts.map((c) => c.category)
  const liveTotal = categoryCounts.reduce((n, c) => n + c.count, 0) + (data && !filtered ? Math.max(0, total - categoryCounts.reduce((n, c) => n + c.count, 0)) : 0)

  // no live roles at all (not just no matches): the registration call to action
  if (data && !filtered && total === 0) {
    return (
      <div className="rounded-2xl border border-line bg-white p-8 md:p-10">
        <p className="eyebrow text-orange">Live roles</p>
        <h2 className="mt-3 font-display text-2xl text-ink md:text-3xl">{jobsPage.empty.heading}</h2>
        <p className="lede mt-3 max-w-2xl text-stone">{jobsPage.empty.body}</p>
        <Button to="#register" className="mt-6" arrow>
          {jobsPage.empty.cta}
        </Button>
      </div>
    )
  }

  return (
    <div>
      <form onSubmit={onSubmit} role="search" aria-label="Search jobs" className="grid gap-3 rounded-2xl border border-line bg-white p-4 md:grid-cols-[1fr_1fr_1.4fr_auto] md:items-end">
        <Select id={`${id}-location`} label={jobsPage.filters.location} value={draft.location} onChange={(e) => setDraft((d) => ({ ...d, location: e.target.value }))}>
          <option value="">All locations</option>
          {(countries.includes(draft.location) || !draft.location ? countries : [draft.location, ...countries]).map((l) => (
            <option key={l} value={l}>
              {l}
            </option>
          ))}
        </Select>
        <Select id={`${id}-category`} label={jobsPage.filters.category} value={draft.category} onChange={(e) => setDraft((d) => ({ ...d, category: e.target.value }))}>
          <option value="">All categories</option>
          {(categories.includes(draft.category) || !draft.category ? categories : [draft.category, ...categories]).map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </Select>
        <Input id={`${id}-q`} label={jobsPage.filters.keyword} placeholder={jobsPage.filters.keyword} type="search" value={draft.q} onChange={(e) => setDraft((d) => ({ ...d, q: e.target.value }))} />
        <Button type="submit" size="lg" className="md:min-w-32">
          <Search className="size-4" aria-hidden="true" />
          {jobsPage.filters.search}
        </Button>
      </form>

      {categoryCounts.length > 0 && (
        <nav aria-label="Job categories" className="mt-4 flex flex-wrap gap-2">
          <button type="button" onClick={() => pickCategory('')} aria-pressed={!category} className={cn('inline-flex min-h-10 items-center gap-1.5 rounded-full border px-4 text-sm font-semibold transition-colors', !category ? 'border-ink bg-ink text-white' : 'border-line bg-white text-ink hover:border-ink')}>
            All categories{liveTotal > 0 && <span className={cn('text-xs', !category ? 'text-white/70' : 'text-stone')}>{liveTotal}</span>}
          </button>
          {categoryCounts.map((c) => (
            <button key={c.category} type="button" onClick={() => pickCategory(c.category)} aria-pressed={category === c.category} className={cn('inline-flex min-h-10 items-center gap-1.5 rounded-full border px-4 text-sm font-semibold transition-colors', category === c.category ? 'border-ink bg-ink text-white' : 'border-line bg-white text-ink hover:border-ink')}>
              {c.category}<span className={cn('text-xs', category === c.category ? 'text-white/70' : 'text-stone')} aria-label={`${c.count} ${c.count === 1 ? 'role' : 'roles'}`}>{c.count}</span>
            </button>
          ))}
        </nav>
      )}

      <div id="job-results" className="scroll-mt-28" aria-busy={loading}>
        <p className="mt-6 text-sm text-stone" aria-live="polite">
          {loading && !data ? 'Loading roles…' : error && !data ? '' : total === 0 ? 'No roles match your search.' : `${total} ${total === 1 ? 'role' : 'roles'}${pages > 1 ? ` · page ${Math.min(page, pages)} of ${pages}` : ''}`}
        </p>
        {error && !data ? (
          <div role="alert" className="mt-5 rounded-2xl border border-dashed border-line p-8 text-center">
            <p className="font-display text-2xl text-ink">Roles could not be loaded</p>
            <p className="body-sm mt-2 text-stone">{error}</p>
            <Button type="button" variant="outline" className="mt-5" onClick={() => fetchPage()}>
              Try again
            </Button>
          </div>
        ) : data && items.length === 0 ? (
          <div className="mt-5 rounded-2xl border border-dashed border-line p-8 text-center">
            <p className="font-display text-2xl text-ink">{page > 1 ? 'Nothing on this page' : 'Try a broader search'}</p>
            <div className="mt-5 flex flex-wrap justify-center gap-3">
              <Button type="button" variant="outline" onClick={clear}>
                Clear filters
              </Button>
              <Button to="#register" arrow>
                {jobsPage.empty.cta}
              </Button>
            </div>
          </div>
        ) : (
          <Stagger as="ul" key={`${location}-${category}-${q}-${page}`} className={cn('mt-5 grid gap-4 sm:grid-cols-2 xl:grid-cols-4 transition-opacity', loading && 'opacity-60')} stagger={0.05}>
            {items.map((j) => (
              <StaggerItem as="li" key={j.id}>
                <Link to={`/find-a-job/${j.slug}`} className="group relative flex h-full min-h-52 flex-col justify-between overflow-hidden rounded-2xl border border-line bg-white p-6 transition-[border-color,transform,box-shadow] duration-300 hover:-translate-y-0.5 hover:border-ink hover:shadow-[0_24px_50px_-30px_rgba(0,0,0,0.35)]">
                  <div>
                    <h3 className="font-display text-[1.35rem] leading-snug text-ink transition-colors group-hover:text-orange">{j.title}</h3>
                    {j.company_name && <p className="mt-1.5 text-sm font-semibold text-ink/80">{j.company_name}</p>}
                    <p className="mt-1.5 text-sm text-stone">{j.location}</p>
                  </div>
                  <div className="mt-5 flex flex-wrap items-center justify-between gap-2 text-sm text-stone">
                    <span>{j.posted}</span>
                    {formatSalary(j) && <span className="font-semibold text-ink">{formatSalary(j)}</span>}
                  </div>
                  <span aria-hidden="true" className="absolute right-0 bottom-0 size-8 rounded-tl-2xl bg-orange transition-transform duration-300 group-hover:scale-125" />
                </Link>
              </StaggerItem>
            ))}
          </Stagger>
        )}
        {pages > 1 && (
          <nav aria-label="Pagination" className="mt-8 flex flex-wrap items-center justify-center gap-2">
            {Array.from({ length: pages }, (_, i) => i + 1).map((p) => (
              <button key={p} type="button" onClick={() => setPage(p)} aria-current={p === page ? 'page' : undefined} className={cn('inline-flex size-11 items-center justify-center rounded-full text-sm font-semibold transition-colors', p === page ? 'bg-orange text-white' : 'hover:bg-sand')}>
                {p}
              </button>
            ))}
          </nav>
        )}
      </div>
    </div>
  )
}
