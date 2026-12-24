import { AlertTriangle, Eye, FileText, RefreshCw, Sparkles } from 'lucide-react'
import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router'
import { ApiError } from '../../lib/api'
import { loadJobs } from '../../services/jobs'
import { cn } from '../../lib/cn'
import { admin, fmtBytes, fmtDate, type AdminJob, type AdminJobDetail, type JobDocument, type JobForm, type SemanticResult } from '../api'
import { ResumeViewer } from '../components/ResumeViewer'
import { Alert, Badge, Btn, Card, F, In, Modal, Score, Sel, Ta, Toggle, useAsync } from '../components/ui'
import { useFeature } from '../features'

const empty: JobForm = { title: '', location: '', country: 'India', category: '', employmentType: 'permanent', salaryRange: '', summary: '', description: '', closesAt: null, requiredSkills: [], preferredSkills: [], vacancies: 1, aiScreeningEnabled: true, education: [], certifications: [], languages: [], benefits: [], technologies: [], highlights: [], urgent: false, sourceDocumentPublic: false }

const num = (v: string | number | null | undefined) => (v == null || v === '' ? null : Number(v))
const toForm = (d: AdminJob): JobForm => ({
  title: d.title, location: d.location, country: d.country, category: d.category ?? '', employmentType: d.employment_type, salaryRange: d.salary_range ?? '', summary: d.summary ?? '', description: d.description, closesAt: d.closes_at, department: d.department ?? '', responsibilities: d.responsibilities ?? '',
  requiredSkills: d.required_skills ?? [], preferredSkills: d.preferred_skills ?? [], minExperienceYears: num(d.min_experience_years), vacancies: d.vacancies ?? 1, assignedRecruiterId: d.assigned_recruiter_id, scoringWeights: d.scoring_weights, aiScreeningEnabled: d.ai_screening_enabled ?? true,
  companyName: d.company_name ?? '', companyDescription: d.company_description ?? '', companyWebsite: d.company_website ?? '', companyLocation: d.company_location ?? '', workMode: d.work_mode ?? null,
  salaryMin: num(d.salary_min), salaryMax: num(d.salary_max), salaryCurrency: d.salary_currency ?? '', salaryPeriod: d.salary_period ?? null, salaryNotes: d.salary_notes ?? '', maxExperienceYears: num(d.max_experience_years),
  education: d.education ?? [], certifications: d.certifications ?? [], languages: d.languages ?? [], benefits: d.benefits ?? [], technologies: d.technologies ?? [], highlights: d.highlights ?? [], urgent: d.urgent ?? false, sourceDocumentPublic: d.source_document_public ?? false, clientId: d.client_id ?? null, projectId: d.project_id ?? null,
})

/** Extraction keys (dot paths from the server) → form fields they correspond to. */
const REVIEW_FIELD: Record<string, keyof JobForm> = {
  'job.title': 'title', 'company.name': 'companyName', 'job.location': 'location', 'job.country': 'country', 'job.employment_type': 'employmentType', 'job.work_mode': 'workMode', 'job.salary': 'salaryMin', 'job.experience': 'minExperienceYears',
  'job.description': 'description', 'job.summary': 'summary', 'job.required_skills': 'requiredSkills', 'job.education': 'education', 'job.category': 'category', 'job.department': 'department', 'job.vacancies': 'vacancies', 'job.application_deadline': 'closesAt', 'job.benefits': 'benefits', 'job.responsibilities': 'responsibilities', 'company.description': 'companyDescription', 'company.website': 'companyWebsite', 'company.location': 'companyLocation',
}
const FIELD_LABEL: Partial<Record<keyof JobForm, string>> = { title: 'Title', companyName: 'Company name', location: 'Location', country: 'Country', employmentType: 'Employment type', workMode: 'Work mode', salaryMin: 'Salary', minExperienceYears: 'Experience', description: 'Description', summary: 'Summary', requiredSkills: 'Required skills', education: 'Education', category: 'Category', department: 'Department', vacancies: 'Vacancies', closesAt: 'Application deadline', benefits: 'Benefits', responsibilities: 'Responsibilities', companyDescription: 'Company description', companyWebsite: 'Company website', companyLocation: 'Company location' }

