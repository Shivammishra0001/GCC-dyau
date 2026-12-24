import { ArrowLeft, CheckCircle2, Download, ExternalLink, Eye, FileText, Pencil, RefreshCw, ShieldCheck, Tag, Trash2, X } from 'lucide-react'
import { useState, type FormEvent, type ReactNode } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { ApiError } from '../../../lib/api'
import { admin, candidateStatusLabels, candidateStatuses, fmtBytes, fmtDate, type CandidateStatus, type TalentManualUpdate, type TalentProfile, type CandidateAiSummary } from '../../api'
import { useAdminAuth } from '../../auth'
import { ResumeViewer } from '../../components/ResumeViewer'
import { AiSummaryCard, AttributionCard } from '../../components/attribution/AttributionCard'
import { Alert, Badge, Btn, Card, F, In, Modal, Score, Sel, Ta, Table, Td, useAsync, useAutoReload } from '../../components/ui'
import { useFeature } from '../../features'
import { Chip, fmtYears, processingLabel, stageLabel, StageDots } from './talentShared'

/**
 * Candidate profile — one master record. Every field shows where its value came from (form / AI / heuristic / manual)
 * and whether a recruiter has verified it; AI never overwrites a verified or manually entered value.
 */
export function TalentCandidateDetailPage() {
  const { id = '' } = useParams()
  const { user } = useAdminAuth()
  const canManage = Boolean(user && ['super_admin', 'admin', 'recruiter'].includes(user.role))
  const canDelete = Boolean(user && ['super_admin', 'admin'].includes(user.role))
  const { data, error, reload } = useAsync(() => admin.talentCandidate(id), [id])
  const attribution = useFeature('attribution')
  const filterOptions = useAsync(() => (attribution ? admin.talentFilterOptions() : Promise.resolve(null)), [attribution])
  const busy = data ? ['queued', 'processing'].includes(data.candidate.processing_status) || data.resumes.some((r) => r.storage_status === 'staged') : false
  useAutoReload(reload, busy, 6_000)
  const [flash, setFlash] = useState<{ kind: 'success' | 'error'; text: string } | null>(null)
  const act = async (fn: () => Promise<unknown>, ok: string) => {
    try { await fn(); setFlash({ kind: 'success', text: ok }); reload() } catch (e) { setFlash({ kind: 'error', text: e instanceof ApiError ? e.message : String(e) }) }
  }
  if (error) return <div className="grid gap-3"><Back /><Alert>{error}</Alert></div>
  if (!data) return <div className="grid gap-3"><Back /><p className="text-sm text-stone">Loading…</p></div>
  const c = data.candidate
  return (
    <div className="grid gap-4">
      <Back />
      {flash && <Alert kind={flash.kind}>{flash.text}</Alert>}
      {c.merged_into && <Alert kind="info">This record was merged into <Link className="underline" to={`/admin/talent/candidates/${c.merged_into}`}>{c.merged_into_name ?? 'another candidate'}</Link>. It is kept for audit only.</Alert>}
      <Header p={data} canManage={canManage} canDelete={canDelete} onAct={act} />
      <div className="grid gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div className="grid gap-4">
          <ProfileCard p={data} canManage={canManage} onAct={act} onSaved={reload} />
          <SkillsCard p={data} />
          <ExperienceCard p={data} />
          <div className="grid gap-4 md:grid-cols-2"><EducationCard p={data} /><CertificationsCard p={data} /></div>
          <ResumesCard p={data} />
          <ApplicationsCard p={data} />
          <JobMatchesCard p={data} />
        </div>
        <div className="grid gap-4 self-start">
          {attribution && <AttributionCard candidateId={c.id} recruiters={filterOptions.data?.recruiters ?? []} canManage={canManage} />}
          {attribution && <AiSummaryCard candidateId={c.id} initial={(c.ai_summary as CandidateAiSummary | null) ?? null} canManage={canManage} />}
          <PipelineCard p={data} canManage={canManage} onAct={act} />
          <NotesCard p={data} canManage={canManage} onAct={act} />
          <TagsPoolsCard p={data} canManage={canManage} onAct={act} />
          <DuplicatesCard p={data} />
          <HistoryCard p={data} />
          <ConsentCard p={data} />
        </div>
      </div>
    </div>
  )
}

const Back = () => <Link to="/admin/talent/candidates" className="inline-flex items-center gap-1 text-xs text-stone hover:text-ink"><ArrowLeft className="size-3.5" /> Talent Search</Link>
type Act = (fn: () => Promise<unknown>, ok: string) => Promise<void>

