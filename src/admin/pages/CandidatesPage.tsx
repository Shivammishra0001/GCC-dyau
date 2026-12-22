import { useState, type FormEvent } from 'react'
import { Link, useParams, useSearchParams } from 'react-router'
import { ApiError } from '../../lib/api'
import { admin, appStatuses, fmtBytes, fmtDate, type Candidate, type SemanticResult } from '../api'
import { ResumeViewer } from '../components/ResumeViewer'
import { Alert, Badge, Btn, Card, F, In, Pager, Score, Sel, Ta, Table, Td, useAsync } from '../components/ui'

export function CandidatesPage() {
  const [params, setParams] = useSearchParams()
  const page = Number(params.get('page') ?? 1)
  const q = params.get('q') ?? ''
  const jobId = params.get('jobId') ?? ''
  const status = params.get('status') ?? ''
  const semantic = params.get('mode') === 'semantic'
  const [draft, setDraft] = useState(q)
  const { data, error } = useAsync(() => admin.candidates({ page, q: semantic ? undefined : q || undefined, jobId: jobId || undefined, status: status || undefined }), [page, q, jobId, status, semantic])
  const sem = useAsync<SemanticResult | null>(() => (semantic && q.length >= 2 ? admin.semanticCandidates(q) : Promise.resolve(null)), [semantic, q])
  const jobs = useAsync(() => admin.allJobs(), [])
  const upd = (patch: Record<string, string>) => {
    const next = new URLSearchParams(params)
    for (const [k, v] of Object.entries(patch)) {
      if (v) next.set(k, v)
      else next.delete(k)
    }
    if (!('page' in patch)) next.delete('page')
    setParams(next)
  }
  return (
    <Card>
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); upd({ q: draft }) }} className="mb-3 grid gap-2 md:grid-cols-[1fr_14rem_12rem_auto]">
        <div className="grid gap-1">
          <In placeholder={semantic ? 'Describe the profile, e.g. "Flutter developer with Firebase, 2 years"' : 'Search name or email'} value={draft} onChange={(e) => setDraft(e.target.value)} />
          <label className="flex items-center gap-2 text-xs text-stone"><input type="checkbox" className="size-3.5 accent-ink" checked={semantic} onChange={(e) => upd({ mode: e.target.checked ? 'semantic' : '' })} /> Semantic search of CVs (meaning, not keywords — embedding model)</label>
        </div>
        <Sel value={jobId} onChange={(e) => upd({ jobId: e.target.value })}><option value="">Applied to any job</option>{(jobs.data ?? []).map((j) => <option key={j.id} value={j.id}>{j.title}</option>)}</Sel>
        <Sel value={status} onChange={(e) => upd({ status: e.target.value })}><option value="">Any application status</option>{appStatuses.map((s) => <option key={s} value={s}>{s}</option>)}</Sel>
        <Btn type="submit" variant="secondary">Search</Btn>
      </form>
      {error && <Alert>{error}</Alert>}
      {semantic && sem.error && <Alert>{sem.error}</Alert>}
      {semantic && q.length >= 2 && sem.data && (
        <div className="mb-4">
          <p className="mb-1 text-xs text-stone">Ranked by similarity with {sem.data.model} across {sem.data.indexed} indexed CV(s). Scores rank; they do not decide.</p>
          <Table head={['Candidate', 'Headline', 'Match', 'CV']} empty="No indexed CVs are similar to that description.">
            {sem.data.items.map((c) => (
              <tr key={c.candidate_id} className="hover:bg-offwhite">
                <Td><Link to={`/admin/candidates/${c.candidate_id}`} className="font-semibold hover:underline">{c.full_name}</Link><div className="text-xs text-stone">{c.email}</div></Td>
                <Td>{c.headline ?? '—'}</Td>
                <Td><Score value={c.score} size="sm" /> <span className="text-xs text-mist">cosine {c.cosine}</span></Td>
                <Td><a href={admin.resumePreviewUrl(c.resume_id)} target="_blank" rel="noreferrer" className="text-xs underline">Preview</a></Td>
              </tr>
            ))}
          </Table>
        </div>
      )}
      <Table head={['Candidate', 'Headline', 'Applications', 'CV', 'Last applied']} empty="No candidates match.">
        {(data?.items ?? []).map((c) => (
          <tr key={c.id} className="hover:bg-offwhite">
            <Td><Link to={`/admin/candidates/${c.id}`} className="font-semibold hover:underline">{c.full_name}</Link><div className="text-xs text-stone">{c.email}{c.phone ? ` · ${c.phone}` : ''}</div></Td>
            <Td>{c.headline ?? '—'}{c.location && <div className="text-xs text-stone">{c.location}</div>}</Td>
            <Td className="tabular-nums">{c.application_count ?? 0}</Td>
            <Td>{c.latest_resume_id ? <a href={admin.resumePreviewUrl(c.latest_resume_id)} target="_blank" rel="noreferrer" className="text-xs underline">Preview</a> : '—'}</Td>
            <Td className="text-stone">{fmtDate(c.last_applied_at)}</Td>
          </tr>
        ))}
      </Table>
      <Pager page={page} total={data?.total ?? 0} limit={25} onPage={(p) => upd({ page: String(p) })} />
    </Card>
  )
}