export function JobEditorPage() {
  const { id } = useParams()
  const isNew = !id || id === 'new'
  const navigate = useNavigate()
  const { data, loading, reload } = useAsync(async () => (isNew ? null : admin.job(id!)), [id])
  if (!isNew && loading && !data) return <p className="text-sm text-stone">Loading…</p>
  const initial: JobForm = data ? toForm(data) : empty
  return <JobEditor key={`${data?.id ?? 'new'}-${data?.updated_at ?? ''}`} initial={initial} job={data} onSaved={(j) => { if (isNew) navigate(`/admin/jobs/${j.id}`, { replace: true }); else reload() }} reload={reload} />
}

const splitComma = (v: string) => v.split(',').map((x) => x.trim()).filter(Boolean)
const splitLines = (v: string) => v.split('\n').map((x) => x.trim()).filter(Boolean)
const processing = (d?: JobDocument | null) => Boolean(d && ['queued', 'extracting_text', 'analyzing', 'structuring'].includes(d.extraction_status))

function JobEditor({ initial, job, onSaved, reload }: { initial: JobForm; job: AdminJobDetail | null; onSaved: (j: AdminJob) => void; reload: () => void }) {
  const [params] = useSearchParams()
  const [f, setF] = useState<JobForm>(initial)
  const team = useAsync(() => admin.interviewers(), [])
  const clientsOn = useFeature('clients')
  const clientOpts = useAsync(() => (clientsOn ? admin.clientOptions() : Promise.resolve(null)), [clientsOn])
  const projectOpts = useAsync(() => (clientsOn ? admin.projectOptions().catch(() => null) : Promise.resolve(null)), [clientsOn])
  // the public job board's canonical category list (same source the Find a Job filter uses)
  const categoryList = useAsync(() => loadJobs({ page: 1, limit: 1 }), [])
  const categoryOptions = categoryList.data?.facets.categoryCounts.map((c) => c.category) ?? []
  const [msg, setMsg] = useState<{ kind: 'error' | 'success' | 'info'; text: ReactNode } | null>(params.get('review') && job?.source_document_id ? { kind: 'info', text: 'This draft was generated from the uploaded job description. Check the highlighted fields, then save it as a draft or publish it.' } : null)
  const [busy, setBusy] = useState(false)
  const [viewDoc, setViewDoc] = useState<JobDocument | null>(null)
  const [confirmApply, setConfirmApply] = useState(false)
  const [similar, setSimilar] = useState<{ loading: boolean; data: SemanticResult | null; error: string | null }>({ loading: false, data: null, error: null })
  const findSimilar = async () => { if (!job) return; setSimilar({ loading: true, data: null, error: null }); try { setSimilar({ loading: false, data: await admin.similarCandidates(job.id, 10), error: null }) } catch (e) { setSimilar({ loading: false, data: null, error: (e as ApiError).message }) } }
  const doc = job?.documents.find((d) => d.id === job.source_document_id) ?? job?.documents[0] ?? null
  const review = new Set((doc?.needs_review ?? []).map((k) => REVIEW_FIELD[k]).filter(Boolean))
  const set = (k: keyof JobForm) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => setF((v) => ({ ...v, [k]: e.target.value }))
  const numSet = (k: keyof JobForm) => (e: React.ChangeEvent<HTMLInputElement>) => setF((v) => ({ ...v, [k]: e.target.value === '' ? null : Number(e.target.value) }))

  // keep polling while a re-run of the extraction is in progress
  useEffect(() => {
    if (!processing(doc)) return
    const t = setTimeout(reload, 2000)
    return () => clearTimeout(t)
  }, [doc, reload])

  const flag = (k: keyof JobForm) => (review.has(k) ? 'ring-2 ring-amber-400 border-amber-400' : undefined)
  const tag = (k: keyof JobForm) => (review.has(k) ? <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800">Needs review</span> : undefined)

  const save = async (e: FormEvent, publishAfter = false) => {
    e.preventDefault()
    setBusy(true)
    setMsg(null)
    try {
      const body: JobForm = {
        ...f, category: f.category || null, salaryRange: f.salaryRange || null, summary: f.summary || null, closesAt: f.closesAt ? new Date(f.closesAt).toISOString() : null, department: f.department || null, responsibilities: f.responsibilities || null,
        minExperienceYears: f.minExperienceYears == null || Number.isNaN(f.minExperienceYears) ? null : Number(f.minExperienceYears), maxExperienceYears: f.maxExperienceYears == null || Number.isNaN(f.maxExperienceYears) ? null : Number(f.maxExperienceYears), assignedRecruiterId: f.assignedRecruiterId || null, scoringWeights: f.scoringWeights ?? null,
        companyName: f.companyName || null, companyDescription: f.companyDescription || null, companyWebsite: f.companyWebsite || null, companyLocation: f.companyLocation || null, workMode: f.workMode || null,
        salaryMin: f.salaryMin == null || Number.isNaN(f.salaryMin) ? null : Number(f.salaryMin), salaryMax: f.salaryMax == null || Number.isNaN(f.salaryMax) ? null : Number(f.salaryMax), salaryCurrency: f.salaryCurrency || null, salaryPeriod: f.salaryPeriod || null, salaryNotes: f.salaryNotes || null,
      }
      let saved = job ? await admin.updateJob(job.id, body) : await admin.createJob(body)
      if (publishAfter && saved.status !== 'published') saved = await admin.setJobStatus(saved.id, 'published')
      setMsg({ kind: 'success', text: publishAfter ? <>Saved and published. It is live on <a href={`/find-a-job/${saved.slug}`} target="_blank" rel="noreferrer" className="underline">Find a Job</a>.</> : 'Saved.' })
      onSaved(saved)
    } catch (err) {
      const e = err as ApiError
      setMsg({ kind: 'error', text: e.details && Array.isArray(e.details) ? (e.details as { path: string; message: string }[]).map((d) => `${d.path}: ${d.message}`).join('; ') : e.message })
    } finally {
      setBusy(false)
    }
  }
  const rerun = async () => {
    if (!doc) return
    setBusy(true)
    try { await admin.retryExtraction(doc.id); setMsg({ kind: 'info', text: 'Extraction re-queued. The job itself is not changed until you apply the result.' }); reload() } catch (e) { setMsg({ kind: 'error', text: (e as ApiError).message }) } finally { setBusy(false) }
  }
  const apply = async () => {
    if (!doc) return
    setConfirmApply(false)
    setBusy(true)
    try { await admin.applyExtraction(doc.id); setMsg({ kind: 'success', text: 'Extraction applied to this draft.' }); reload() } catch (e) { setMsg({ kind: 'error', text: (e as ApiError).message }) } finally { setBusy(false) }
  }
  const applySuggestion = (field: string, value: string) => {
    const k = REVIEW_FIELD[field] ?? (field.replace(/^job\./, '') as keyof JobForm)
    setF((v) => {
      if (k === 'highlights' || k === 'requiredSkills' || k === 'preferredSkills' || k === 'benefits' || k === 'education' || k === 'technologies' || k === 'languages' || k === 'certifications') return { ...v, [k]: Array.from(new Set([...(v[k] as string[]), value])) }
      if (k in v) return { ...v, [k]: value }
      return v
    })
  }

  return (
    <form onSubmit={save} className="grid gap-4 lg:grid-cols-3">
      <div className="grid gap-4 lg:col-span-2">
        {msg && <Alert kind={msg.kind}>{msg.text}</Alert>}
        {doc && (
          <Card title={<span className="inline-flex items-center gap-2"><Sparkles className="size-4 text-orange" aria-hidden="true" /> AI extraction from uploaded JD</span>} action={<Badge value={doc.extraction_status} label={doc.extraction_status.replace(/_/g, ' ')} />}>
            <div className="grid gap-3 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button type="button" onClick={() => setViewDoc(doc)} className="inline-flex items-center gap-2 font-semibold text-ink hover:underline"><FileText className="size-4 text-stone" aria-hidden="true" />{doc.original_filename}<span className="text-xs font-normal text-stone">{fmtBytes(doc.size_bytes)} · uploaded {fmtDate(doc.created_at, true)}</span></button>
                <div className="flex flex-wrap gap-1">
                  <Btn type="button" size="sm" variant="secondary" onClick={() => setViewDoc(doc)}><Eye className="size-3.5" aria-hidden="true" /> View original JD</Btn>
                  <Btn type="button" size="sm" variant="secondary" disabled={busy || processing(doc)} onClick={rerun}><RefreshCw className={cn('size-3.5', processing(doc) && 'animate-spin')} aria-hidden="true" /> Re-run extraction</Btn>
                  {doc.extraction_status === 'completed' && <Btn type="button" size="sm" variant="secondary" disabled={busy || job?.status === 'published'} title={job?.status === 'published' ? 'Unpublish first — a live job is never changed by an extraction' : undefined} onClick={() => setConfirmApply(true)}>Apply extraction to this draft</Btn>}
                </div>
              </div>
              <p className="text-xs text-stone">
                {doc.extraction_status === 'completed' ? <>Extracted by <strong>{doc.extraction_provider === 'heuristic' ? 'rule-based extractor (no model configured)' : `${doc.extraction_provider}${doc.extraction_model ? ` · ${doc.extraction_model}` : ''}`}</strong>{doc.input_tokens ? ` · ${doc.input_tokens} in / ${doc.output_tokens ?? 0} out tokens` : ''} · {fmtDate(doc.completed_at, true)}. Facts come from the document; anything the model inferred is listed under suggestions and is never applied automatically.</> : processing(doc) ? 'Extraction is running in the background…' : doc.error}
              </p>
              {doc.ai_error && <Alert kind="info"><AlertTriangle className="mr-1 inline size-3.5" aria-hidden="true" />{doc.ai_error}</Alert>}
              {doc.extraction_status === 'failed' && doc.error && <Alert>{doc.error}</Alert>}
              {doc.needs_review.length > 0 && job?.status === 'draft' && (
                <div>
                  <p className="text-xs font-semibold text-ink">Needs review before publishing</p>
                  <ul className="mt-1 flex flex-wrap gap-1">
                    {doc.needs_review.map((k) => { const fk = REVIEW_FIELD[k]; return <li key={k}><button type="button" onClick={() => document.querySelector<HTMLElement>(`[data-field="${fk ?? k}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })} className="rounded-full bg-amber-100 px-2.5 py-1 text-xs font-semibold text-amber-800 hover:bg-amber-200">{fk ? FIELD_LABEL[fk] ?? fk : k}</button></li> })}
                  </ul>
                </div>
              )}
              {(doc.extraction_result?.suggestions.length ?? 0) > 0 && (
                <div>
                  <p className="text-xs font-semibold text-ink">AI suggestions (not stated in the document)</p>
                  <ul className="mt-1 grid gap-1">
                    {doc.extraction_result!.suggestions.map((s, i) => (
                      <li key={i} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-offwhite px-3 py-1.5 text-xs"><span><strong>{FIELD_LABEL[REVIEW_FIELD[s.field]] ?? s.field}:</strong> {s.value} <span className="text-stone">— {s.reason}</span></span><Btn type="button" size="sm" variant="secondary" onClick={() => applySuggestion(s.field, s.value)}>Use</Btn></li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          </Card>
        )}
        <Card title={job ? `Edit: ${job.title}` : 'New job'}>
          <div className="grid gap-3">
            <F label="Title" tag={tag('title')}><In required value={f.title} onChange={set('title')} className={flag('title')} data-field="title" /></F>
            <div className="grid gap-3 sm:grid-cols-2">
              <F label="Location (city)" tag={tag('location')}><In required value={f.location} onChange={set('location')} className={flag('location')} data-field="location" /></F>
              <F label="Country" tag={tag('country')}><In required value={f.country} onChange={set('country')} className={flag('country')} data-field="country" /></F>
              <F label="Category" hint="Public filter on Find a Job; pick one of the site's sectors (free text is kept)" tag={tag('category')}><In list="job-category-options" value={f.category ?? ''} onChange={set('category')} className={flag('category')} data-field="category" /><datalist id="job-category-options">{categoryOptions.map((c) => <option key={c} value={c} />)}</datalist></F>
              <F label="Department" tag={tag('department')}><In value={f.department ?? ''} onChange={set('department')} className={flag('department')} data-field="department" /></F>
              <F label="Employment type" tag={tag('employmentType')}><Sel value={f.employmentType} onChange={set('employmentType')} className={flag('employmentType')} data-field="employmentType"><option value="permanent">Full-time / Permanent</option><option value="part_time">Part-time</option><option value="contract">Contract</option><option value="interim">Interim</option><option value="internship">Internship</option><option value="executive">Executive search</option></Sel></F>
              <F label="Work mode" tag={tag('workMode')}><Sel value={f.workMode ?? ''} onChange={(e) => setF((v) => ({ ...v, workMode: (e.target.value || null) as JobForm['workMode'] }))} className={flag('workMode')} data-field="workMode"><option value="">Not specified</option><option value="on_site">Work from office</option><option value="hybrid">Hybrid</option><option value="remote">Remote</option></Sel></F>
              <F label="Vacancies" tag={tag('vacancies')}><In type="number" min={1} max={999} value={f.vacancies} onChange={(e) => setF((v) => ({ ...v, vacancies: Number(e.target.value) || 1 }))} data-field="vacancies" /></F>
              <F label="Applications close" hint="Optional" tag={tag('closesAt')}><In type="date" value={f.closesAt ? f.closesAt.slice(0, 10) : ''} onChange={set('closesAt')} className={flag('closesAt')} data-field="closesAt" /></F>
            </div>
            <F label="Summary" hint="One or two sentences shown at the top of the listing" tag={tag('summary')}><Ta rows={2} value={f.summary ?? ''} onChange={set('summary')} className={flag('summary')} data-field="summary" /></F>
            <F label="Description" hint="Plain text. Headings on their own line, bullets starting with '-'. Blank lines create paragraphs." tag={tag('description')}><Ta rows={12} value={f.description} onChange={set('description')} className={flag('description')} data-field="description" /></F>
            <F label="Responsibilities" hint="Optional; one per line. Shown publicly and used for screening." tag={tag('responsibilities')}><Ta rows={5} value={f.responsibilities ?? ''} onChange={set('responsibilities')} className={flag('responsibilities')} data-field="responsibilities" /></F>
            <div className="grid gap-3 sm:grid-cols-2">
              <F label="Highlights" hint="Comma-separated, only when confirmed: Urgently hiring, Immediate joining, Remote opportunity, Multiple openings"><In value={f.highlights.join(', ')} onChange={(e) => setF((v) => ({ ...v, highlights: splitComma(e.target.value) }))} /></F>
              <label className="flex items-center gap-2 self-end pb-2 text-sm"><input type="checkbox" checked={f.urgent} onChange={(e) => setF((v) => ({ ...v, urgent: e.target.checked }))} className="size-4 accent-ink" /> Urgently hiring</label>
            </div>
          </div>
        </Card>
        <Card title="Company">
          <div className="grid gap-3 sm:grid-cols-2">
            <F label="Company name" hint="Leave blank for a confidential search" tag={tag('companyName')}><In value={f.companyName ?? ''} onChange={set('companyName')} className={flag('companyName')} data-field="companyName" /></F>
            <F label="Company location" tag={tag('companyLocation')}><In value={f.companyLocation ?? ''} onChange={set('companyLocation')} className={flag('companyLocation')} data-field="companyLocation" /></F>
            <F label="Website" tag={tag('companyWebsite')}><In value={f.companyWebsite ?? ''} onChange={set('companyWebsite')} placeholder="https://" className={flag('companyWebsite')} data-field="companyWebsite" /></F>
            <F label="About the company" className="sm:col-span-2" hint="Shown under the About Company tab" tag={tag('companyDescription')}><Ta rows={4} value={f.companyDescription ?? ''} onChange={set('companyDescription')} className={flag('companyDescription')} data-field="companyDescription" /></F>
          </div>
        </Card>
        <Card title="Compensation">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <F label="Minimum" tag={tag('salaryMin')}><In type="number" min={0} step="any" value={f.salaryMin ?? ''} onChange={numSet('salaryMin')} className={flag('salaryMin')} data-field="salaryMin" /></F>
            <F label="Maximum"><In type="number" min={0} step="any" value={f.salaryMax ?? ''} onChange={numSet('salaryMax')} /></F>
            <F label="Currency" hint="ISO code, e.g. INR, AED, SAR"><In value={f.salaryCurrency ?? ''} onChange={(e) => setF((v) => ({ ...v, salaryCurrency: e.target.value.toUpperCase().slice(0, 10) }))} maxLength={10} /></F>
            <F label="Frequency"><Sel value={f.salaryPeriod ?? ''} onChange={(e) => setF((v) => ({ ...v, salaryPeriod: (e.target.value || null) as JobForm['salaryPeriod'] }))}><option value="">Not specified</option><option value="monthly">Per month</option><option value="yearly">Per year</option><option value="hourly">Per hour</option><option value="daily">Per day</option><option value="weekly">Per week</option></Sel></F>
            <F label="Display override" className="sm:col-span-2" hint="Optional. Shown instead of the structured salary, e.g. “Competitive”"><In value={f.salaryRange ?? ''} onChange={set('salaryRange')} /></F>
            <F label="Incentives / earning potential" className="sm:col-span-2" hint="Only what the client states"><In value={f.salaryNotes ?? ''} onChange={set('salaryNotes')} /></F>
          </div>
        </Card>
        <Card title="Requirements & screening">
          <div className="grid gap-3 sm:grid-cols-2">
            <F label="Mandatory skills" hint="Comma-separated. Drive 40% of the match score by default." tag={tag('requiredSkills')}><In value={f.requiredSkills.join(', ')} onChange={(e) => setF((v) => ({ ...v, requiredSkills: splitComma(e.target.value) }))} placeholder="e.g. Node.js, PostgreSQL" className={flag('requiredSkills')} data-field="requiredSkills" /></F>
            <F label="Preferred skills" hint="Comma-separated. Nice to have."><In value={f.preferredSkills.join(', ')} onChange={(e) => setF((v) => ({ ...v, preferredSkills: splitComma(e.target.value) }))} /></F>
            <F label="Technologies" hint="Comma-separated"><In value={f.technologies.join(', ')} onChange={(e) => setF((v) => ({ ...v, technologies: splitComma(e.target.value) }))} /></F>
            <F label="Languages" hint="Comma-separated"><In value={f.languages.join(', ')} onChange={(e) => setF((v) => ({ ...v, languages: splitComma(e.target.value) }))} /></F>
            <F label="Minimum experience (years)" tag={tag('minExperienceYears')}><In type="number" min={0} max={50} step={0.5} value={f.minExperienceYears ?? ''} onChange={numSet('minExperienceYears')} className={flag('minExperienceYears')} data-field="minExperienceYears" /></F>
            <F label="Maximum experience (years)" hint="Optional"><In type="number" min={0} max={50} step={0.5} value={f.maxExperienceYears ?? ''} onChange={numSet('maxExperienceYears')} /></F>
            <F label="Education" hint="One per line" tag={tag('education')}><Ta rows={3} value={f.education.join('\n')} onChange={(e) => setF((v) => ({ ...v, education: splitLines(e.target.value) }))} className={flag('education')} data-field="education" /></F>
            <F label="Certifications" hint="Comma-separated"><In value={f.certifications.join(', ')} onChange={(e) => setF((v) => ({ ...v, certifications: splitComma(e.target.value) }))} /></F>
            <F label="Benefits" hint="One per line" className="sm:col-span-2" tag={tag('benefits')}><Ta rows={3} value={f.benefits.join('\n')} onChange={(e) => setF((v) => ({ ...v, benefits: splitLines(e.target.value) }))} className={flag('benefits')} data-field="benefits" /></F>
            <F label="Assigned recruiter" hint="Receives review notifications for this job"><Sel value={f.assignedRecruiterId ?? ''} onChange={set('assignedRecruiterId')}><option value="">Unassigned</option>{(team.data ?? []).filter((t) => t.role !== 'interviewer').map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</Sel></F>
            {clientsOn && <F label="Client" hint="Requirement raised for"><Sel value={f.clientId ?? ''} onChange={set('clientId')}><option value="">Internal / none</option>{(clientOpts.data?.items ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Sel></F>}
            {clientsOn && <F label="Project"><Sel value={f.projectId ?? ''} onChange={set('projectId')}><option value="">None</option>{(projectOpts.data?.items ?? []).filter((p) => !f.clientId || p.client_id === f.clientId).map((p) => <option key={p.id} value={p.id}>{p.reference} · {p.name}</option>)}</Sel></F>}
            <label className="flex items-center gap-2 self-end pb-2 text-sm"><input type="checkbox" checked={f.aiScreeningEnabled} onChange={(e) => setF((v) => ({ ...v, aiScreeningEnabled: e.target.checked }))} className="size-4 accent-ink" /> Screen applications for this job automatically</label>
          </div>
        </Card>
      </div>
      <div className="grid gap-4 self-start lg:sticky lg:top-20">
        <Card title="Publish">
          <p className="text-sm text-stone">Status: {job ? <Badge value={job.status} /> : <Badge value="draft" />}</p>
          {job?.status === 'draft' && review.size > 0 && <p className="mt-2 text-xs text-amber-800">{review.size} highlighted field(s) still need a check. You can publish anyway; the public page shows only the fields that have values.</p>}
          <div className="mt-3 grid gap-2">
            <Btn type="submit" disabled={busy}>{job ? 'Save changes' : 'Save as draft'}</Btn>
            {(!job || job.status !== 'published') && <Btn type="button" variant="secondary" disabled={busy} onClick={(e) => save(e as unknown as FormEvent, true)}>Save and publish</Btn>}
            {job && <Link to={`/admin/jobs/${job.id}/preview`} className="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg border border-line text-sm font-semibold text-ink hover:border-ink"><Eye className="size-4" aria-hidden="true" /> Preview public page</Link>}
            {job?.status === 'published' && <a href={`/find-a-job/${job.slug}`} target="_blank" rel="noreferrer" className="text-center text-xs underline">Open live page</a>}
            <Link to="/admin/jobs" className="text-center text-xs text-stone underline">Back to jobs</Link>
          </div>
        </Card>
        {doc && (
          <Card title="Original document">
            <Toggle checked={f.sourceDocumentPublic} onChange={(v) => setF((x) => ({ ...x, sourceDocumentPublic: v }))} label="Offer the original JD on the public page" hint="Off by default: the uploaded file stays private to the team. Save to apply." />
          </Card>
        )}
        {job && (
          <Card title="Similar candidates" action={<Btn type="button" size="sm" variant="secondary" disabled={similar.loading} onClick={findSimilar}>{similar.loading ? 'Searching…' : 'Find matches'}</Btn>}>
            <p className="text-xs text-stone">Ranks every indexed CV by semantic similarity with this job (embedding model). Suggestions for sourcing — not a screening decision.</p>
            {similar.error && <Alert>{similar.error}</Alert>}
            {similar.data && (similar.data.items.length ? (
              <ul className="mt-2 divide-y divide-line text-sm">
                {similar.data.items.map((c) => (
                  <li key={c.candidate_id} className="flex items-center justify-between gap-2 py-1.5"><span className="min-w-0"><Link to={`/admin/candidates/${c.candidate_id}`} className="font-semibold hover:underline">{c.full_name}</Link>{c.applied && <span className="ml-1 text-xs text-emerald-700">applied</span>}<span className="block truncate text-xs text-stone">{c.headline ?? c.email}</span></span><Score value={c.score} size="sm" /></li>
                ))}
              </ul>
            ) : <p className="mt-2 text-xs text-stone">No indexed CVs yet ({similar.data.indexed} indexed). Index CVs from Integrations → Semantic matching.</p>)}
          </Card>
        )}
        {job && (
          <Card title="Details">
            <dl className="grid gap-1 text-xs text-stone">
              <div><dt className="inline font-semibold text-ink">Slug: </dt><dd className="inline">{job.slug}</dd></div>
              <div><dt className="inline font-semibold text-ink">Created: </dt><dd className="inline">{fmtDate(job.created_at, true)}</dd></div>
              <div><dt className="inline font-semibold text-ink">Updated: </dt><dd className="inline">{fmtDate(job.updated_at, true)}</dd></div>
              <div><dt className="inline font-semibold text-ink">Published: </dt><dd className="inline">{fmtDate(job.published_at, true)}</dd></div>
              {job.reviewed_at && <div><dt className="inline font-semibold text-ink">Approved: </dt><dd className="inline">{fmtDate(job.reviewed_at, true)}</dd></div>}
              <div><dt className="inline font-semibold text-ink">Applications: </dt><dd className="inline"><Link to={`/admin/applications?jobId=${job.id}`} className="underline">{job.application_count ?? 'view'}</Link></dd></div>
            </dl>
          </Card>
        )}
      </div>
      <ResumeViewer resume={viewDoc} onClose={() => setViewDoc(null)} previewUrl={viewDoc ? admin.jobDocumentFileUrl(viewDoc.id) : undefined} downloadUrl={viewDoc ? admin.jobDocumentFileUrl(viewDoc.id) : undefined} />
      <Modal open={confirmApply} onClose={() => setConfirmApply(false)} title="Apply extraction to this draft?">
        <p className="text-sm">This replaces the job's content fields with the latest extraction from <strong>{doc?.original_filename}</strong>. Your recruiter assignment, scoring settings and the document-visibility toggle are kept. Unsaved edits in the form will be lost.</p>
        <div className="mt-4 flex justify-end gap-2"><Btn variant="secondary" onClick={() => setConfirmApply(false)}>Cancel</Btn><Btn onClick={apply}>Apply</Btn></div>
      </Modal>
    </form>
  )
}