function Header({ p, canManage, canDelete, onAct }: { p: TalentProfile; canManage: boolean; canDelete: boolean; onAct: Act }) {
  const c = p.candidate
  const [status, setStatus] = useState<CandidateStatus>(c.candidate_status)
  const [note, setNote] = useState('')
  const [open, setOpen] = useState(false)
  const [del, setDel] = useState(false)
  const [reason, setReason] = useState('')
  const [delErr, setDelErr] = useState<string | null>(null)
  const navigate = useNavigate()
  const confirmDelete = async (e: FormEvent) => {
    e.preventDefault(); setDelErr(null)
    try { await admin.talentDeleteCandidate(c.id, reason.trim()); navigate('/admin/talent/candidates?deleted=1') } catch (x) { setDelErr(x instanceof ApiError ? x.message : String(x)) }
  }
  const change = (e: FormEvent) => { e.preventDefault(); onAct(() => admin.talentSetStatus(c.id, status, note || undefined), `Status changed to ${candidateStatusLabels[status]}.`); setOpen(false); setNote('') }
  return (
    <div className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-line bg-white p-4">
      <div>
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="font-display text-2xl text-ink">{c.full_name}</h2>
          {c.reference && <span className="font-mono text-xs text-stone">{c.reference}</span>}
          <Badge value={c.candidate_status} label={candidateStatusLabels[c.candidate_status]} />
          <Badge value={c.processing_status} label={processingLabel[c.processing_status] ?? c.processing_status} />
        </div>
        <p className="mt-1 text-sm text-stone">{[c.current_designation, c.current_company].filter(Boolean).join(' · ') || 'No current role recorded'}{c.total_experience_years ? ` · ${fmtYears(c.total_experience_years)}` : ''}{c.location ? ` · ${c.location}` : ''}</p>
        <p className="mt-1 text-xs text-stone"><a className="underline" href={`mailto:${c.email}`}>{c.email}</a>{c.phone ? ` · ${c.phone}` : ''}{c.linkedin ? <> · <a className="underline" href={c.linkedin} target="_blank" rel="noreferrer">LinkedIn</a></> : ''} · Source: {c.source?.replace(/_/g, ' ') ?? '—'} · Added {fmtDate(c.created_at)}{c.recruiter_name ? ` · Recruiter: ${c.recruiter_name}` : ''}</p>
      </div>
      {canManage && (
        <div className="flex flex-wrap gap-2">
          <Btn size="sm" variant="secondary" onClick={() => setOpen(true)}>Change status</Btn>
          <Btn size="sm" variant="secondary" disabled={!p.resumes.length} title={p.resumes.length ? 'Run the processing pipeline again on the current CV' : 'No CV on file'} onClick={() => onAct(() => admin.talentReprocess(c.id), 'Reprocessing queued. Verified and manual fields are kept.')}><RefreshCw className="size-3.5" /> Reprocess CV</Btn>
          {canDelete && <Btn size="sm" variant="danger" onClick={() => setDel(true)}><Trash2 className="size-3.5" /> Delete</Btn>}
        </div>
      )}
      <Modal open={del} onClose={() => setDel(false)} title="Permanently delete this candidate">
        <form onSubmit={confirmDelete} className="grid gap-3 text-sm">
          {delErr && <Alert>{delErr}</Alert>}
          <p className="text-stone">This removes <strong className="text-ink">{c.full_name}</strong> ({c.reference}) from the database together with {p.resumes.length} CV file{p.resumes.length === 1 ? '' : 's'} in storage (Google Drive files are deleted, not trashed), the search index and all applications, notes and history. An audit entry is kept without personal data. This cannot be undone.</p>
          <F label="Reason (recorded in the audit log)"><Ta required minLength={5} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Candidate requested erasure on 23 Dec 2026 by email" /></F>
          <div className="flex justify-end gap-2"><Btn type="button" variant="secondary" onClick={() => setDel(false)}>Cancel</Btn><Btn type="submit" variant="danger" disabled={reason.trim().length < 5}>Delete permanently</Btn></div>
        </form>
      </Modal>
      <Modal open={open} onClose={() => setOpen(false)} title="Change recruitment status">
        <form onSubmit={change} className="grid gap-3">
          <F label="New status"><Sel value={status} onChange={(e) => setStatus(e.target.value as CandidateStatus)}>{candidateStatuses.map((s) => <option key={s} value={s}>{candidateStatusLabels[s]}</option>)}</Sel></F>
          <F label="Note (optional)"><Ta value={note} onChange={(e) => setNote(e.target.value)} placeholder="Why the status is changing" /></F>
          <p className="text-xs text-stone">This is the candidate's overall status in the data bank. Job-application statuses are tracked separately in the pipeline.</p>
          <div className="flex justify-end gap-2"><Btn type="button" variant="secondary" onClick={() => setOpen(false)}>Cancel</Btn><Btn type="submit">Save</Btn></div>
        </form>
      </Modal>
    </div>
  )
}

