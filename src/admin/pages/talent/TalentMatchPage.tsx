import { Filter, Sparkles } from 'lucide-react'
import { useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { ApiError } from '../../../lib/api'
import { admin, candidateStatusLabels, type CandidateMatch, type MatchDimension, type TalentFilters } from '../../api'
import { useAdminAuth } from '../../auth'
import { Alert, Badge, Btn, Card, F, In, Score, Sel, useAsync } from '../../components/ui'
import { CandidateLink, Chip, fmtYears } from './talentShared'

/**
 * Match a job to the Talent Data Bank. Each candidate gets an overall score made of visible dimensions with the
 * evidence behind every one. Shortlisting is a recruiter action (status change + note), never automatic.
 */
export function TalentMatchPage() {
  const [params, setParams] = useSearchParams()
  const jobId = params.get('job') ?? ''
  const jobs = useAsync(() => admin.jobs({ limit: 100 }), [])
  const [pre, setPre] = useState<Partial<TalentFilters>>({})
  const [applied, setApplied] = useState<Partial<TalentFilters>>({})
  const result = useAsync(() => (jobId ? admin.talentJobMatches(jobId, applied, 50) : Promise.resolve(null)), [jobId, JSON.stringify(applied)])
  const { user } = useAdminAuth()
  const canManage = Boolean(user && ['super_admin', 'admin', 'recruiter'].includes(user.role))
  const [flash, setFlash] = useState<{ kind: 'success' | 'error'; text: string } | null>(null)
  const shortlist = async (m: CandidateMatch) => {
    if (!result.data) return
    try { await admin.talentSetStatus(m.candidate.id, 'shortlisted', `Shortlisted for ${result.data.job.title} (match ${m.overall}%)`); await admin.talentTag(m.candidate.id, `job:${result.data.job.slug}`.slice(0, 40)); setFlash({ kind: 'success', text: `${m.candidate.full_name} shortlisted for ${result.data.job.title}.` }); result.reload() } catch (e) { setFlash({ kind: 'error', text: e instanceof ApiError ? e.message : String(e) }) }
  }
  return (
    <div className="grid gap-4">
      <div>
        <h2 className="font-display text-2xl text-ink">Match to a job</h2>
        <p className="text-sm text-stone">Ranks data-bank candidates against a job description. Scores are explainable: required and preferred skills, experience, CV relevance, location and role title. Nothing is decided for you.</p>
      </div>
      {flash && <Alert kind={flash.kind}>{flash.text}</Alert>}
      <div className="flex flex-wrap items-end gap-3 rounded-xl border border-line bg-white p-3">
        <F label="Job" className="min-w-72 flex-1"><Sel value={jobId} onChange={(e) => { const n = new URLSearchParams(params); if (e.target.value) n.set('job', e.target.value); else n.delete('job'); setParams(n) }}><option value="">Choose a job…</option>{jobs.data?.items.map((j) => <option key={j.id} value={j.id}>{j.title} · {j.location} ({j.status})</option>)}</Sel></F>
        <F label="Narrow the pool: location"><In value={pre.location ?? ''} onChange={(e) => setPre((x) => ({ ...x, location: e.target.value || undefined }))} placeholder="any" /></F>
        <F label="Min years"><In type="number" min={0} step={0.5} value={pre.minExperience ?? ''} onChange={(e) => setPre((x) => ({ ...x, minExperience: e.target.value === '' ? undefined : Number(e.target.value) }))} placeholder="any" className="!w-24" /></F>
        <F label="Must have skill"><In value={pre.skills?.[0] ?? ''} onChange={(e) => setPre((x) => ({ ...x, skills: e.target.value ? [e.target.value] : undefined }))} placeholder="any" /></F>
        <Btn variant="secondary" onClick={() => setApplied(pre)}><Filter className="size-3.5" /> Apply</Btn>
      </div>
      {result.error && <Alert>{result.error}</Alert>}
      {jobId && !result.data && !result.error && <p className="text-sm text-stone">Scoring candidates…</p>}
      {result.data && (
        <>
          <div className="flex flex-wrap items-center gap-2 text-xs text-stone">
            <span><strong className="text-ink">{result.data.job.title}</strong> · {result.data.job.location}</span>
            <span>· required: {result.data.requirements.mandatorySkills.join(', ') || 'none stated'}</span>
            {result.data.requirements.preferredSkills.length > 0 && <span>· preferred: {result.data.requirements.preferredSkills.join(', ')}</span>}
            {result.data.requirements.minExperienceYears != null && <span>· {result.data.requirements.minExperienceYears}+ years</span>}
            <span>· {result.data.scanned} candidates scored</span>
            <span className="inline-flex items-center gap-1"><Sparkles className="size-3" /> CV relevance {result.data.semantic ? 'on' : 'off (no embedding model)'}</span>
            <Link className="underline" to={`/admin/jobs/${jobId}`}>Open job</Link>
          </div>
          <Card title={`${result.data.matches.length} ranked candidate${result.data.matches.length === 1 ? '' : 's'}`}>
            {result.data.matches.length === 0 && <p className="text-sm text-stone">No candidates in the pool. Widen the filters or import CVs.</p>}
            <ol className="grid gap-3">{result.data.matches.map((m) => <MatchRow key={m.candidate.id} m={m} canManage={canManage} onShortlist={() => shortlist(m)} />)}</ol>
          </Card>
        </>
      )}
    </div>
  )
}

function MatchRow({ m, canManage, onShortlist }: { m: CandidateMatch; canManage: boolean; onShortlist: () => void }) {
  const [open, setOpen] = useState(false)
  const c = m.candidate
  return (
    <li className="rounded-xl border border-line p-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <Score value={m.overall} status="completed" />
          <div>
            <CandidateLink id={c.id} name={c.full_name} reference={c.reference} />
            <div className="text-xs text-stone">{[c.current_designation, c.current_company].filter(Boolean).join(' · ') || '—'} · {fmtYears(c.total_experience_years)}{c.location ? ` · ${c.location}` : ''}{c.notice_period ? ` · ${c.notice_period.replace(/_/g, ' ')}` : ''}</div>
            <div className="mt-1 flex flex-wrap gap-1">{c.top_skills.map((s) => <span key={s} className="rounded-full bg-offwhite px-2 py-0.5 text-[11px] ring-1 ring-line">{s}</span>)}</div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge value={c.candidate_status} label={candidateStatusLabels[c.candidate_status]} />
          {m.applied && <Chip tone="form">applied · {m.applied.status}</Chip>}
          <Btn size="sm" variant="secondary" onClick={() => setOpen((v) => !v)} aria-expanded={open}>{open ? 'Hide evidence' : 'Why this score'}</Btn>
          {canManage && c.candidate_status !== 'shortlisted' && <Btn size="sm" onClick={onShortlist}>Shortlist</Btn>}
        </div>
      </div>
      <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">{m.dimensions.map((d) => <Dim key={d.key} d={d} />)}</div>
      {open && (
        <div className="mt-3 grid gap-2 border-t border-line pt-3 text-xs md:grid-cols-2">
          {m.dimensions.filter((d) => d.evidence.length).map((d) => (
            <div key={d.key}><div className="mb-1 font-semibold text-ink">{d.label}</div><ul className="grid gap-0.5">{d.evidence.map((e, i) => <li key={i} className="flex flex-wrap items-center gap-1"><Badge value={e.status} /><span className="text-ink">{e.requirement}</span>{e.evidence && <span className="text-stone">— {e.evidence}</span>}</li>)}</ul></div>
          ))}
        </div>
      )}
    </li>
  )
}

function Dim({ d }: { d: MatchDimension }) {
  return (
    <div className={`rounded-lg px-2 py-1.5 ${d.available ? 'bg-offwhite' : 'bg-white ring-1 ring-dashed ring-line'}`} title={d.available ? `weight ${Math.round(d.weight * 100)}%` : 'not assessable'}>
      <div className="text-[10px] uppercase tracking-wide text-stone">{d.label}</div>
      <div className="flex items-center gap-2"><span className={`text-sm font-semibold ${d.available ? 'text-ink' : 'text-mist'}`}>{d.available ? `${d.score}%` : 'n/a'}</span><div className="h-1 flex-1 rounded bg-line"><div className={`h-1 rounded ${d.score >= 70 ? 'bg-emerald-500' : d.score >= 40 ? 'bg-amber-400' : 'bg-stone-300'}`} style={{ width: `${d.available ? d.score : 0}%` }} /></div></div>
    </div>
  )
}
