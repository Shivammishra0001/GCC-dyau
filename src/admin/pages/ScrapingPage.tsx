import { ExternalLink, Play, RefreshCw, Square, UserCheck, X } from 'lucide-react'
import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router'
import { ApiError } from '../../lib/api'
import { cn } from '../../lib/cn'
import { admin, fmtDate, matchStatusLabels, type AdminJob, type Interviewer, type ReviewAction, type SearchCriteria, type SourcingMatch, type SourcingRun, type SourcingSchedule, type SourcingSource } from '../api'
import { useAdminAuth } from '../auth'
import { EvaluationView } from '../components/ScreeningPanel'
import { Alert, Badge, Btn, Card, F, In, Modal, Pager, Score, Sel, Stat, Ta, Table, Td, Toggle, useAsync } from '../components/ui'

/**
 * Scraping — candidate sourcing from authorized sources. One page, seven views (tabs) that share the admin UI kit:
 * Overview · New Search · Candidate Results · Shortlisted · Search History · Source Connections · Automation.
 * Everything shown is a database record; source statuses are live checks; the recruiter makes every decision.
 */
const TABS = [['overview', 'Overview'], ['search', 'New Search'], ['results', 'Candidate Results'], ['shortlist', 'Shortlisted'], ['history', 'Search History'], ['sources', 'Source Connections'], ['automation', 'Automation']] as const
type Tab = (typeof TABS)[number][0]
const runLabel = (s: string) => s.replace(/_/g, ' ')
const splitComma = (v: string) => v.split(',').map((x) => x.trim()).filter(Boolean)
const ACTIVE = ['queued', 'searching', 'normalizing', 'matching']

export function ScrapingPage() {
  const [params, setParams] = useSearchParams()
  const tab = (TABS.some(([t]) => t === params.get('tab')) ? params.get('tab') : 'overview') as Tab
  const go = (t: Tab, extra: Record<string, string> = {}) => { const n = new URLSearchParams(); n.set('tab', t); for (const [k, v] of Object.entries(extra)) if (v) n.set(k, v); setParams(n) }
  const { user } = useAdminAuth()
  const canManage = Boolean(user && ['super_admin', 'admin', 'recruiter'].includes(user.role))
  const canConfigure = Boolean(user && ['super_admin', 'admin'].includes(user.role))
  return (
    <div className="grid gap-4">
      <nav className="flex flex-wrap gap-1" aria-label="Scraping sections">
        {TABS.map(([t, label]) => (
          <button key={t} type="button" onClick={() => go(t)} aria-current={tab === t ? 'page' : undefined} className={cn('rounded-full px-3 py-1 text-xs font-semibold', tab === t ? 'bg-ink text-white' : 'bg-white text-stone ring-1 ring-line hover:text-ink')}>{label}</button>
        ))}
      </nav>
      {tab === 'overview' && <OverviewTab go={go} />}
      {tab === 'search' && <SearchTab canManage={canManage} onStarted={(run) => go('results', { run: run.id })} />}
      {tab === 'results' && <ResultsTab runId={params.get('run')} canManage={canManage} go={go} />}
      {tab === 'shortlist' && <ShortlistTab canManage={canManage} />}
      {tab === 'history' && <HistoryTab go={go} canManage={canManage} />}
      {tab === 'sources' && <SourcesTab canConfigure={canConfigure} />}
      {tab === 'automation' && <AutomationTab canConfigure={canConfigure} />}
    </div>
  )
}

// ---------------------------------------------------------------------------------------------------------------
function OverviewTab({ go }: { go: (t: Tab, extra?: Record<string, string>) => void }) {
  const { data, error, reload } = useAsync(() => admin.sourcingOverview(), [])
  const runs = useAsync(() => admin.sourcingRuns({ page: 1 }), [])
  useEffect(() => { const t = setInterval(() => { reload(); runs.reload() }, 15000); return () => clearInterval(t) }, [reload, runs])
  if (error) return <Alert>{error}</Alert>
  if (!data) return <p className="text-sm text-stone">Loading…</p>
  return (
    <div className="grid gap-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-7">
        <Stat label="Sourcing runs" value={data.runs} hint={`${data.active} active`} />
        <Stat label="Profiles discovered" value={data.profiles} hint="unique profiles stored" />
        <Stat label="Profiles evaluated" value={data.evaluated} hint="with an explainable assessment" />
        <Stat label="Shortlisted" value={data.shortlisted} hint="by a recruiter" />
        <Stat label="New matches" value={data.newMatches} hint="awaiting review" />
        <Stat label="Active searches" value={data.active} hint={data.schedules ? `${data.schedules} schedule(s)` : 'no schedules'} />
        <Stat label="Failed searches" value={data.failed} hint={data.partial ? `${data.partial} partial` : 'all sources ok'} />
      </div>
      <div className="flex flex-wrap items-center gap-2 text-xs">
        {data.sources.map((s) => <span key={s.id} className="inline-flex items-center gap-1 rounded-full bg-white px-2.5 py-1 ring-1 ring-line">{s.name} <Badge value={s.status} label={s.status.replace(/_/g, ' ')} /></span>)}
        <button type="button" className="underline" onClick={() => go('sources')}>Manage sources</button>
        <span className="text-stone">· Last successful run: {fmtDate(data.lastSuccessAt, true)}{data.identityReview ? ` · ${data.identityReview} profile(s) need identity confirmation` : ''}</span>
      </div>
      <Card title="Recent runs" action={<Btn size="sm" onClick={() => go('search')}><Play className="size-3.5" /> New search</Btn>}>
        <RunsTable runs={runs.data?.items ?? []} go={go} />
      </Card>
    </div>
  )
}