/** Field value + provenance badge + verified mark. */
function Field({ p, k, label, value, canManage, onAct }: { p: TalentProfile; k: string; label: string; value: ReactNode; canManage: boolean; onAct: Act }) {
  const conf = p.candidate.field_confidence?.[k]
  const verified = p.candidate.verified_fields?.[k]
  return (
    <div className="grid gap-0.5 border-b border-line py-2 last:border-0 sm:grid-cols-[10rem_1fr]">
      <dt className="text-xs font-semibold text-stone">{label}</dt>
      <dd className="flex flex-wrap items-center gap-2 text-sm text-ink">
        <span className={value == null || value === '' || value === '—' ? 'text-mist' : ''}>{value ?? '—'}</span>
        {conf && <Badge value={conf.source} label={conf.source === 'ai' ? `AI · ${conf.level}` : conf.source} />}
        {verified && <span className="inline-flex items-center gap-1 text-[11px] text-emerald-700" title={`Verified ${fmtDate(verified.at, true)}`}><ShieldCheck className="size-3.5" /> verified{canManage && <button type="button" className="ml-1 underline" onClick={() => onAct(() => admin.talentUnverify(p.candidate.id, k), `${label} is no longer marked verified; AI may update it on the next reprocess.`)}>undo</button>}</span>}
      </dd>
    </div>
  )
}

function ProfileCard({ p, canManage, onAct, onSaved }: { p: TalentProfile; canManage: boolean; onAct: Act; onSaved: () => void }) {
  const c = p.candidate
  const [edit, setEdit] = useState(false)
  return (
    <Card title="Profile" action={canManage && <Btn size="sm" variant="secondary" onClick={() => setEdit(true)}><Pencil className="size-3.5" /> Edit</Btn>}>
      <dl>
        <Field p={p} k="headline" label="Headline" value={c.headline} canManage={canManage} onAct={onAct} />
        <Field p={p} k="current_designation" label="Current designation" value={c.current_designation} canManage={canManage} onAct={onAct} />
        <Field p={p} k="current_company" label="Current company" value={c.current_company} canManage={canManage} onAct={onAct} />
        <Field p={p} k="total_experience_years" label="Total experience" value={fmtYears(c.total_experience_years)} canManage={canManage} onAct={onAct} />
        <Field p={p} k="location" label="Location" value={[c.location, c.city && c.city !== c.location ? c.city : null, c.country].filter(Boolean).join(' · ') || null} canManage={canManage} onAct={onAct} />
        <Field p={p} k="preferred_location" label="Preferred location" value={c.preferred_location} canManage={canManage} onAct={onAct} />
        <Field p={p} k="notice_period" label="Notice period" value={c.notice_period} canManage={canManage} onAct={onAct} />
        <Field p={p} k="industries" label="Industries" value={c.industries?.length ? c.industries.join(', ') : null} canManage={canManage} onAct={onAct} />
        <Field p={p} k="languages" label="Languages" value={c.languages?.length ? c.languages.join(', ') : null} canManage={canManage} onAct={onAct} />
        <Field p={p} k="professional_summary" label="Summary" value={c.professional_summary ? <span className="whitespace-pre-wrap">{c.professional_summary}</span> : null} canManage={canManage} onAct={onAct} />
      </dl>
      {p.extraction && (
        <p className="mt-3 text-xs text-stone">
          Latest extraction: {p.extraction.structured_by ?? p.extraction.extractor}{p.extraction.model && p.extraction.model !== p.extraction.structured_by ? ` · ${p.extraction.model}` : ''}{p.extraction.extraction_version ? ` · v${p.extraction.extraction_version}` : ''} · {p.extraction.text_length.toLocaleString()} chars{p.extraction.ocr_used ? ' · OCR used' : ''} · {fmtDate(p.extraction.updated_at, true)}
          {p.embedding ? ` · semantic index ${p.embedding.model}` : ' · no semantic index'}
        </p>
      )}
      <EditModal p={p} open={edit} onClose={() => setEdit(false)} onSaved={() => { setEdit(false); onSaved() }} />
    </Card>
  )
}

