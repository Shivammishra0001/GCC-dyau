import { Filter, RefreshCw, Search, Sparkles, Upload, X } from 'lucide-react'
import { useMemo, useState, type FormEvent } from 'react'
import { useSearchParams } from 'react-router'
import { ApiError } from '../../../lib/api'
import { admin, candidateStatusLabels, candidateStatuses, fmtDate, hasRole, type CandidateStatus, type NlSearchResult, type TalentCandidateRow, type TalentFilters } from '../../api'
import { useAdminAuth } from '../../auth'
import { UploadCvModal } from '../../components/attribution/UploadCvModal'
import { Alert, Badge, Btn, Card, F, In, Pager, Sel, Table, Td, Toggle, useAsync } from '../../components/ui'
import { useFeature } from '../../features'
import { CandidateLink, Chip, fmtYears, processingLabel } from './talentShared'

const LIMIT = 25
const splitComma = (v: string) => v.split(',').map((x) => x.trim()).filter(Boolean)
const list = (v: string | null) => (v ? splitComma(v) : undefined)
const num = (v: string | null) => (v != null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : undefined)

/** URL ⇄ filters: every filter lives in the query string so searches can be shared and the browser back button works. */
function fromParams(p: URLSearchParams): TalentFilters {
  return {
    q: p.get('q') || undefined, skills: list(p.get('skills')), anySkills: list(p.get('anySkills')), minExperience: num(p.get('minExperience')), maxExperience: num(p.get('maxExperience')),
    location: p.get('location') || undefined, country: p.get('country') || undefined, designation: p.get('designation') || undefined, company: p.get('company') || undefined, industry: p.get('industry') || undefined, education: p.get('education') || undefined, certification: p.get('certification') || undefined,
    status: list(p.get('status')) as CandidateStatus[] | undefined, processingStatus: p.get('processingStatus') || undefined, noticePeriod: list(p.get('noticePeriod')), tags: list(p.get('tags')), poolId: p.get('poolId') || undefined, assignedTo: p.get('assignedTo') || undefined, source: p.get('source') || undefined,
    hasResume: p.get('hasResume') === '1' ? true : undefined, needsReview: p.get('needsReview') === '1' ? true : undefined, includeArchived: p.get('includeArchived') === '1' ? true : undefined,
    sort: (p.get('sort') as TalentFilters['sort']) || undefined, page: num(p.get('page')) ?? 1, limit: LIMIT,
  }
}
function toParams(f: TalentFilters): URLSearchParams {
  const p = new URLSearchParams()
  for (const [k, v] of Object.entries(f)) {
    if (v == null || v === '' || k === 'limit') continue
    if (Array.isArray(v)) { if (v.length) p.set(k, v.join(',')) }
    else if (typeof v === 'boolean') { if (v) p.set(k, '1') }
    else if (k === 'page') { if (v !== 1) p.set(k, String(v)) }
    else p.set(k, String(v))
  }
  return p
}