function RunsTable({ runs, go, onCancel }: { runs: SourcingRun[]; go: (t: Tab, extra?: Record<string, string>) => void; onCancel?: (id: string) => void }) {
  return (
    <Table head={['Job', 'Status', 'Sources', 'Found / evaluated / new', 'Shortlisted', 'Started', 'Actions']} empty="No sourcing runs yet. Start one under New Search.">
      {runs.map((r) => (
        <tr key={r.id} className="hover:bg-offwhite">
          <Td><button type="button" className="text-left font-semibold hover:underline" onClick={() => go('results', { run: r.id })}>{r.job_title}</button><div className="text-xs text-stone">{r.requested_by_email ?? (r.schedule_id ? 'scheduled' : 'system')}</div></Td>
          <Td><Badge value={r.status} label={runLabel(r.status)} />{r.error && <div className="mt-1 max-w-xs text-xs text-red-700">{r.error}</div>}</Td>
          <Td className="text-xs">{r.sources.join(', ')}</Td>
          <Td className="tabular-nums">{r.discovered} / {r.evaluated} / {r.new_matches}</Td>
          <Td className="tabular-nums">{r.shortlisted}</Td>
          <Td className="text-xs text-stone">{fmtDate(r.started_at ?? r.created_at, true)}{r.finished_at && <><br />ended {fmtDate(r.finished_at, true)}</>}</Td>
          <Td><div className="flex gap-1"><Btn size="sm" variant="secondary" onClick={() => go('results', { run: r.id })}>Results</Btn>{onCancel && ACTIVE.includes(r.status) && <Btn size="sm" variant="danger" onClick={() => onCancel(r.id)}><Square className="size-3" /> Cancel</Btn>}</div></Td>
        </tr>
      ))}
    </Table>
  )
}

// ---------------------------------------------------------------------------------------------------------------
function CriteriaEditor({ c, onChange }: { c: SearchCriteria; onChange: (c: SearchCriteria) => void }) {
  const set = (k: keyof SearchCriteria, v: unknown) => onChange({ ...c, [k]: v })
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <F label="Job titles to look for" hint="Comma-separated"><In value={c.titles.join(', ')} onChange={(e) => set('titles', splitComma(e.target.value))} /></F>
      <F label="Synonyms" hint="Alternative wordings the sources should match"><In value={c.synonyms.join(', ')} onChange={(e) => set('synonyms', splitComma(e.target.value))} /></F>
      <F label="Required skills" hint="From the JD; edit as needed"><In value={c.mandatory.join(', ')} onChange={(e) => set('mandatory', splitComma(e.target.value))} /></F>
      <F label="Preferred skills"><In value={c.preferred.join(', ')} onChange={(e) => set('preferred', splitComma(e.target.value))} /></F>
      <F label="Certifications"><In value={c.certifications.join(', ')} onChange={(e) => set('certifications', splitComma(e.target.value))} /></F>
      <div className="grid grid-cols-3 gap-2">
        <F label="Country"><In value={c.locations.country ?? ''} onChange={(e) => set('locations', { ...c.locations, country: e.target.value || null })} /></F>
        <F label="State"><In value={c.locations.state ?? ''} onChange={(e) => set('locations', { ...c.locations, state: e.target.value || null })} /></F>
        <F label="City"><In value={c.locations.city ?? ''} onChange={(e) => set('locations', { ...c.locations, city: e.target.value || null })} /></F>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <F label="Min experience (years)"><In type="number" min={0} max={60} step={0.5} value={c.experience.min ?? ''} onChange={(e) => set('experience', { ...c.experience, min: e.target.value === '' ? null : Number(e.target.value) })} /></F>
        <F label="Max experience (years)"><In type="number" min={0} max={60} step={0.5} value={c.experience.max ?? ''} onChange={(e) => set('experience', { ...c.experience, max: e.target.value === '' ? null : Number(e.target.value) })} /></F>
      </div>
    </div>
  )
}

function SourcePicker({ sources, value, onChange }: { sources: SourcingSource[]; value: string[]; onChange: (v: string[]) => void }) {
  return (
    <ul className="grid gap-1.5 sm:grid-cols-2">
      {sources.map((s) => (
        <li key={s.id} className={cn('flex items-start gap-2 rounded-lg border px-3 py-2 text-sm', s.operational ? 'border-line bg-white' : 'border-dashed border-line bg-offwhite')}>
          <input type="checkbox" id={`src-${s.id}`} className="mt-1 size-4 accent-ink" disabled={!s.operational} checked={value.includes(s.id)} onChange={(e) => onChange(e.target.checked ? [...value, s.id] : value.filter((x) => x !== s.id))} />
          <label htmlFor={`src-${s.id}`} className="min-w-0 flex-1 cursor-pointer"><span className="font-semibold text-ink">{s.name}</span> <Badge value={s.status} label={s.status.replace(/_/g, ' ')} /><span className="block text-xs text-stone">{s.detail}</span></label>
        </li>
      ))}
    </ul>
  )
}