function EditModal({ p, open, onClose, onSaved }: { p: TalentProfile; open: boolean; onClose: () => void; onSaved: () => void }) {
  const c = p.candidate
  const [d, setD] = useState<TalentManualUpdate>({})
  const [err, setErr] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const recruiters = useAsync(() => admin.talentFilterOptions(), [])
  const v = <K extends keyof TalentManualUpdate>(k: K) => (d[k] !== undefined ? d[k] : (c as Record<string, unknown>)[k]) as TalentManualUpdate[K]
  const str = (k: keyof TalentManualUpdate) => { const x = v(k); return x == null ? '' : Array.isArray(x) ? x.join(', ') : String(x) }
  const setStr = (k: keyof TalentManualUpdate, s: string) => setD((x) => ({ ...x, [k]: s.trim() === '' ? null : s }))
  const setList = (k: 'industries' | 'languages', s: string) => setD((x) => ({ ...x, [k]: s.split(',').map((t) => t.trim()).filter(Boolean) }))
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    const patch: TalentManualUpdate = { ...d }
    if (patch.full_name === null) delete patch.full_name
    if (patch.email === null) delete patch.email
    if (typeof patch.total_experience_years === 'string') patch.total_experience_years = patch.total_experience_years === '' ? null : Number(patch.total_experience_years)
    if (Object.keys(patch).length === 0) return onClose()
    setSaving(true); setErr(null)
    try { await admin.talentUpdateCandidate(c.id, patch); setD({}); onSaved() } catch (x) { setErr(x instanceof ApiError ? x.message : String(x)) } finally { setSaving(false) }
  }
  return (
    <Modal open={open} onClose={onClose} title="Edit candidate" wide>
      <form onSubmit={submit} className="grid gap-3 md:grid-cols-2">
        {err && <div className="md:col-span-2"><Alert>{err}</Alert></div>}
        <F label="Full name"><In required value={str('full_name')} onChange={(e) => setD((x) => ({ ...x, full_name: e.target.value }))} /></F>
        <F label="Email"><In required type="email" value={str('email')} onChange={(e) => setD((x) => ({ ...x, email: e.target.value }))} /></F>
        <F label="Phone"><In value={str('phone')} onChange={(e) => setStr('phone', e.target.value)} /></F>
        <F label="LinkedIn"><In value={str('linkedin')} onChange={(e) => setStr('linkedin', e.target.value)} /></F>
        <F label="Headline"><In value={str('headline')} onChange={(e) => setStr('headline', e.target.value)} /></F>
        <F label="Current designation"><In value={str('current_designation')} onChange={(e) => setStr('current_designation', e.target.value)} /></F>
        <F label="Current company"><In value={str('current_company')} onChange={(e) => setStr('current_company', e.target.value)} /></F>
        <F label="Total experience (years)"><In type="number" min={0} max={70} step={0.5} value={str('total_experience_years')} onChange={(e) => setD((x) => ({ ...x, total_experience_years: e.target.value === '' ? null : Number(e.target.value) }))} /></F>
        <F label="Location"><In value={str('location')} onChange={(e) => setStr('location', e.target.value)} /></F>
        <F label="City"><In value={str('city')} onChange={(e) => setStr('city', e.target.value)} /></F>
        <F label="Country"><In value={str('country')} onChange={(e) => setStr('country', e.target.value)} /></F>
        <F label="Preferred location"><In value={str('preferred_location')} onChange={(e) => setStr('preferred_location', e.target.value)} /></F>
        <F label="Notice period"><In value={str('notice_period')} onChange={(e) => setStr('notice_period', e.target.value)} placeholder="Immediate, 30 days…" /></F>
        <F label="Assigned recruiter"><Sel value={str('assigned_recruiter_id')} onChange={(e) => setD((x) => ({ ...x, assigned_recruiter_id: e.target.value || null }))}><option value="">Unassigned</option>{recruiters.data?.recruiters.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</Sel></F>
        <F label="Industries" hint="comma separated"><In value={str('industries')} onChange={(e) => setList('industries', e.target.value)} /></F>
        <F label="Languages" hint="comma separated"><In value={str('languages')} onChange={(e) => setList('languages', e.target.value)} /></F>
        <div className="md:col-span-2"><F label="Professional summary"><Ta value={str('professional_summary')} onChange={(e) => setStr('professional_summary', e.target.value)} /></F></div>
        <p className="text-xs text-stone md:col-span-2">Fields you change are marked <strong>verified</strong> and will not be overwritten by AI extraction. Every change is recorded in the field history.</p>
        <div className="flex justify-end gap-2 md:col-span-2"><Btn type="button" variant="secondary" onClick={onClose}>Cancel</Btn><Btn type="submit" disabled={saving}>{saving ? 'Saving…' : 'Save changes'}</Btn></div>
      </form>
    </Modal>
  )
}