export function TalentCandidatesPage() {
  const [params, setParams] = useSearchParams()
  const filters = useMemo(() => fromParams(params), [params])
  const apply = (next: TalentFilters) => setParams(toParams({ ...next, page: next.page ?? 1 }))
  const { data, error, loading, reload } = useAsync(() => admin.talentCandidates(filters), [params.toString()])
  const options = useAsync(() => admin.talentFilterOptions(), [])
  const { user } = useAdminAuth()
  const canManage = hasRole(user, 'super_admin', 'admin', 'recruiter', 'hr_manager')
  const attribution = useFeature('attribution')
  const [upload, setUpload] = useState(false)
  const [showFilters, setShowFilters] = useState(() => Object.keys(filters).some((k) => !['q', 'page', 'limit', 'sort'].includes(k) && (filters as Record<string, unknown>)[k] != null))
  const active = useMemo(() => Object.entries(filters).filter(([k, v]) => !['page', 'limit', 'sort'].includes(k) && v != null && v !== '' && !(Array.isArray(v) && v.length === 0)), [filters])
  const [nl, setNl] = useState<NlSearchResult | null>(null)
  const semanticRank = useMemo(() => new Map((nl?.semantic ?? []).map((h, i) => [h.candidate_id, { rank: i + 1, score: h.score }])), [nl])
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-display text-2xl text-ink">Talent Search</h2>
          <p className="text-sm text-stone">Server-side search across the candidate database. Keyword search covers names, titles, skills, companies and CV text.</p>
        </div>
        <span className="flex gap-2">
          {attribution && canManage && <Btn size="sm" onClick={() => setUpload(true)}><Upload className="size-3.5" /> Upload CV</Btn>}
          <Btn variant="secondary" size="sm" onClick={reload}><RefreshCw className="size-3.5" /> Refresh</Btn>
        </span>
      </div>
      <UploadCvModal open={upload} onClose={() => setUpload(false)} />
      <SearchBar key={`${filters.q ?? ''}|${filters.sort ?? ''}`} q={filters.q ?? ''} sort={filters.sort ?? (filters.q ? 'relevance' : 'updated')} onSubmit={(q, sort) => apply({ ...filters, q: q || undefined, sort })} onToggleFilters={() => setShowFilters((v) => !v)} filtersOpen={showFilters} />
      <NaturalLanguageSearch result={nl} onResult={(r) => { setNl(r); apply({ ...r.filters, page: 1 }) }} onClear={() => setNl(null)} />
      {showFilters && <FilterPanel key={params.toString()} filters={filters} options={options.data} onApply={apply} />}
      {active.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="text-stone">Active filters:</span>
          {active.map(([k, v]) => (
            <Chip key={k}>{labelFor(k)}: {Array.isArray(v) ? v.join(', ') : String(v)}
              <button type="button" aria-label={`Remove filter ${labelFor(k)}`} onClick={() => apply({ ...filters, [k]: undefined })} className="ml-0.5 text-stone hover:text-ink"><X className="size-3" /></button>
            </Chip>
          ))}
          <button type="button" className="underline" onClick={() => setParams(new URLSearchParams())}>Clear all</button>
        </div>
      )}
      {error && <Alert>{error}</Alert>}
      <Card title={data ? `${data.total} candidate${data.total === 1 ? '' : 's'}` : loading ? 'Searching…' : 'Candidates'}>
        <ResultsTable rows={data?.items ?? []} semantic={semanticRank} />
        <Pager page={filters.page ?? 1} total={data?.total ?? 0} limit={LIMIT} onPage={(p) => setParams(toParams({ ...filters, page: p }))} />
      </Card>
    </div>
  )
}

const LABELS: Record<string, string> = { q: 'Keywords', skills: 'All skills', anySkills: 'Any skill', minExperience: 'Min years', maxExperience: 'Max years', location: 'Location', country: 'Country', designation: 'Designation', company: 'Company', industry: 'Industry', education: 'Education', certification: 'Certification', status: 'Status', processingStatus: 'Processing', noticePeriod: 'Notice period', tags: 'Tags', poolId: 'Pool', assignedTo: 'Recruiter', source: 'Source', hasResume: 'Has CV', needsReview: 'Needs review', includeArchived: 'Include archived', updatedSince: 'Updated since' }
const labelFor = (k: string) => LABELS[k] ?? k

function SearchBar({ q, sort, onSubmit, onToggleFilters, filtersOpen }: { q: string; sort: NonNullable<TalentFilters['sort']>; onSubmit: (q: string, sort: TalentFilters['sort']) => void; onToggleFilters: () => void; filtersOpen: boolean }) {
  const [value, setValue] = useState(q)
  const [s, setS] = useState<TalentFilters['sort']>(sort)
  const submit = (e: FormEvent) => { e.preventDefault(); onSubmit(value.trim(), s) }
  return (
    <form onSubmit={submit} className="flex flex-wrap items-center gap-2" role="search">
      <div className="relative min-w-64 flex-1">
        <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-stone" />
        <In aria-label="Search candidates" value={value} onChange={(e) => setValue(e.target.value)} placeholder="e.g. SAP SuccessFactors consultant Dubai" className="!pl-9" />
      </div>
      <Sel aria-label="Sort" value={s} onChange={(e) => setS(e.target.value as TalentFilters['sort'])} className="!w-auto">
        <option value="relevance">Relevance</option><option value="updated">Recently updated</option><option value="created">Newest</option><option value="experience">Most experience</option><option value="name">Name A–Z</option>
      </Sel>
      <Btn type="submit">Search</Btn>
      <Btn type="button" variant="secondary" onClick={onToggleFilters} aria-expanded={filtersOpen}><Filter className="size-3.5" /> Filters</Btn>
    </form>
  )
}