export function CandidateDetailPage() {
  const { id = '' } = useParams()
  const { data: c, error, reload } = useAsync(() => admin.candidate(id), [id])
  const [viewing, setViewing] = useState<{ id: string; original_filename: string; mime_type: string; size_bytes: number } | null>(null)
  if (error) return <Alert>{error}</Alert>
  if (!c) return <p className="text-sm text-stone">Loading…</p>
  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <div className="grid gap-4 lg:col-span-2">
        <ProfileEditor key={c.updated_at} c={c} onSaved={reload} />
        <Card title="Applications">
          <Table head={['Role', 'Status', 'Submitted']} empty="No applications.">
            {c.applications.map((a) => (
              <tr key={a.id} className="hover:bg-offwhite"><Td><Link to={`/admin/applications/${a.id}`} className="font-semibold hover:underline">{a.job_title}</Link><div className="text-xs text-stone">{a.job_location}</div></Td><Td><Badge value={a.status} /></Td><Td className="text-stone">{fmtDate(a.submitted_at, true)}</Td></tr>
            ))}
          </Table>
        </Card>
      </div>
      <Card title="Resumes" className="self-start">
        {c.resumes.length === 0 ? <p className="text-sm text-stone">No CV on file.</p> : (
          <ul className="divide-y divide-line text-sm">
            {c.resumes.map((r) => (
              <li key={r.id} className="py-2"><p className="font-semibold">{r.original_filename}</p><p className="text-xs text-stone">{fmtBytes(r.size_bytes)} · {fmtDate(r.uploaded_at, true)}</p><div className="mt-1 flex gap-2"><Btn size="sm" variant="secondary" onClick={() => setViewing(r)}>Preview</Btn><a href={admin.resumeDownloadUrl(r.id)} className="inline-flex min-h-8 items-center rounded-lg bg-ink px-2.5 text-xs font-semibold text-white">Download</a></div></li>
            ))}
          </ul>
        )}
        <ResumeViewer resume={viewing} onClose={() => setViewing(null)} />
      </Card>
    </div>
  )
}

function ProfileEditor({ c, onSaved }: { c: Candidate; onSaved: () => void }) {
  const [f, setF] = useState({ fullName: c.full_name, phone: c.phone ?? '', location: c.location ?? '', headline: c.headline ?? '', skills: c.skills.join(', '), experience: c.experience ?? '', linkedin: c.linkedin ?? '' })
  const [msg, setMsg] = useState<{ kind: 'error' | 'success'; text: string } | null>(null)
  const save = async (e: FormEvent) => {
    e.preventDefault()
    try {
      await admin.updateCandidate(c.id, { fullName: f.fullName, phone: f.phone || null, location: f.location || null, headline: f.headline || null, skills: f.skills.split(',').map((s) => s.trim()).filter(Boolean), experience: f.experience || null, linkedin: f.linkedin || null })
      setMsg({ kind: 'success', text: 'Profile saved.' })
      onSaved()
    } catch (err) {
      setMsg({ kind: 'error', text: err instanceof ApiError ? err.message : 'Save failed' })
    }
  }
  return (
    <Card title={<span>{c.full_name} <span className="font-normal text-stone">· {c.email}</span></span>}>
      <form onSubmit={save} className="grid gap-3">
        {msg && <Alert kind={msg.kind}>{msg.text}</Alert>}
        <div className="grid gap-3 sm:grid-cols-2">
          <F label="Full name"><In required value={f.fullName} onChange={(e) => setF({ ...f, fullName: e.target.value })} /></F>
          <F label="Phone"><In value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></F>
          <F label="Location"><In value={f.location} onChange={(e) => setF({ ...f, location: e.target.value })} /></F>
          <F label="LinkedIn"><In value={f.linkedin} onChange={(e) => setF({ ...f, linkedin: e.target.value })} /></F>
        </div>
        <F label="Headline"><In value={f.headline} onChange={(e) => setF({ ...f, headline: e.target.value })} placeholder="e.g. Head of Engineering, fintech" /></F>
        <F label="Skills" hint="Comma-separated"><In value={f.skills} onChange={(e) => setF({ ...f, skills: e.target.value })} /></F>
        <F label="Experience summary"><Ta rows={5} value={f.experience} onChange={(e) => setF({ ...f, experience: e.target.value })} /></F>
        <Btn type="submit" className="justify-self-start">Save profile</Btn>
      </form>
    </Card>
  )
}