function SkillsCard({ p }: { p: TalentProfile }) {
  const groups = ['technical', 'domain', 'tool', 'soft', 'language', 'certification', 'other']
  const by = (k: string) => p.skills.filter((s) => (s.kind ?? 'other') === k)
  return (
    <Card title={`Skills (${p.skills.length})`}>
      {p.skills.length === 0 && <p className="text-sm text-stone">No skills recorded yet.</p>}
      <div className="grid gap-2">
        {groups.map((g) => { const items = by(g); if (!items.length) return null; return (
          <div key={g} className="flex flex-wrap items-center gap-1.5">
            <span className="w-24 text-xs font-semibold capitalize text-stone">{g}</span>
            {items.map((s) => <Chip key={s.skill} tone={s.source === 'form' ? 'form' : s.source === 'manual' ? 'manual' : s.source === 'extracted' ? 'ai' : 'default'} title={`${s.original} · ${s.source}${s.confidence ? ` · ${s.confidence}` : ''}`}>{s.skill}</Chip>)}
          </div>
        ) })}
      </div>
      <p className="mt-3 text-[11px] text-stone">Blue: declared by the candidate · Indigo: extracted from the CV · Black: added by a recruiter.</p>
    </Card>
  )
}

function ExperienceCard({ p }: { p: TalentProfile }) {
  return (
    <Card title={`Experience (${p.experience.length})`}>
      {p.experience.length === 0 && <p className="text-sm text-stone">No experience entries yet.</p>}
      <ol className="grid gap-3">
        {p.experience.map((e) => (
          <li key={e.id} className="grid gap-0.5 border-l-2 border-line pl-3">
            <div className="flex flex-wrap items-center gap-2 text-sm font-semibold text-ink">{e.title ?? 'Role'}{e.company && <span className="font-normal text-stone">at {e.company}</span>}{e.is_current && <Badge value="connected" label="current" />}</div>
            <div className="text-xs text-stone">{[e.start_date ? fmtDate(e.start_date) : null, e.is_current ? 'present' : e.end_date ? fmtDate(e.end_date) : null].filter(Boolean).join(' – ') || 'dates not stated'}{e.location ? ` · ${e.location}` : ''}{e.industry ? ` · ${e.industry}` : ''}</div>
            {e.summary && <p className="text-sm text-ink">{e.summary}</p>}
            {e.evidence && <p className="text-[11px] italic text-stone">“{e.evidence}”</p>}
          </li>
        ))}
      </ol>
    </Card>
  )
}

function EducationCard({ p }: { p: TalentProfile }) {
  return (
    <Card title={`Education (${p.education.length})`}>
      {p.education.length === 0 && <p className="text-sm text-stone">None recorded.</p>}
      <ul className="grid gap-2">{p.education.map((e) => <li key={e.id} className="text-sm"><div className="font-semibold text-ink">{[e.degree, e.field].filter(Boolean).join(' in ') || 'Qualification'}</div><div className="text-xs text-stone">{e.institution ?? '—'}{e.year_start || e.year_end ? ` · ${[e.year_start, e.year_end].filter(Boolean).join('–')}` : ''}</div></li>)}</ul>
    </Card>
  )
}

function CertificationsCard({ p }: { p: TalentProfile }) {
  return (
    <Card title={`Certifications (${p.certifications.length})`}>
      {p.certifications.length === 0 && <p className="text-sm text-stone">None recorded.</p>}
      <ul className="grid gap-2">{p.certifications.map((e) => <li key={e.id} className="text-sm"><div className="font-semibold text-ink">{e.name}</div><div className="text-xs text-stone">{[e.issuer, e.year].filter(Boolean).join(' · ') || '—'}</div></li>)}</ul>
    </Card>
  )
}

function ResumesCard({ p }: { p: TalentProfile }) {
  const [view, setView] = useState<TalentProfile['resumes'][number] | null>(null)
  const [text, setText] = useState<{ id: string; raw: string } | null>(null)
  const showText = async (resumeId: string) => { const t = await admin.talentCandidateText(p.candidate.id, resumeId); setText({ id: resumeId, raw: t.raw_text }) }
  return (
    <Card title={`CV versions (${p.resumes.length})`}>
      <Table head={['Version', 'File', 'Storage', 'Text', 'Uploaded', '']} empty="No CV on file.">
        {p.resumes.map((r) => (
          <tr key={r.id} className="border-t border-line">
            <Td><span className="font-semibold">v{r.version}</span>{r.is_current && <div className="text-[11px] text-emerald-700">current</div>}</Td>
            <Td><div className="flex items-center gap-1.5"><FileText className="size-3.5 text-stone" /><span className="max-w-56 truncate" title={r.original_filename}>{r.original_filename}</span></div><div className="text-[11px] text-stone">{r.generated_filename ?? ''} · {fmtBytes(r.size_bytes)}{r.page_count ? ` · ${r.page_count} pp` : ''}</div></Td>
            <Td><Badge value={r.storage_status} /><div className="text-[11px] text-stone">{r.storage_provider.replace(/_/g, ' ')}{r.external_file_id && r.storage_provider === 'google_drive' && <> · <a className="underline" href={`https://drive.google.com/file/d/${r.external_file_id}/view`} target="_blank" rel="noreferrer">open in Drive</a></>}</div>{r.storage_error && <div className="max-w-56 truncate text-[11px] text-red-700" title={r.storage_error}>{r.storage_error}</div>}</Td>
            <Td><Badge value={r.text_status} /></Td>
            <Td>{fmtDate(r.uploaded_at, true)}</Td>
            <Td>
              <div className="flex gap-1">
                <Btn size="sm" variant="ghost" title="Preview" onClick={() => setView(r)}><Eye className="size-3.5" /></Btn>
                <a className="inline-flex items-center rounded-lg px-2 py-1 text-xs hover:bg-offwhite" title="Download" href={admin.resumeDownloadUrl(r.id)}><Download className="size-3.5" /></a>
                <Btn size="sm" variant="ghost" title="Extracted text" onClick={() => showText(r.id)}><ExternalLink className="size-3.5" /></Btn>
              </div>
            </Td>
          </tr>
        ))}
      </Table>
      <ResumeViewer resume={view} onClose={() => setView(null)} />
      <Modal open={Boolean(text)} onClose={() => setText(null)} title="Extracted CV text" wide>
        <pre className="max-h-[70vh] overflow-auto whitespace-pre-wrap rounded-lg bg-offwhite p-4 text-xs text-ink">{text?.raw || 'No text could be extracted from this file.'}</pre>
      </Modal>
    </Card>
  )
}