function SearchTab({ canManage, onStarted }: { canManage: boolean; onStarted: (run: SourcingRun) => void }) {
  const jobs = useAsync(() => admin.jobs({ status: 'published', limit: 100 }), [])
  const sources = useAsync(() => admin.sourcingSources(), [])
  const [jobId, setJobId] = useState('')
  const [pickedState, setPicked] = useState<string[] | null>(null)
  const picked = pickedState ?? (sources.data ?? []).filter((s) => s.operational).map((s) => s.id) // default: every operational source
  const [criteria, setCriteria] = useState<SearchCriteria | null>(null)
  const [gen, setGen] = useState<{ source: string; model: string | null; notes: string[] } | null>(null)
  const [max, setMax] = useState(50)
  const [busy, setBusy] = useState<'criteria' | 'start' | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const generate = async (id: string) => {
    setJobId(id); setCriteria(null); setGen(null); setMsg(null)
    if (!id) return
    setBusy('criteria')
    try { const r = await admin.sourcingCriteria(id); setCriteria(r.criteria); setGen({ source: r.source, model: r.model, notes: r.notes }) } catch (e) { setMsg((e as ApiError).message) } finally { setBusy(null) }
  }
  const start = async (e: FormEvent) => {
    e.preventDefault()
    if (!criteria) return
    setBusy('start'); setMsg(null)
    try { onStarted(await admin.startSourcing({ jobId, sources: picked, criteria, maxResults: max })) } catch (err) { const x = err as ApiError; setMsg(x.details && Array.isArray(x.details) ? (x.details as { path: string; message: string }[]).map((d) => `${d.path}: ${d.message}`).join('; ') : x.message) } finally { setBusy(null) }
  }
  if (!canManage) return <Alert kind="info">Your role can view sourcing results but not start searches.</Alert>
  return (
    <form onSubmit={start} className="grid gap-4 lg:grid-cols-3">
      <div className="grid gap-4 lg:col-span-2">
        {msg && <Alert>{msg}</Alert>}
        <Card title="1. Select job">
          <F label="Published job" hint="Criteria are generated from the job description; you can edit them before starting."><Sel value={jobId} onChange={(e) => generate(e.target.value)}><option value="">Choose a published job…</option>{(jobs.data?.items ?? []).map((j) => <option key={j.id} value={j.id}>{j.title}{j.company_name ? ` — ${j.company_name}` : ''}</option>)}</Sel></F>
          {busy === 'criteria' && <p className="mt-2 text-xs text-stone">Generating search criteria from the JD{gen?.model ? '' : ' (the chat model may take a minute on CPU)'}…</p>}
          {gen && <p className="mt-2 text-xs text-stone">Criteria {gen.source === 'model' ? <>proposed by <strong>{gen.model}</strong> from the JD text and validated against the job record</> : 'taken from the job record (no model used)'}.{gen.notes.map((n, i) => <span key={i} className="block text-amber-800">{n}</span>)}</p>}
        </Card>
        {criteria && (
          <Card title="2. Search criteria">
            <CriteriaEditor c={criteria} onChange={setCriteria} />
          </Card>
        )}
      </div>
      <div className="grid gap-4 self-start">
        <Card title="3. Candidate sources">
          {sources.error && <Alert>{sources.error}</Alert>}
          {sources.data ? <SourcePicker sources={sources.data} value={picked} onChange={setPicked} /> : <p className="text-xs text-stone">Checking sources…</p>}
        </Card>
        <Card title="4. Start">
          <F label="Maximum results per source"><In type="number" min={1} max={500} value={max} onChange={(e) => setMax(Math.max(1, Math.min(500, Number(e.target.value) || 1)))} /></F>
          <Btn type="submit" className="mt-3 w-full" disabled={!criteria || !picked.length || busy !== null}><Play className="size-4" /> Start Scraping</Btn>
          <p className="mt-2 text-xs text-stone">Runs in the background; you can close this page. Results appear under Candidate Results and you will get a notification.</p>
        </Card>
      </div>
    </form>
  )
}