type Options = Awaited<ReturnType<typeof admin.talentFilterOptions>> | null
function FilterPanel({ filters, options, onApply }: { filters: TalentFilters; options: Options; onApply: (f: TalentFilters) => void }) {
  const [d, setD] = useState<TalentFilters>(filters)
  const set = <K extends keyof TalentFilters>(k: K, v: TalentFilters[K]) => setD((x) => ({ ...x, [k]: v }))
  const toggleStatus = (s: CandidateStatus) => set('status', d.status?.includes(s) ? d.status.filter((x) => x !== s) : [...(d.status ?? []), s])
  return (
    <form onSubmit={(e) => { e.preventDefault(); onApply({ ...d, page: 1 }) }} className="grid gap-3 rounded-xl border border-line bg-white p-4 md:grid-cols-3 xl:grid-cols-4" aria-label="Candidate filters">
      <F label="All of these skills" hint="comma separated"><In value={d.skills?.join(', ') ?? ''} onChange={(e) => set('skills', splitComma(e.target.value))} placeholder="SAP, Payroll" /></F>
      <F label="Any of these skills" hint="comma separated"><In value={d.anySkills?.join(', ') ?? ''} onChange={(e) => set('anySkills', splitComma(e.target.value))} placeholder="Workday, Oracle HCM" /></F>
      <F label="Experience (years)"><div className="flex items-center gap-2"><In type="number" min={0} step={0.5} aria-label="Minimum years" value={d.minExperience ?? ''} onChange={(e) => set('minExperience', e.target.value === '' ? undefined : Number(e.target.value))} placeholder="min" /><span className="text-stone">–</span><In type="number" min={0} step={0.5} aria-label="Maximum years" value={d.maxExperience ?? ''} onChange={(e) => set('maxExperience', e.target.value === '' ? undefined : Number(e.target.value))} placeholder="max" /></div></F>
      <F label="Location"><In value={d.location ?? ''} onChange={(e) => set('location', e.target.value || undefined)} placeholder="Dubai, Riyadh…" /></F>
      <F label="Country"><Sel value={d.country ?? ''} onChange={(e) => set('country', e.target.value || undefined)}><option value="">Any</option>{options?.countries.map((c) => <option key={c} value={c}>{c}</option>)}</Sel></F>
      <F label="Designation"><In value={d.designation ?? ''} onChange={(e) => set('designation', e.target.value || undefined)} placeholder="Finance Manager" /></F>
      <F label="Company"><In value={d.company ?? ''} onChange={(e) => set('company', e.target.value || undefined)} placeholder="current or previous" /></F>
      <F label="Industry"><In value={d.industry ?? ''} onChange={(e) => set('industry', e.target.value || undefined)} placeholder="Banking" /></F>
      <F label="Education"><In value={d.education ?? ''} onChange={(e) => set('education', e.target.value || undefined)} placeholder="MBA, degree, institution" /></F>
      <F label="Certification"><In value={d.certification ?? ''} onChange={(e) => set('certification', e.target.value || undefined)} placeholder="CFA, PMP, CIPD" /></F>
      <F label="Notice period"><Sel value={d.noticePeriod?.[0] ?? ''} onChange={(e) => set('noticePeriod', e.target.value ? [e.target.value] : undefined)}><option value="">Any</option>{options?.noticePeriods.map((n) => <option key={n} value={n}>{n}</option>)}</Sel></F>
      <F label="Processing"><Sel value={d.processingStatus ?? ''} onChange={(e) => set('processingStatus', e.target.value || undefined)}><option value="">Any</option>{Object.entries(processingLabel).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Sel></F>
      <F label="Tags" hint="comma separated"><In value={d.tags?.join(', ') ?? ''} onChange={(e) => set('tags', splitComma(e.target.value))} list="talent-tags" /><datalist id="talent-tags">{options?.tags.map((t) => <option key={t.tag} value={t.tag} />)}</datalist></F>
      <F label="Talent pool"><Sel value={d.poolId ?? ''} onChange={(e) => set('poolId', e.target.value || undefined)}><option value="">Any</option>{options?.pools.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Sel></F>
      <F label="Assigned recruiter"><Sel value={d.assignedTo ?? ''} onChange={(e) => set('assignedTo', e.target.value || undefined)}><option value="">Any</option>{options?.recruiters.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Sel></F>
      <F label="Source"><Sel value={d.source ?? ''} onChange={(e) => set('source', e.target.value || undefined)}><option value="">Any</option>{options?.sources.map((s) => <option key={s} value={s}>{s.replace(/_/g, ' ')}</option>)}</Sel></F>
      <fieldset className="md:col-span-3 xl:col-span-4">
        <legend className="mb-1 text-xs font-semibold text-stone">Recruitment status</legend>
        <div className="flex flex-wrap gap-1.5">{candidateStatuses.map((s) => <button key={s} type="button" aria-pressed={d.status?.includes(s) ?? false} onClick={() => toggleStatus(s)} className={`rounded-full px-2.5 py-1 text-xs ring-1 ${d.status?.includes(s) ? 'bg-ink text-white ring-ink' : 'bg-white text-stone ring-line hover:text-ink'}`}>{candidateStatusLabels[s]}</button>)}</div>
      </fieldset>
      <div className="flex flex-wrap items-center gap-4 md:col-span-3 xl:col-span-4">
        <Toggle label="Has CV" checked={d.hasResume ?? false} onChange={(v) => set('hasResume', v || undefined)} />
        <Toggle label="Needs review" checked={d.needsReview ?? false} onChange={(v) => set('needsReview', v || undefined)} />
        <Toggle label="Include archived" checked={d.includeArchived ?? false} onChange={(v) => set('includeArchived', v || undefined)} />
        <div className="ml-auto flex gap-2"><Btn type="button" variant="secondary" onClick={() => onApply({ q: filters.q, sort: filters.sort, page: 1 })}>Reset</Btn><Btn type="submit">Apply filters</Btn></div>
      </div>
    </form>
  )
}

function ResultsTable({ rows, semantic }: { rows: TalentCandidateRow[]; semantic?: Map<string, { rank: number; score: number }> }) {
  return (
    <Table head={['Candidate', 'Current role', 'Experience', 'Location', 'Top skills', 'Status', 'Processing', 'Updated']} empty="No candidates match these filters.">
      {rows.map((c) => (
        <tr key={c.id} className="border-t border-line">
          <Td>
            <CandidateLink id={c.id} name={c.full_name} reference={c.reference} />
            {semantic?.get(c.id) && <span className="ml-2 inline-flex items-center gap-1 rounded-full bg-indigo-50 px-2 py-0.5 text-[11px] text-indigo-900 ring-1 ring-indigo-200" title="Meaning-based similarity between the request and the CV"><Sparkles className="size-3" /> CV match {semantic.get(c.id)!.score}%</span>}
            <div className="text-xs text-stone">{c.email}{c.phone ? ` · ${c.phone}` : ''}</div>
            {(c.tags?.length ?? 0) > 0 && <div className="mt-1 flex flex-wrap gap-1">{c.tags!.map((t) => <span key={t} className="rounded bg-offwhite px-1.5 text-[11px] ring-1 ring-line">{t}</span>)}</div>}
          </Td>
          <Td>{c.current_designation ?? '—'}{c.current_company && <div className="text-xs text-stone">{c.current_company}</div>}</Td>
          <Td>{fmtYears(c.total_experience_years)}{c.notice_period && <div className="text-xs text-stone">{c.notice_period}</div>}</Td>
          <Td>{c.location ?? c.city ?? '—'}{c.country && c.location !== c.country && <div className="text-xs text-stone">{c.country}</div>}</Td>
          <Td><div className="flex max-w-64 flex-wrap gap-1">{(c.top_skills ?? []).map((s) => <span key={s} className="rounded-full bg-offwhite px-2 py-0.5 text-[11px] ring-1 ring-line">{s}</span>)}{c.skill_count > (c.top_skills?.length ?? 0) && <span className="text-[11px] text-stone">+{c.skill_count - (c.top_skills?.length ?? 0)}</span>}</div></Td>
          <Td><Badge value={c.candidate_status} label={candidateStatusLabels[c.candidate_status]} />{c.has_duplicates && <div className="mt-1 text-[11px] text-amber-700">possible duplicate</div>}</Td>
          <Td><Badge value={c.processing_status} label={processingLabel[c.processing_status] ?? c.processing_status} />{c.resume_id ? <div className="text-[11px] text-stone">CV {c.resume_storage_status?.replace(/_/g, ' ')}</div> : <div className="text-[11px] text-stone">no CV</div>}</Td>
          <Td title={fmtDate(c.updated_at, true)}>{fmtDate(c.updated_at)}{c.application_count > 0 && <div className="text-[11px] text-stone">{c.application_count} application{c.application_count === 1 ? '' : 's'}</div>}</Td>
        </tr>
      ))}
    </Table>
  )
}

/** Sentence → validated filters. The translation is shown so the recruiter can see exactly what was searched and adjust it. */
function NaturalLanguageSearch({ result, onResult, onClear }: { result: NlSearchResult | null; onResult: (r: NlSearchResult) => void; onClear: () => void }) {
  const [text, setText] = useState(result?.original ?? '')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const submit = async (e: FormEvent) => {
    e.preventDefault(); if (text.trim().length < 2) return
    setBusy(true); setErr(null)
    try { onResult(await admin.talentTranslate(text.trim())) } catch (x) { setErr(x instanceof ApiError ? x.message : String(x)) } finally { setBusy(false) }
  }
  const compiled = result ? Object.entries(result.filters).filter(([k, v]) => !['page', 'limit'].includes(k) && v != null && v !== '' && !(Array.isArray(v) && !v.length)) : []
  return (
    <div className="rounded-xl border border-dashed border-line bg-white p-3">
      <form onSubmit={submit} className="flex flex-wrap items-center gap-2">
        <Sparkles aria-hidden className="size-4 text-orange" />
        <In aria-label="Describe who you are looking for" value={text} onChange={(e) => setText(e.target.value)} placeholder="Describe who you need, e.g. “payroll specialist in Dubai with 5+ years Workday, available within a month”" className="min-w-64 flex-1" />
        <Btn type="submit" variant="secondary" disabled={busy}>{busy ? 'Translating…' : 'Search by description'}</Btn>
        {result && <Btn type="button" variant="ghost" onClick={() => { onClear(); setText('') }}>Clear</Btn>}
      </form>
      {err && <div className="mt-2"><Alert>{err}</Alert></div>}
      {result && (
        <div className="mt-2 grid gap-1 text-xs text-stone">
          <div className="flex flex-wrap items-center gap-1.5">
            <span>Understood as</span>
            {compiled.length === 0 && <span className="text-ink">no specific filters</span>}
            {compiled.map(([k, v]) => <Chip key={k}>{labelFor(k)}: {Array.isArray(v) ? v.join(', ') : String(v)}</Chip>)}
            <span>· {result.source === 'ai' ? `translated by ${result.model ?? 'AI'}` : 'rule-based translation'} · filters are validated server-side; no AI-generated queries run</span>
            {result.semantic.length > 0 && <span>· {result.semantic.length} CVs ranked by meaning</span>}
          </div>
          {result.notes.length > 0 && <ul className="list-disc pl-5">{result.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>}
        </div>
      )}
    </div>
  )
}