function ApplicationsCard({ p }: { p: TalentProfile }) {
  if (!p.applications.length) return null
  return (
    <Card title={`Job applications (${p.applications.length})`}>
      <Table head={['Job', 'Application status', 'AI screening', 'Submitted']}>
        {p.applications.map((a) => (
          <tr key={a.id} className="border-t border-line">
            <Td><Link className="font-semibold hover:underline" to={`/admin/applications?job=${a.job_id}`}>{a.job_title}</Link></Td>
            <Td><Badge value={a.status} /></Td>
            <Td>{a.ai_score != null ? `${Number(a.ai_score).toFixed(0)}%` : <Badge value={a.ai_status} />}</Td>
            <Td>{fmtDate(a.submitted_at, true)}</Td>
          </tr>
        ))}
      </Table>
    </Card>
  )
}

function PipelineCard({ p }: { p: TalentProfile; canManage: boolean; onAct: Act }) {
  const [showAll, setShowAll] = useState(false)
  const events = showAll ? p.events : p.events.slice(0, 12)
  return (
    <Card title="Processing">
      {p.submissions.length === 0 && <p className="text-sm text-stone">No submissions recorded.</p>}
      <ul className="grid gap-2">
        {p.submissions.map((s) => (
          <li key={s.id} className="rounded-lg border border-line p-2 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-1"><span className="font-mono">{s.reference}</span><Badge value={s.status} /></div>
            <div className="mt-1 text-stone"><span className="capitalize">{s.kind}</span>{s.job_title ? ` · ${s.job_title}` : ''} · {fmtDate(s.created_at, true)}</div>
            <div className="mt-1"><StageDots s={s} /></div>
            {s.error && <div className="mt-1 text-red-700">{s.error}</div>}
          </li>
        ))}
      </ul>
      {p.events.length > 0 && (
        <details className="mt-3 text-xs" open>
          <summary className="cursor-pointer font-semibold text-stone">Event log ({p.events.length})</summary>
          <ol className="mt-2 grid gap-1">
            {events.map((e) => (
              <li key={e.id} className="grid grid-cols-[6rem_1fr] gap-2 border-t border-line py-1">
                <span className="text-stone">{stageLabel[e.stage] ?? e.stage}</span>
                <span><Badge value={e.status} /> <span className="text-ink">{e.detail}</span>{e.duration_ms != null && <span className="text-stone"> · {(e.duration_ms / 1000).toFixed(1)}s</span>}<div className="text-[10px] text-stone">{fmtDate(e.created_at, true)}{e.model ? ` · ${e.model}` : ''}</div></span>
              </li>
            ))}
          </ol>
          {p.events.length > 12 && <button type="button" className="mt-1 underline" onClick={() => setShowAll((v) => !v)}>{showAll ? 'Show fewer' : `Show all ${p.events.length}`}</button>}
        </details>
      )}
    </Card>
  )
}