// ---------------------------------------------------------------------------------------------------------------
function ResultsTab({ runId, canManage, go }: { runId: string | null; canManage: boolean; go: (t: Tab, extra?: Record<string, string>) => void }) {
  const runs = useAsync(() => admin.sourcingRuns({ page: 1 }), [])
  const id = runId ?? runs.data?.items[0]?.id ?? null
  const run = useAsync(() => (id ? admin.sourcingRun(id) : Promise.resolve(null)), [id])
  const [page, setPage] = useState(1)
  const [filters, setFilters] = useState<{ status: string; source: string; minScore: string; q: string }>({ status: '', source: '', minScore: '', q: '' })
  const results = useAsync(() => (id ? admin.sourcingResults(id, { page, status: filters.status || undefined, source: filters.source || undefined, minScore: filters.minScore ? Number(filters.minScore) : undefined, q: filters.q || undefined }) : Promise.resolve(null)), [id, page, filters])
  const [open, setOpen] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const active = run.data && ACTIVE.includes(run.data.status)
  useEffect(() => { if (!active) return; const t = setInterval(() => { run.reload(); results.reload() }, 4000); return () => clearInterval(t) }, [active, run, results])
  const act = async (fn: () => Promise<unknown>) => { setMsg(null); try { await fn(); run.reload(); results.reload() } catch (e) { setMsg((e as ApiError).message) } }
  if (!id) return <Alert kind="info">No sourcing runs yet. <button type="button" className="underline" onClick={() => go('search')}>Start a new search</button>.</Alert>
  const r = run.data
  return (
    <div className="grid gap-4">
      {msg && <Alert>{msg}</Alert>}
      {r && (
        <Card title={<span>Run for <strong>{r.job_title}</strong> · <Badge value={r.status} label={runLabel(r.status)} /></span>} action={
          <div className="flex gap-1">
            {canManage && ACTIVE.includes(r.status) && <Btn size="sm" variant="danger" onClick={() => act(() => admin.cancelSourcing(r.id))}><Square className="size-3" /> Cancel</Btn>}
            {canManage && ['ready_for_review', 'partially_completed'].includes(r.status) && <Btn size="sm" variant="secondary" onClick={() => act(() => admin.completeSourcing(r.id))}><UserCheck className="size-3.5" /> Mark reviewed</Btn>}
            <Btn size="sm" variant="ghost" onClick={() => { run.reload(); results.reload() }}><RefreshCw className="size-3.5" /></Btn>
          </div>
        }>
          <div className="grid gap-2 text-sm md:grid-cols-[1fr_auto]">
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-stone">
              <span>Found <strong className="text-ink">{r.discovered}</strong></span><span>Evaluated <strong className="text-ink">{r.evaluated}</strong></span><span>New <strong className="text-ink">{r.new_matches}</strong></span><span>Shortlisted <strong className="text-ink">{r.shortlisted}</strong></span>
              <span>Started {fmtDate(r.started_at ?? r.created_at, true)}{r.finished_at ? ` · finished ${fmtDate(r.finished_at, true)}` : active ? ' · running in the background' : ''}</span>
              {r.error && <span className="text-red-700">{r.error}</span>}
            </div>
            <Sel value={id} onChange={(e) => go('results', { run: e.target.value })} className="md:w-72">{(runs.data?.items ?? []).map((x) => <option key={x.id} value={x.id}>{fmtDate(x.created_at, true)} · {x.job_title} · {runLabel(x.status)}</option>)}</Sel>
          </div>
          {r.progress && (
            <ul className="mt-3 grid gap-1 text-xs sm:grid-cols-2 lg:grid-cols-3">
              {Object.entries(r.progress).map(([sid, p]) => (
                <li key={sid} className="rounded-lg border border-line bg-offwhite px-3 py-2"><span className="font-semibold text-ink">{sid}</span> <Badge value={p.status === 'done' ? 'succeeded' : p.status === 'running' ? 'processing' : p.status === 'partial' ? 'partially_completed' : p.status} label={p.status} /> <span className="text-stone">{p.found} found</span>{p.error && <span className="block text-red-700">{p.error}</span>}{p.detail && <span className="block text-stone">{p.detail}</span>}</li>
              ))}
            </ul>
          )}
        </Card>
      )}
      <Card>
        <form onSubmit={(e) => { e.preventDefault(); setPage(1); results.reload() }} className="mb-3 grid gap-2 md:grid-cols-[1fr_11rem_11rem_8rem_auto]">
          <In placeholder="Search name, headline or location" value={filters.q} onChange={(e) => setFilters({ ...filters, q: e.target.value })} />
          <Sel value={filters.status} onChange={(e) => { setPage(1); setFilters({ ...filters, status: e.target.value }) }}><option value="">Any status</option>{Object.entries(matchStatusLabels).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Sel>
          <Sel value={filters.source} onChange={(e) => { setPage(1); setFilters({ ...filters, source: e.target.value }) }}><option value="">Any source</option>{(r?.sources ?? []).map((s) => <option key={s} value={s}>{s}</option>)}</Sel>
          <In type="number" min={0} max={100} placeholder="Min score" value={filters.minScore} onChange={(e) => { setPage(1); setFilters({ ...filters, minScore: e.target.value }) }} />
          <Btn type="submit" variant="secondary">Filter</Btn>
        </form>
        {results.error && <Alert>{results.error}</Alert>}
        <MatchTable items={results.data?.items ?? []} onOpen={setOpen} canManage={canManage} onAct={act} empty={active ? 'Profiles appear here as the run progresses.' : 'No profiles match the filters.'} />
        <Pager page={page} total={results.data?.total ?? 0} limit={25} onPage={setPage} />
      </Card>
      {open && <MatchDrawer id={open} canManage={canManage} onClose={() => setOpen(null)} onChanged={() => { run.reload(); results.reload() }} />}
    </div>
  )
}

function MatchTable({ items, onOpen, canManage, onAct, empty }: { items: SourcingMatch[]; onOpen: (id: string) => void; canManage: boolean; onAct: (fn: () => Promise<unknown>) => Promise<void>; empty: string }) {
  return (
    <Table head={['Candidate', 'Relevance', 'Skills', 'Source', 'Status', 'Verified', 'Actions']} empty={empty}>
      {items.map((m) => (
        <tr key={m.id} className={cn('hover:bg-offwhite', m.duplicate_of && 'opacity-60')}>
          <Td>
            <button type="button" onClick={() => onOpen(m.id)} className="text-left font-semibold hover:underline">{m.name}</button>
            {m.is_new && m.status === 'discovered' && <span className="ml-1 rounded-full bg-orange/10 px-1.5 text-[10px] font-semibold text-orange-deep">new</span>}
            {m.needs_identity_review && <span className="ml-1 rounded-full bg-amber-100 px-1.5 text-[10px] font-semibold text-amber-800" title={m.identity_note ?? ''}>identity?</span>}
            <div className="text-xs text-stone">{[m.headline, m.location, m.experience_years != null ? `${m.experience_years} y` : null].filter(Boolean).join(' · ')}</div>
          </Td>
          <Td><Score value={m.overall_score} size="sm" />{m.semantic && <span className="ml-1 text-[10px] text-mist" title="semantic similarity (bge-m3)">sem {m.semantic.score}</span>}{m.evaluation_error && <span className="block text-[10px] text-amber-800">model failed · rule-based</span>}</Td>
          <Td className="max-w-[16rem] text-xs text-stone">{m.skills.slice(0, 6).join(', ')}{m.skills.length > 6 ? ` +${m.skills.length - 6}` : ''}</Td>
          <Td className="text-xs">{m.source_id}{m.profile_url && <a href={m.profile_url} target={m.profile_url.startsWith('/') ? undefined : '_blank'} rel="noreferrer" className="ml-1 inline-flex items-center underline"><ExternalLink className="size-3" aria-label="Open original profile" /></a>}</Td>
          <Td><Badge value={m.status} label={matchStatusLabels[m.status]} />{m.has_applied && m.status !== 'applied' && <span className="block text-[10px] text-emerald-700">has applied</span>}</Td>
          <Td className="text-xs text-stone">{fmtDate(m.retrieved_at, true)}</Td>
          <Td>
            <div className="flex flex-wrap gap-1">
              <Btn size="sm" variant="secondary" onClick={() => onOpen(m.id)}>View</Btn>
              {canManage && !m.duplicate_of && ['discovered', 'reviewed'].includes(m.status) && <Btn size="sm" onClick={() => onAct(() => admin.shortlistMatch(m.id))}>Save to shortlist</Btn>}
              {canManage && !m.duplicate_of && !['archived', 'applied'].includes(m.status) && <Btn size="sm" variant="ghost" onClick={() => onAct(() => admin.reviewMatch(m.id, { action: 'archived', note: 'Not relevant' }))}>Not relevant</Btn>}
            </div>
          </Td>
        </tr>
      ))}
    </Table>
  )
}

const NEXT: Partial<Record<SourcingMatch['status'], { action: ReviewAction; label: string }[]>> = {
  discovered: [{ action: 'reviewed', label: 'Mark reviewed' }, { action: 'shortlisted', label: 'Save to shortlist' }],
  reviewed: [{ action: 'shortlisted', label: 'Save to shortlist' }],
  shortlisted: [{ action: 'contact_approved', label: 'Approve contact' }, { action: 'not_interested', label: 'Not interested' }],
  contact_approved: [{ action: 'contacted', label: 'Mark contacted' }, { action: 'not_interested', label: 'Not interested' }],
  contacted: [{ action: 'interested', label: 'Interested' }, { action: 'not_interested', label: 'Not interested' }],
  not_interested: [{ action: 'shortlisted', label: 'Back to shortlist' }],
  archived: [{ action: 'shortlisted', label: 'Restore to shortlist' }],
}

function MatchDrawer({ id, canManage, onClose, onChanged }: { id: string; canManage: boolean; onClose: () => void; onChanged: () => void }) {
  const { data: m, error, reload } = useAsync(() => admin.sourcingMatch(id), [id])
  const team = useAsync(() => admin.interviewers(), [])
  const [note, setNote] = useState('')
  const [msg, setMsg] = useState<string | null>(null)
  useEffect(() => { const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose(); document.addEventListener('keydown', k); return () => document.removeEventListener('keydown', k) }, [onClose])
  const act = async (b: { action: ReviewAction; note?: string | null; recruiterId?: string | null }) => { setMsg(null); try { await admin.reviewMatch(id, b); reload(); onChanged() } catch (e) { setMsg((e as ApiError).message) } }
  return (
    <div className="fixed inset-0 z-[70] flex justify-end bg-black/30" onClick={onClose}>
      <aside role="dialog" aria-modal="true" aria-label={m ? `${m.name} details` : 'Candidate details'} className="h-full w-full max-w-2xl overflow-y-auto bg-white shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <header className="sticky top-0 flex items-start justify-between gap-3 border-b border-line bg-white px-5 py-3">
          <div className="min-w-0">
            <h2 className="font-semibold text-ink">{m?.name ?? 'Loading…'}</h2>
            {m && <p className="text-xs text-stone">{[m.headline, m.location, m.experience_years != null ? `${m.experience_years} years` : null].filter(Boolean).join(' · ')}</p>}
          </div>
          <div className="flex items-center gap-2">{m && <Badge value={m.status} label={matchStatusLabels[m.status]} />}<button type="button" onClick={onClose} aria-label="Close" className="rounded-full p-1.5 hover:bg-sand"><X className="size-4" /></button></div>
        </header>
        <div className="grid gap-4 p-5 text-sm">
          {error && <Alert>{error}</Alert>}
          {msg && <Alert>{msg}</Alert>}
          {m && (
            <>
              {m.needs_identity_review && <Alert kind="info">{m.identity_note} {canManage && <Btn size="sm" variant="secondary" className="ml-2" onClick={() => act({ action: 'identity_confirmed' })}>Confirm it is the same person</Btn>}</Alert>}
              {m.duplicate_of && <Alert kind="info">Duplicate of another result in this run — review the original.</Alert>}
              <Section title="Professional information">
                <dl className="grid gap-2 text-xs sm:grid-cols-2">
                  <Row k="Skills" v={m.skills.join(', ') || '—'} /><Row k="Certifications" v={m.certifications.join(', ') || '—'} /><Row k="Education" v={m.education.join('; ') || '—'} /><Row k="Experience" v={m.experience_years != null ? `${m.experience_years} years` : 'not stated'} />
                  {m.professional_summary && <div className="sm:col-span-2"><dt className="font-semibold">Summary</dt><dd className="text-stone">{m.professional_summary}</dd></div>}
                </dl>
              </Section>
              <Section title="AI evaluation">
                {m.evaluation ? (
                  <>
                    <p className="mb-2 text-xs text-stone">{m.provider === 'deterministic' ? 'Rule-based matcher' : `${m.provider} · ${m.model}`} · v{m.evaluation_version} · the score is advisory; a recruiter decides.{m.evaluation_error && <span className="block text-amber-800">{m.evaluation_error}</span>}</p>
                    <EvaluationView ev={{ id: m.id, provider: (m.provider ?? 'deterministic') as 'deterministic', model: m.model, evaluation_version: m.evaluation_version ?? '', weights: { mandatorySkills: 0.4, experience: 0.3, preferredSkills: 0.15, projects: 0.1, certifications: 0.05 }, overall_score: m.overall_score ?? '0', result: m.evaluation, input_tokens: null, output_tokens: null, created_at: m.created_at }} compact />
                  </>
                ) : <p className="text-xs text-stone">{m.evaluation_error ?? 'Not evaluated yet.'}</p>}
              </Section>
              <Section title="Source information">
                <dl className="grid gap-2 text-xs sm:grid-cols-2">
                  <Row k="Source" v={m.source_id} /><Row k="Source id" v={m.external_id} /><Row k="Retrieved" v={fmtDate(m.retrieved_at, true)} /><Row k="Source updated" v={fmtDate(m.source_updated_at, true)} />
                  {m.retention_until && <Row k="Retained until" v={fmtDate(m.retention_until)} />}
                  <div className="sm:col-span-2"><dt className="font-semibold">Data use</dt><dd className="text-stone">{m.usage_restrictions ?? '—'}</dd></div>
                </dl>
                <div className="mt-2 flex flex-wrap gap-2">
                  {m.profile_url ? (m.profile_url.startsWith('/') ? <Link to={m.profile_url} className="inline-flex items-center gap-1 text-xs underline"><ExternalLink className="size-3" /> Open candidate record</Link> : <a href={m.profile_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs underline"><ExternalLink className="size-3" /> Open original profile</a>) : <span className="text-xs text-stone">The source supplied no profile link.</span>}
                  {m.resume_id && <a href={admin.resumePreviewUrl(m.resume_id)} target="_blank" rel="noreferrer" className="text-xs underline">Preview CV</a>}
                </div>
              </Section>
              {canManage && !m.duplicate_of && (
                <Section title="Recruitment actions">
                  <div className="flex flex-wrap gap-1">
                    {(NEXT[m.status] ?? []).map((n) => <Btn key={n.action} size="sm" variant={n.action === 'shortlisted' ? 'primary' : 'secondary'} onClick={() => act({ action: n.action })}>{n.label}</Btn>)}
                    {!['archived', 'applied'].includes(m.status) && <Btn size="sm" variant="ghost" onClick={() => act({ action: 'archived', note: 'Not relevant' })}>Mark not relevant</Btn>}
                  </div>
                  <div className="mt-3 grid gap-2 sm:grid-cols-2">
                    <F label="Assign recruiter"><Sel value={m.assigned_recruiter_id ?? ''} onChange={(e) => act({ action: 'assign', recruiterId: e.target.value || null })}><option value="">Unassigned</option>{(team.data ?? []).filter((t: Interviewer) => t.role !== 'interviewer').map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</Sel></F>
                    <F label="Review note"><div className="flex gap-1"><Ta rows={2} value={note} onChange={(e) => setNote(e.target.value)} className="min-h-10" /><Btn size="sm" variant="secondary" disabled={!note.trim()} onClick={() => act({ action: 'note', note }).then(() => setNote(''))}>Save</Btn></div></F>
                  </div>
                  {m.status === 'contact_approved' && <p className="mt-2 text-xs text-stone">Contacting happens outside this system (or through Communications after the person is a candidate); nothing is sent automatically.</p>}
                </Section>
              )}
              <Section title="History">
                <ul className="divide-y divide-line text-xs">
                  {m.reviews.map((r) => <li key={r.id} className="py-1.5"><span className="font-semibold">{r.action.replace(/_/g, ' ')}</span>{r.to_status && r.to_status !== r.from_status ? ` → ${matchStatusLabels[r.to_status as SourcingMatch['status']] ?? r.to_status}` : ''} · {r.reviewer_email ?? 'system'} · {fmtDate(r.created_at, true)}{r.note && <span className="block text-stone">{r.note}</span>}</li>)}
                  {!m.reviews.length && <li className="py-1.5 text-stone">No actions yet.</li>}
                  {m.previous_matches.length > 0 && <li className="py-1.5 text-stone">Also found in {m.previous_matches.length} earlier run(s) for this job.</li>}
                </ul>
              </Section>
            </>
          )}
        </div>
      </aside>
    </div>
  )
}
const Section = ({ title, children }: { title: string; children: ReactNode }) => <section className="rounded-xl border border-line p-3"><h3 className="mb-2 text-xs font-semibold tracking-wide text-stone uppercase">{title}</h3>{children}</section>
const Row = ({ k, v }: { k: string; v: string }) => <div><dt className="font-semibold">{k}</dt><dd className="text-stone">{v}</dd></div>

// ---------------------------------------------------------------------------------------------------------------
function ShortlistTab({ canManage }: { canManage: boolean }) {
  const [page, setPage] = useState(1)
  const [jobId, setJobId] = useState('')
  const [q, setQ] = useState('')
  const jobs = useAsync(() => admin.allJobs(), [])
  const data = useAsync(() => admin.sourcingShortlist({ page, jobId: jobId || undefined, q: q || undefined }), [page, jobId, q])
  const [open, setOpen] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const act = async (fn: () => Promise<unknown>) => { setMsg(null); try { await fn(); data.reload() } catch (e) { setMsg((e as ApiError).message) } }
  return (
    <Card title="Shortlisted candidates" action={<span className="text-xs text-stone">{data.data?.total ?? 0} total</span>}>
      <div className="mb-3 grid gap-2 md:grid-cols-[1fr_16rem]"><In placeholder="Search name or headline" value={q} onChange={(e) => { setPage(1); setQ(e.target.value) }} /><Sel value={jobId} onChange={(e) => { setPage(1); setJobId(e.target.value) }}><option value="">All jobs</option>{(jobs.data ?? []).map((j: AdminJob) => <option key={j.id} value={j.id}>{j.title}</option>)}</Sel></div>
      {msg && <Alert>{msg}</Alert>}
      {data.error && <Alert>{data.error}</Alert>}
      <MatchTable items={data.data?.items ?? []} onOpen={setOpen} canManage={canManage} onAct={act} empty="No shortlisted candidates yet. Save profiles from Candidate Results." />
      <Pager page={page} total={data.data?.total ?? 0} limit={25} onPage={setPage} />
      {open && <MatchDrawer id={open} canManage={canManage} onClose={() => setOpen(null)} onChanged={data.reload} />}
    </Card>
  )
}

function HistoryTab({ go, canManage }: { go: (t: Tab, extra?: Record<string, string>) => void; canManage: boolean }) {
  const [page, setPage] = useState(1)
  const [status, setStatus] = useState('')
  const data = useAsync(() => admin.sourcingRuns({ page, status: status || undefined }), [page, status])
  const [msg, setMsg] = useState<string | null>(null)
  return (
    <Card title="Search history" action={<Sel value={status} onChange={(e) => { setPage(1); setStatus(e.target.value) }} className="w-48"><option value="">Any status</option>{['queued', 'searching', 'normalizing', 'matching', 'ready_for_review', 'completed', 'partially_completed', 'failed', 'cancelled'].map((s) => <option key={s} value={s}>{runLabel(s)}</option>)}</Sel>}>
      {msg && <Alert>{msg}</Alert>}
      {data.error && <Alert>{data.error}</Alert>}
      <RunsTable runs={data.data?.items ?? []} go={go} onCancel={canManage ? (id) => admin.cancelSourcing(id).then(() => data.reload()).catch((e) => setMsg((e as ApiError).message)) : undefined} />
      <Pager page={page} total={data.data?.total ?? 0} limit={25} onPage={setPage} />
    </Card>
  )
}

function SourcesTab({ canConfigure }: { canConfigure: boolean }) {
  const { data, error, reload, loading } = useAsync(() => admin.sourcingSources(), [])
  const [msg, setMsg] = useState<string | null>(null)
  const [checking, setChecking] = useState(false)
  const recheck = async () => { setChecking(true); try { await admin.sourcingSources(true); reload() } finally { setChecking(false) } }
  return (
    <Card title="Source connections" action={<Btn size="sm" variant="secondary" disabled={checking || loading} onClick={recheck}><RefreshCw className={cn('size-3.5', checking && 'animate-spin')} /> Re-check</Btn>}>
      <p className="mb-3 text-xs text-stone">Statuses are live checks, not assumptions. Credentials live in the server environment and are never shown here. Platforms that restrict automated access only work through their approved programmes; this system never scrapes pages or bypasses restrictions.</p>
      {msg && <Alert>{msg}</Alert>}
      {error && <Alert>{error}</Alert>}
      <Table head={['Source', 'Status', 'Details', 'Last sync', 'Action']} empty="Checking…">
        {(data ?? []).map((s) => (
          <tr key={s.id} className="hover:bg-offwhite align-top">
            <Td><span className="font-semibold">{s.name}</span><div className="text-xs text-stone">{s.kind} · {s.capabilities.search ? 'search' : 'no search'}{s.capabilities.newProfilesSince ? ' · new-profile polling' : ''}</div></Td>
            <Td><Badge value={s.status} label={s.status.replace(/_/g, ' ')} />{!s.enabled && <div className="text-[10px] text-stone">disabled by admin</div>}</Td>
            <Td className="max-w-md text-xs text-stone">{s.detail}{s.requires.length > 0 && <div className="mt-1">Needs: {s.requires.map((r) => <code key={r} className="mr-1 rounded bg-sand px-1">{r}</code>)}</div>}<div className="mt-1 italic">{s.usageRestrictions}</div></Td>
            <Td className="text-xs text-stone">{fmtDate(s.lastSyncAt, true)}</Td>
            <Td>{canConfigure && s.status !== 'not_supported' && <Toggle checked={s.enabled} onChange={(v) => admin.setSourceEnabled(s.id, v).then(() => reload()).catch((e) => setMsg((e as ApiError).message))} label={s.enabled ? 'Enabled' : 'Disabled'} />}{s.status === 'authorization_required' && <p className="mt-1 max-w-xs text-[11px] text-stone">{s.setupHelp}</p>}{s.status === 'not_supported' && <p className="mt-1 max-w-xs text-[11px] text-stone">{s.setupHelp}</p>}</Td>
          </tr>
        ))}
      </Table>
    </Card>
  )
}

function AutomationTab({ canConfigure }: { canConfigure: boolean }) {
  const list = useAsync(() => admin.sourcingSchedules(), [])
  const jobs = useAsync(() => admin.jobs({ status: 'published', limit: 100 }), [])
  const sources = useAsync(() => admin.sourcingSources(), [])
  const [editing, setEditing] = useState<Partial<SourcingSchedule> | null>(null)
  const [criteria, setCriteria] = useState<SearchCriteria | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const operational = useMemo(() => (sources.data ?? []).filter((s) => s.operational), [sources.data])
  const startNew = () => { setEditing({ frequency: 'daily', sources: operational.map((s) => s.id), max_results: 50, enabled: true, job_id: '' }); setCriteria(null) }
  const pickJob = async (id: string) => { setEditing((e) => ({ ...e, job_id: id })); setCriteria(null); if (!id) return; setBusy(true); try { setCriteria((await admin.sourcingCriteria(id)).criteria) } catch (e) { setMsg((e as ApiError).message) } finally { setBusy(false) } }
  const save = async (e: FormEvent) => {
    e.preventDefault()
    if (!editing?.job_id || !criteria) return
    setBusy(true); setMsg(null)
    try { await admin.saveSchedule({ id: editing.id, jobId: editing.job_id, frequency: editing.frequency ?? 'daily', sources: editing.sources ?? [], criteria, maxResults: editing.max_results ?? 50, enabled: editing.enabled ?? true }); setEditing(null); list.reload() } catch (err) { setMsg((err as ApiError).message) } finally { setBusy(false) }
  }
  return (
    <div className="grid gap-4">
      <Card title="Automatic searches" action={canConfigure && <Btn size="sm" onClick={startNew}>New schedule</Btn>}>
        <p className="mb-3 text-xs text-stone">Scheduled searches run on the server even when nobody is logged in. They poll the sources on the chosen cadence (this is scheduled polling, not real-time); profiles already seen are marked as not new instead of being saved again. Schedules switch off automatically when the job is no longer published.</p>
        {msg && <Alert>{msg}</Alert>}
        {list.error && <Alert>{list.error}</Alert>}
        <Table head={['Job', 'Frequency', 'Sources', 'Runs', 'Last run', 'Next run', 'Actions']} empty="No schedules. Every search is manual until you add one.">
          {(list.data ?? []).map((s) => (
            <tr key={s.id} className="hover:bg-offwhite">
              <Td><span className="font-semibold">{s.job_title}</span><div className="text-xs text-stone">{s.job_status !== 'published' ? 'job not live' : s.created_by_email}</div></Td>
              <Td>{s.frequency === 'on_new' ? 'When the source reports new profiles (daily poll)' : s.frequency}{!s.enabled && <Badge value="paused" label="paused" />}</Td>
              <Td className="text-xs">{s.sources.join(', ')}</Td>
              <Td className="tabular-nums">{s.runs}</Td>
              <Td className="text-xs text-stone">{fmtDate(s.last_run_at, true)}</Td>
              <Td className="text-xs text-stone">{s.enabled ? fmtDate(s.next_run_at, true) : '—'}</Td>
              <Td>{canConfigure && <div className="flex gap-1"><Btn size="sm" variant="secondary" onClick={() => { setEditing(s); setCriteria(s.criteria) }}>Edit</Btn><Btn size="sm" variant="secondary" onClick={() => admin.saveSchedule({ id: s.id, jobId: s.job_id, frequency: s.frequency, sources: s.sources, criteria: s.criteria, maxResults: s.max_results, enabled: !s.enabled }).then(() => list.reload())}>{s.enabled ? 'Pause' : 'Resume'}</Btn><Btn size="sm" variant="danger" onClick={() => admin.deleteSchedule(s.id).then(() => list.reload())}>Delete</Btn></div>}</Td>
            </tr>
          ))}
        </Table>
      </Card>
      <Modal open={Boolean(editing)} onClose={() => setEditing(null)} title={editing?.id ? 'Edit schedule' : 'New schedule'} wide>
        {editing && (
          <form onSubmit={save} className="grid gap-3">
            <div className="grid gap-3 sm:grid-cols-3">
              <F label="Job"><Sel value={editing.job_id ?? ''} onChange={(e) => pickJob(e.target.value)} disabled={Boolean(editing.id)}><option value="">Choose…</option>{(jobs.data?.items ?? []).map((j) => <option key={j.id} value={j.id}>{j.title}</option>)}</Sel></F>
              <F label="Frequency"><Sel value={editing.frequency ?? 'daily'} onChange={(e) => setEditing({ ...editing, frequency: e.target.value as SourcingSchedule['frequency'] })}><option value="manual">Manual only</option><option value="daily">Daily</option><option value="weekly">Weekly</option><option value="on_new">When the source reports new profiles</option></Sel></F>
              <F label="Max results per source"><In type="number" min={1} max={500} value={editing.max_results ?? 50} onChange={(e) => setEditing({ ...editing, max_results: Number(e.target.value) || 50 })} /></F>
            </div>
            {sources.data && <SourcePicker sources={sources.data} value={editing.sources ?? []} onChange={(v) => setEditing({ ...editing, sources: v })} />}
            {busy && !criteria && <p className="text-xs text-stone">Generating criteria…</p>}
            {criteria && <CriteriaEditor c={criteria} onChange={setCriteria} />}
            <div className="flex justify-end gap-2"><Btn variant="secondary" onClick={() => setEditing(null)}>Cancel</Btn><Btn type="submit" disabled={busy || !criteria || !(editing.sources ?? []).length}>Save schedule</Btn></div>
          </form>
        )}
      </Modal>
    </div>
  )
}