function NotesCard({ p, canManage, onAct }: { p: TalentProfile; canManage: boolean; onAct: Act }) {
  const [body, setBody] = useState('')
  const submit = (e: FormEvent) => { e.preventDefault(); if (!body.trim()) return; onAct(() => admin.talentAddNote(p.candidate.id, body.trim()), 'Note added.'); setBody('') }
  return (
    <Card title={`Notes (${p.notes.length})`}>
      {canManage && <form onSubmit={submit} className="mb-3 grid gap-2"><Ta value={body} onChange={(e) => setBody(e.target.value)} placeholder="Internal note — visible to the team only" className="!min-h-16" /><div className="flex justify-end"><Btn size="sm" type="submit" disabled={!body.trim()}>Add note</Btn></div></form>}
      <ul className="grid gap-2">{p.notes.map((n) => <li key={n.id} className="rounded-lg bg-offwhite p-2 text-sm"><p className="whitespace-pre-wrap text-ink">{n.body}</p><div className="mt-1 text-[11px] text-stone">{n.author ?? 'Unknown'} · {fmtDate(n.created_at, true)}</div></li>)}</ul>
    </Card>
  )
}

function TagsPoolsCard({ p, canManage, onAct }: { p: TalentProfile; canManage: boolean; onAct: Act }) {
  const [tag, setTag] = useState('')
  const pools = useAsync(() => admin.talentPools(), [])
  const [poolId, setPoolId] = useState('')
  const [newPool, setNewPool] = useState('')
  const addTag = (e: FormEvent) => { e.preventDefault(); if (tag.trim().length < 2) return; onAct(() => admin.talentTag(p.candidate.id, tag.trim()), 'Tag added.'); setTag('') }
  const addToPool = async (e: FormEvent) => {
    e.preventDefault()
    if (newPool.trim()) { await onAct(async () => { const { id } = await admin.talentCreatePool(newPool.trim()); await admin.talentPoolMembership(id, p.candidate.id, true); pools.reload() }, 'Pool created and candidate added.'); setNewPool(''); return }
    if (poolId) { await onAct(() => admin.talentPoolMembership(poolId, p.candidate.id, true), 'Added to pool.'); setPoolId('') }
  }
  return (
    <Card title="Tags & talent pools">
      <div className="flex flex-wrap gap-1.5">{p.tags.length === 0 && <span className="text-sm text-stone">No tags.</span>}{p.tags.map((t) => <Chip key={t}><Tag className="size-3" /> {t}{canManage && <button type="button" aria-label={`Remove tag ${t}`} onClick={() => onAct(() => admin.talentTag(p.candidate.id, t, true), 'Tag removed.')}><X className="size-3" /></button>}</Chip>)}</div>
      {canManage && <form onSubmit={addTag} className="mt-2 flex gap-2"><In value={tag} onChange={(e) => setTag(e.target.value)} placeholder="Add tag" aria-label="New tag" className="!min-h-9 !py-1" /><Btn size="sm" type="submit" variant="secondary">Add</Btn></form>}
      <h3 className="mt-4 text-xs font-semibold text-stone">Pools</h3>
      <ul className="mt-1 flex flex-wrap gap-1.5">{p.pools.length === 0 && <li className="text-sm text-stone">Not in any pool.</li>}{p.pools.map((pl) => <li key={pl.id}><Chip><Link className="hover:underline" to={`/admin/talent/candidates?poolId=${pl.id}`}>{pl.name}</Link>{canManage && <button type="button" aria-label={`Remove from ${pl.name}`} onClick={() => onAct(() => admin.talentPoolMembership(pl.id, p.candidate.id, false), 'Removed from pool.')}><X className="size-3" /></button>}</Chip></li>)}</ul>
      {canManage && (
        <form onSubmit={addToPool} className="mt-2 grid gap-2">
          <Sel value={poolId} onChange={(e) => setPoolId(e.target.value)} aria-label="Existing pool" className="!min-h-9 !py-1"><option value="">Choose a pool…</option>{(pools.data ?? []).filter((x) => !p.pools.some((y) => y.id === x.id)).map((x) => <option key={x.id} value={x.id}>{x.name} ({x.members})</option>)}</Sel>
          <div className="flex gap-2"><In value={newPool} onChange={(e) => setNewPool(e.target.value)} placeholder="or create a new pool" aria-label="New pool name" className="!min-h-9 !py-1" /><Btn size="sm" type="submit" variant="secondary" disabled={!poolId && newPool.trim().length < 2}>Add</Btn></div>
        </form>
      )}
    </Card>
  )
}

function DuplicatesCard({ p }: { p: TalentProfile }) {
  if (!p.duplicates.length) return null
  return (
    <Card title={`Possible duplicates (${p.duplicates.length})`} action={<Link className="text-xs underline" to="/admin/talent/duplicates">Review</Link>}>
      <ul className="grid gap-2 text-sm">{p.duplicates.map((d) => <li key={d.id} className="rounded-lg border border-amber-200 bg-amber-50 p-2"><Link className="font-semibold hover:underline" to={`/admin/talent/candidates/${d.other_id}`}>{d.other_name}</Link> <span className="font-mono text-[11px] text-stone">{d.other_reference}</span><div className="text-xs text-stone">{d.other_email} · matched on {d.reasons.join(', ')} · <Badge value={d.status} /></div></li>)}</ul>
      <p className="mt-2 text-[11px] text-stone">Merge or dismiss from the Duplicates view. Nothing is merged automatically.</p>
    </Card>
  )
}

function JobMatchesCard({ p }: { p: TalentProfile }) {
  const [open, setOpen] = useState(false)
  const m = useAsync(() => (open ? admin.talentCandidateJobMatches(p.candidate.id) : Promise.resolve(null)), [open, p.candidate.id])
  return (
    <Card title="Matching open jobs" action={<Btn size="sm" variant="secondary" onClick={() => setOpen(true)} disabled={open && m.loading}>{open ? (m.loading ? 'Scoring…' : 'Refresh') : 'Find matches'}</Btn>}>
      {!open && <p className="text-sm text-stone">Scores this candidate against every published or paused job, with the evidence behind each dimension.</p>}
      {m.error && <Alert>{m.error}</Alert>}
      {m.data && m.data.length === 0 && <p className="text-sm text-stone">No open jobs to match against.</p>}
      {m.data && m.data.length > 0 && (
        <ul className="grid gap-2">
          {m.data.slice(0, 10).map((j) => (
            <li key={j.job.id} className="rounded-lg border border-line p-2 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="flex items-center gap-2"><Score value={j.overall} status="completed" /><Link className="font-semibold hover:underline" to={`/admin/talent/match?job=${j.job.id}`}>{j.job.title}</Link><span className="text-xs text-stone">{j.job.location} · {j.job.status}</span></span>
                {j.applied && <Chip tone="form">applied · {j.applied.status}</Chip>}
              </div>
              <div className="mt-1 flex flex-wrap gap-1 text-[11px] text-stone">{j.dimensions.filter((d) => d.available).map((d) => <span key={d.key} className="rounded bg-offwhite px-1.5 py-0.5 ring-1 ring-line">{d.label} {d.score}%</span>)}</div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  )
}

function HistoryCard({ p }: { p: TalentProfile }) {
  if (!p.statusHistory.length && !p.fieldHistory.length) return null
  const fmtVal = (v: unknown) => (v == null ? '—' : Array.isArray(v) ? v.join(', ') : typeof v === 'object' ? JSON.stringify(v) : String(v))
  return (
    <Card title="History">
      {p.statusHistory.length > 0 && <><h3 className="text-xs font-semibold text-stone">Status changes</h3><ul className="mb-3 mt-1 grid gap-1 text-xs">{p.statusHistory.map((h) => <li key={h.id} className="flex flex-wrap items-center gap-1"><CheckCircle2 className="size-3 text-stone" />{h.from_status ? <><Badge value={h.from_status} /> →</> : null} <Badge value={h.to_status} /><span className="text-stone">{h.changed_by ?? 'system'} · {fmtDate(h.created_at, true)}</span>{h.note && <span className="w-full pl-4 text-stone">“{h.note}”</span>}</li>)}</ul></>}
      {p.fieldHistory.length > 0 && <><h3 className="text-xs font-semibold text-stone">Field changes</h3><ul className="mt-1 grid gap-1 text-xs">{p.fieldHistory.map((h) => <li key={h.id}><span className="font-semibold">{h.field.replace(/_/g, ' ')}</span>: <span className="text-stone line-through">{fmtVal(h.old_value)}</span> → {fmtVal(h.new_value)} <span className="text-stone">· {h.reason ?? ''} · {h.changed_by ?? 'system'} · {fmtDate(h.created_at, true)}</span></li>)}</ul></>}
    </Card>
  )
}

function ConsentCard({ p }: { p: TalentProfile }) {
  const c = p.candidate.consent ?? {}
  return (
    <Card title="Consent & retention">
      <dl className="grid gap-1 text-xs">
        <div className="flex justify-between gap-2"><dt className="text-stone">Privacy consent</dt><dd>{c.privacy ? `Yes · ${fmtDate(typeof c.at === 'string' ? c.at : null, true)}` : 'Not recorded'}</dd></div>
        <div className="flex justify-between gap-2"><dt className="text-stone">Future roles</dt><dd>{c.futureRoles === true ? 'Yes' : c.futureRoles === false ? 'No' : 'Not asked'}</dd></div>
        <div className="flex justify-between gap-2"><dt className="text-stone">Basis</dt><dd>{typeof c.basis === 'string' ? c.basis : 'Submitted via the website'}{typeof c.version === 'string' ? ` · policy ${c.version}` : ''}</dd></div>
        <div className="flex justify-between gap-2"><dt className="text-stone">Retain until</dt><dd>{fmtDate(p.candidate.retention_until)}</dd></div>
      </dl>
    </Card>
  )
}
