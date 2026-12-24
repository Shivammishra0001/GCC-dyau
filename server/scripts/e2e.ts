/**
 * End-to-end API workflow against a running server (default http://localhost:8787):
 * health → unauthenticated admin blocked → login → create+publish job → public listing → apply with PDF
 * → candidate visible → resume preview/download → status change persists → activity log → logout.
 * Exits non-zero on the first failed assertion. No mock data: everything round-trips through PostgreSQL.
 */
const base = process.env.E2E_BASE ?? `http://localhost:${process.env.PORT ?? 8787}`
// One connection per request: the suite pauses for seconds while the worker runs, and reusing an idle keep-alive socket
// the server has meanwhile closed surfaces as a spurious ECONNRESET ("fetch failed") that aborts the whole run.
const rawFetch = globalThis.fetch
globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
  const headers = new Headers(init?.headers)
  headers.set('connection', 'close')
  return rawFetch(input, { ...init, headers })
}) as typeof fetch
const email = process.env.ADMIN_EMAIL!
const password = process.env.ADMIN_PASSWORD!
let cookie = ''
const H = () => ({ 'x-requested-with': 'fetch', cookie, origin: base })
const assert = (c: unknown, m: string) => { if (!c) { console.error('FAIL', m); process.exit(1) } console.log('ok  ', m) }
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const j = async (r: Response): Promise<any> => (r.status === 204 ? null : r.json())
const api = async (path: string, init: RequestInit = {}) => {
  const r = await fetch(base + path, { ...init, headers: { ...H(), ...(init.headers ?? {}) } })
  const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0]
  return r
}
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
const pdf = readFileSync(new URL('./fixtures/sample-cv.pdf', import.meta.url))
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const stamp = Date.now()

assert(((await (await fetch(base + '/api/health')).json()) as { ok: boolean }).ok, 'health')
assert((await fetch(base + '/api/admin/dashboard', { headers: { 'x-requested-with': 'fetch' } })).status === 401, 'unauthenticated admin request rejected')
assert((await fetch(base + '/api/admin/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) })).status === 403, 'login without CSRF header rejected')
let r = await api('/api/admin/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: 'wrong-password-xx' }) })
assert(r.status === 401, 'wrong password rejected')
r = await api('/api/admin/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) })
assert(r.status === 200 && cookie.startsWith('dy_admin='), 'login sets http-only session cookie')
assert(((await (await api('/api/admin/auth/me')).json()) as { user: { email: string } }).user.email === email, 'session identifies admin')

// ---- JD upload → background extraction (kicked off early; results asserted after the application flow) ----
const integrations = await (await api('/api/admin/integrations')).json() as { ai: { configured: boolean; label: string; model: string | null; embeddings: boolean; embedModel: string | null; lightModelEnabled: boolean; lightModel: string | null } }
const aiLive = integrations.ai.configured
const embedLive = integrations.ai.embeddings
console.log(`     AI backend: ${aiLive ? `${integrations.ai.label} · ${integrations.ai.model}` : 'none (rule-based extraction and matching)'} · embeddings: ${embedLive ? integrations.ai.embedModel : 'off'} · light model: ${integrations.ai.lightModelEnabled ? integrations.ai.lightModel : 'off'}`)
const jdPdf = readFileSync(new URL('./fixtures/sample-jd.pdf', import.meta.url))
const upload = async (name: string, bytes: Buffer, type = 'application/pdf', extra: Record<string, string> = {}) => { const fd = new FormData(); fd.set('document', new Blob([bytes], { type }), name); for (const [k, v] of Object.entries(extra)) fd.set(k, v); return api('/api/admin/jobs/upload-jd', { method: 'POST', body: fd }) }
assert((await fetch(base + '/api/admin/jobs/upload-jd', { method: 'POST', headers: { 'x-requested-with': 'fetch' }, body: new FormData() })).status === 401, 'JD upload requires a session')
assert((await upload('E2E-notes.txt', Buffer.from('plain text'), 'text/plain')).status === 400, 'unsupported file type rejected')
assert((await upload('E2E-fake.pdf', Buffer.from('MZ\x90\x00 not a pdf'))).status === 400, 'renamed executable rejected as a JD')
assert((await upload('E2E-empty.pdf', Buffer.alloc(0))).status === 400, 'empty upload rejected')
assert((await upload('E2E-huge.pdf', Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(11 * 1024 * 1024)]))).status === 413, 'oversized upload (11 MB) rejected')
r = await upload('E2E-corrupt.pdf', readFileSync(new URL('./fixtures/corrupt.pdf', import.meta.url)))
const corruptDoc = await j(r) as { id: string }
assert(r.status === 201, 'corrupt PDF accepted for processing (will fail in extraction)')
r = await upload('E2E-blank.pdf', readFileSync(new URL('./fixtures/blank-page.pdf', import.meta.url)))
const blankDoc = await j(r) as { id: string }
assert(r.status === 201, 'image-only PDF accepted for processing (will fail in extraction)')
r = await upload('E2E-jd.pdf', jdPdf)
const jdDoc = await j(r) as { id: string; extraction_status: string; job_id: string | null }
assert(r.status === 201 && jdDoc.extraction_status === 'queued' && jdDoc.job_id === null, 'JD uploaded, stored privately and queued for extraction')
r = await upload('E2E-jd-again.pdf', jdPdf)
assert(r.status === 409 && ((await j(r)) as { details: { documentId: string } }).details.documentId === jdDoc.id, 'duplicate JD upload points at the earlier document')

r = await api('/api/admin/jobs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: `E2E Senior Node.js Engineer ${stamp}`, location: 'Bengaluru', country: 'India', category: 'Technology', employmentType: 'permanent', summary: 'E2E test role', description: 'Build APIs with Node.js, TypeScript and PostgreSQL.', requiredSkills: ['Node.js', 'TypeScript', 'PostgreSQL'], preferredSkills: ['Docker', 'AWS'], minExperienceYears: 4 }) })
const job = await j(r) as { id: string; slug: string; status: string }
assert(r.status === 201 && job.status === 'draft', 'job created as draft')
type ListT = { items: { id: string; slug: string; title: string; summary: string | null; published_at: string }[]; total: number; page: number; limit: number; facets: { countries: string[]; categories: string[] } }
const list = async (qs = '') => (await (await fetch(base + '/api/jobs' + qs)).json()) as ListT
assert(!(await list()).items.some((x) => x.id === job.id), 'draft job hidden from public')
r = await api(`/api/admin/jobs/${job.id}/status`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ status: 'published' }) })
const published = await j(r) as { status: string; published_at: string; slug: string }
assert(published.status === 'published' && Boolean(published.published_at), 'job published')
assert((await fetch(base + `/api/jobs/${job.slug}`)).status === 200, 'public job detail by slug')

// ---- Find a Job visibility (the reported bug): default listing, search, order, paging, expiry, unpublish, re-publish ----
let l = await list()
assert(l.items[0]?.id === job.id && l.page === 1 && l.limit === 12, 'newly published job is FIRST on the default (empty-search) listing')
assert((await list('?q=' + encodeURIComponent(`E2E Senior Node.js Engineer ${stamp}`))).items.some((x) => x.id === job.id), 'search by title finds the same job')
assert((await list('?q=postgresql')).items.some((x) => x.id === job.id), 'search matches required skills')
assert((await list('?search=' + encodeURIComponent('Node.js'))).items.some((x) => x.id === job.id), '`search` query alias works like `q`')
assert((await list('?q=zzqqxx-no-such-role')).total === 0 && (await list('?q=zzqqxx-no-such-role')).items.length === 0, 'search with no results returns an empty page, not an error')
assert((await list('?country=India&category=Technology')).items.some((x) => x.id === job.id) && l.facets.countries.includes('India') && l.facets.categories.includes('Technology'), 'country / category filters and facets from the live set')
assert((await list('?limit=1')).items.length === 1 && (await list('?limit=1')).items[0].id === job.id && (await list('?limit=1')).total === l.total, 'page size 1 → newest job alone, total unchanged')
assert((await list('?page=999')).items.length === 0 && (await list('?page=999')).total === l.total, 'page beyond the end is empty but still reports the total')
assert((await fetch(base + '/api/jobs?limit=0')).status === 400 && (await fetch(base + '/api/jobs?page=abc')).status === 400 && (await fetch(base + '/api/jobs?limit=500')).status === 400, 'invalid paging parameters rejected')
assert((await fetch(base + '/api/jobs')).headers.get('cache-control') === 'no-store' && (await fetch(base + `/api/jobs/${job.slug}`)).headers.get('cache-control') === 'no-store', 'public listing and detail are never cached')
r = await api('/api/admin/jobs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: `E2E Expired Role ${stamp}`, location: 'Doha', country: 'Qatar', employmentType: 'contract', description: 'x', closesAt: new Date(Date.now() - 86400000).toISOString() }) })
const expired = await j(r) as { id: string; slug: string }
await api(`/api/admin/jobs/${expired.id}/status`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ status: 'published' }) })
assert(!(await list()).items.some((x) => x.id === expired.id) && (await fetch(base + `/api/jobs/${expired.slug}`)).status === 404, 'published job past its closing date is not listed and not openable')
assert((await api(`/api/admin/jobs/${expired.id}`, { method: 'DELETE' })).status === 204, 'expired test job removed')
r = await api(`/api/admin/jobs/${job.id}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: `E2E Senior Node.js Engineer ${stamp}`, location: 'Bengaluru', country: 'India', category: 'Technology', employmentType: 'permanent', summary: 'E2E test role (edited)', description: 'Build APIs with Node.js, TypeScript and PostgreSQL.', requiredSkills: ['Node.js', 'TypeScript', 'PostgreSQL'], preferredSkills: ['Docker', 'AWS'], minExperienceYears: 4 }) })
assert(r.status === 200 && (await list()).items.find((x) => x.id === job.id)?.summary === 'E2E test role (edited)' && (await j(r) as { slug: string }).slug === job.slug, 'edit is visible in the listing immediately and the URL is unchanged')
r = await api(`/api/admin/jobs/${job.id}/status`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ status: 'paused' }) })
assert(r.status === 200 && !(await list()).items.some((x) => x.id === job.id) && (await fetch(base + `/api/jobs/${job.slug}`)).status === 404, 'unpublished job leaves the default listing and its page returns 404')
await sleep(1100)
r = await api(`/api/admin/jobs/${job.id}/status`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ status: 'published' }) })
const rep = await j(r) as { published_at: string; slug: string }
assert(new Date(rep.published_at) > new Date(published.published_at) && rep.slug === job.slug, 're-publish stamps a fresh published_at (was the root cause: old date → sorted off the first page) and keeps the slug')
assert((await list()).items[0]?.id === job.id, 're-published job is first on the default listing again')

const fd = new FormData()
fd.set('fullName', 'E2E Candidate'); fd.set('email', `e2e-${stamp}@example.com`); fd.set('phone', '+91 98765 43210'); fd.set('coverMessage', 'Automated test application.')
fd.set('resume', new Blob([pdf], { type: 'application/pdf' }), 'e2e-cv.pdf')
r = await fetch(base + `/api/jobs/${job.id}/apply`, { method: 'POST', body: fd })
const app = await r.json() as { ok: boolean; applicationId: string }
assert(r.status === 201 && app.ok, 'public application with PDF accepted')
const fd2 = new FormData(); fd2.set('fullName', 'E2E Candidate'); fd2.set('email', `e2e-${stamp}@example.com`); fd2.set('resume', new Blob([pdf], { type: 'application/pdf' }), 'e2e-cv.pdf')
assert((await fetch(base + `/api/jobs/${job.id}/apply`, { method: 'POST', body: fd2 })).status === 409, 'duplicate application rejected')
const fd3 = new FormData(); fd3.set('fullName', 'Evil'); fd3.set('email', `evil-${stamp}@example.com`); fd3.set('resume', new Blob([Buffer.from('MZ\x90\x00 not a pdf')]), 'cv.pdf')
assert((await fetch(base + `/api/jobs/${job.id}/apply`, { method: 'POST', body: fd3 })).status === 400, 'renamed executable rejected by magic-number check')

const detail = await (await api(`/api/admin/applications/${app.applicationId}`)).json() as { status: string; resume_id: string; candidate_id: string; full_name: string }
assert(detail.status === 'new' && detail.resume_id, 'application stored with status new and linked resume')
const cands = await (await api(`/api/admin/candidates?q=e2e-${stamp}`)).json() as { items: { id: string }[] }
assert(cands.items.some((c) => c.id === detail.candidate_id), 'candidate searchable by email')
r = await api(`/api/admin/resumes/${detail.resume_id}/preview`)
assert(r.status === 200 && r.headers.get('content-type') === 'application/pdf' && (r.headers.get('content-disposition') ?? '').startsWith('inline'), 'resume preview streams inline PDF')
r = await api(`/api/admin/resumes/${detail.resume_id}/download`)
assert((r.headers.get('content-disposition') ?? '').startsWith('attachment') && Buffer.from(await r.arrayBuffer()).equals(pdf), 'resume download returns identical bytes')
assert((await fetch(base + `/api/admin/resumes/${detail.resume_id}/download`)).status === 401, 'resume download requires session')

// ---- automation: worker extracts the resume, scores it, moves it to review ----
type ScreeningT = { ai_status: string; ai_score: string | null; evaluations: { provider: string; result: { matched: unknown[]; humanVerification: string[] } }[]; extraction: { status: string; structured: { skills: string[] } } | null }
let screening = null as ScreeningT | null
const screenT0 = Date.now()
while ((!screening || screening.ai_status !== 'completed') && Date.now() - screenT0 < (aiLive ? 15 * 60_000 : 20_000)) { await sleep(aiLive ? 3000 : 500); screening = (await (await api(`/api/admin/applications/${app.applicationId}/screening`)).json()) as ScreeningT }
assert(screening?.ai_status === 'completed' && screening.evaluations.length >= 1, 'background worker screened the application')
assert(screening!.extraction?.status === 'completed' && screening!.extraction.structured.skills.includes('node.js'), 'resume text extracted from PDF and skills found')
assert(aiLive ? Number(screening!.ai_score) >= 40 && screening!.evaluations[0].result.matched.length >= 1 : Number(screening!.ai_score) >= 60 && screening!.evaluations[0].result.matched.length >= 3, `explainable score (${screening!.ai_score}, ${screening!.evaluations[0].provider}) with matched evidence`)
assert(screening!.evaluations[0].result.humanVerification.length > 0, 'evaluation lists items for human verification')
// ---- semantic matching (bge-m3): separate signal + discovery + search; only when an embedding model is configured ----
if (embedLive) {
  const sem = (screening!.evaluations[0].result as { semantic?: { model: string; cosine: number; score: number } }).semantic
  assert(sem && sem.model === integrations.ai.embedModel && sem.cosine > 0 && sem.score >= 0 && sem.score <= 100, `semantic similarity attached to the evaluation (${sem?.model} cosine ${sem?.cosine} → ${sem?.score})`)
  const sim = await (await api(`/api/admin/jobs/${job.id}/semantic-candidates?limit=5`)).json() as { indexed: number; items: { candidate_id: string; applied: boolean; score: number }[] }
  assert(sim.indexed >= 1 && sim.items.some((c) => c.candidate_id === detail.candidate_id && c.applied), 'similar-candidates discovery for the job ranks the applicant')
  const q = await (await api('/api/admin/candidates/semantic?q=' + encodeURIComponent('backend engineer who builds Node.js services on PostgreSQL and AWS'))).json() as { items: { candidate_id: string; score: number }[] }
  assert(q.items[0]?.candidate_id === detail.candidate_id, `semantic CV search ranks the matching candidate first (score ${q.items[0]?.score})`)
  assert((await api('/api/admin/candidates/semantic?q=x')).status === 400, 'semantic search validates the query')
  r = await api('/api/admin/candidates/semantic/index', { method: 'POST' })
  assert(r.status === 202, 'CV indexing backfill can be queued')
} else {
  assert((await api(`/api/admin/jobs/${job.id}/semantic-candidates`)).status === 409, 'semantic endpoints report the missing embedding model honestly (409)')
}
const afterAi = await (await api(`/api/admin/applications/${app.applicationId}`)).json() as { status: string }
assert(afterAi.status === 'reviewing', 'application auto-moved to Admin Review')
const board = await (await api('/api/admin/pipeline?minScore=50')).json() as { items: { id: string; status: string; skills: string[] }[]; stages: string[] }
assert(board.items.some((c) => c.id === app.applicationId && c.status === 'reviewing'), 'kanban board lists the card under Admin Review with filters applied')

// ---- human approval gate ----
r = await api(`/api/admin/pipeline/${app.applicationId}/move`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ status: 'shortlisted' }) })
assert(r.status === 409, 'drag to Shortlisted without a decision is rejected server-side')
r = await api('/api/admin/interviews/schedule', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ applicationId: app.applicationId, scheduledAt: new Date(Date.now() + 2 * 86400000).toISOString(), mode: 'video', round: 'technical' }) })
assert(r.status === 409, 'interview cannot be scheduled before approval')
r = await api(`/api/admin/applications/${app.applicationId}/decision`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ decision: 'approved', reason: 'e2e approval' }) })
assert(r.status === 200 && (await j(r)).status === 'shortlisted', 'approve decision moves to Shortlisted')
const again = await (await api(`/api/admin/applications/${app.applicationId}`)).json() as { status: string; history: unknown[]; decisions: { decision: string }[] }
assert(again.status === 'shortlisted' && again.decisions[0]?.decision === 'approved' && again.history.length >= 3, 'decision recorded with reviewer and history')

// ---- interview scheduling with automation ----
const meId = ((await (await api('/api/admin/auth/me')).json()) as { user: { id: string } }).user.id
const when = new Date(Date.now() + 2 * 86400000 + (stamp % 480) * 3600000).toISOString() // unique slot per run so the double-booking guard does not trip on leftovers
r = await api('/api/admin/interviews/schedule', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ applicationId: app.applicationId, interviewerId: meId, scheduledAt: when, durationMin: 45, mode: 'video', round: 'technical' }) })
const iv = await j(r) as { id: string; round: string; calendar_status: string }
assert(r.status === 201 && iv.round === 'technical' && iv.calendar_status === 'none', 'interview scheduled (no Google credentials → calendar_status none)')
assert((await (await api(`/api/admin/applications/${app.applicationId}`)).json() as { status: string }).status === 'interviewing', 'application moved to Interview Scheduled')
r = await api('/api/admin/interviews/schedule', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ applicationId: app.applicationId, interviewerId: meId, scheduledAt: when, durationMin: 30, mode: 'video', round: 'hr' }) })
assert(r.status === 409, 'double booking the same interviewer is rejected')
await sleep(2500)
const jobs = await (await api('/api/admin/automation/jobs?limit=100')).json() as { items: { type: string; status: string; idempotency_key: string }[] }
assert(jobs.items.some((x) => x.type === 'interview_reminder' && x.status === 'queued' && (x.idempotency_key ?? '').includes(iv.id)), 'reminder jobs queued for the interview')
const deliveries = await (await api(`/api/admin/communications/deliveries?relatedId=${app.applicationId}`)).json() as { items: { template_key: string; status: string }[] }
for (const k of ['application_received', 'candidate_shortlisted']) assert(deliveries.items.some((d) => d.template_key === k), `email delivery row for ${k}`)
const ivMail = await (await api(`/api/admin/communications/deliveries?relatedId=${iv.id}`)).json() as { items: { template_key: string; status: string }[] }
assert(ivMail.items.some((d) => d.template_key === 'interview_invitation'), 'interview invitation queued after approval + scheduling')
assert(deliveries.items.every((d) => d.status !== 'sent'), 'no email claimed as sent without a provider (EMAIL_PROVIDER=none → skipped)')
r = await api(`/api/admin/interviews/${iv.id}/close`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ status: 'completed' }) })
assert(r.status === 200 && (await (await api(`/api/admin/applications/${app.applicationId}`)).json() as { status: string }).status === 'interviewed', 'completing the interview moves to Interview Completed')
r = await api(`/api/admin/pipeline/${app.applicationId}/move`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ status: 'hired' }) })
assert(r.status === 200, 'interviewed → hired allowed')


// ---- JD extraction result → reviewable draft → admin edits → publish → public page → Apply Now → unpublish/close ----
type DocT = { id: string; extraction_status: string; job_id: string | null; extraction_provider: string | null; extraction_model: string | null; needs_review: string[]; error: string | null; ai_error: string | null; extraction_result: { job: { title: string | null; salary: { minimum: number | null } } } | null }
const waitDoc = async (id: string, maxMs: number) => { let d: DocT | null = null; const t0 = Date.now(); for (;;) { d = (await (await api(`/api/admin/jobs/documents/${id}`)).json()) as DocT; if (d.extraction_status === 'completed' || d.extraction_status === 'failed' || Date.now() - t0 > maxMs) return d; await sleep(1000) } }
const extractionWait = aiLive ? 15 * 60_000 : 30_000
const corrupt = await waitDoc(corruptDoc.id, 60_000)
assert(corrupt.extraction_status === 'failed' && /corrupt|read the document/i.test(corrupt.error ?? '') && corrupt.job_id === null, 'corrupt PDF → failed extraction with a clear error, no job created')
const blank = await waitDoc(blankDoc.id, 60_000)
assert(blank.extraction_status === 'failed' && /scanned|no selectable text/i.test(blank.error ?? ''), 'image-only PDF → scanned-document error (OCR not configured)')
const done = await waitDoc(jdDoc.id, extractionWait)
assert(done.extraction_status === 'completed' && Boolean(done.job_id), `JD extracted by ${done.extraction_provider}${done.extraction_model ? ` · ${done.extraction_model}` : ''} and a draft job generated`)
if (done.ai_error) console.log('     note: model failed, rule-based fallback used →', done.ai_error.slice(0, 200))
assert(done.extraction_result?.job.title === 'Flutter Developer' && done.extraction_result.job.salary.minimum === 25000, 'extraction holds the document facts (title, salary)')
const jdJobId = done.job_id!
type JobT = { id: string; slug: string; title: string; status: string; company_name: string | null; salary_min: string | null; salary_max: string | null; salary_currency: string | null; work_mode: string | null; required_skills: string[]; highlights: string[]; urgent: boolean; source_document_id: string | null; source_document_public: boolean; documents: { id: string }[]; published_at: string | null }
let jdJob = await (await api(`/api/admin/jobs/${jdJobId}`)).json() as JobT
assert(jdJob.status === 'draft' && jdJob.source_document_id === jdDoc.id && jdJob.documents[0]?.id === jdDoc.id, 'draft is linked to its source document and is NOT published')
assert(jdJob.title === 'Flutter Developer' && jdJob.company_name === 'Sunbeam World School Society' && Number(jdJob.salary_min) === 25000 && Number(jdJob.salary_max) === 35000 && jdJob.salary_currency === 'INR', 'draft carries company and structured salary from the JD')
assert(jdJob.work_mode === 'on_site' && jdJob.urgent && jdJob.required_skills.length >= 2, 'draft carries work mode, urgency and skills')
assert((await fetch(base + `/api/jobs/${jdJob.slug}`)).status === 404, 'generated draft is hidden from the public site')
const { jobFromRow } = await import('../services/jobDocuments.js')
const jdTitle = `E2E Flutter Developer ${stamp}`
r = await api(`/api/admin/jobs/${jdJobId}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...jobFromRow(jdJob as unknown as Record<string, unknown>), title: jdTitle, salaryMax: 36000, requiredSkills: ['Flutter', 'Dart', 'REST', 'Firebase'] }) })
jdJob = await j(r) as JobT
assert(r.status === 200 && jdJob.title === jdTitle && Number(jdJob.salary_max) === 36000, 'admin edits to the extracted draft are saved')
r = await api(`/api/admin/jobs/documents/${jdDoc.id}/apply`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fields: ['salaryMax'] }) })
assert(r.status === 200 && Number(((await j(r)) as JobT).salary_max) === 35000, 'extraction can be re-applied field by field to a draft')
r = await api(`/api/admin/jobs/${jdJobId}/status`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ status: 'published' }) })
jdJob = await j(r) as JobT
assert(r.status === 200 && jdJob.status === 'published' && Boolean(jdJob.published_at), 'admin publishes the reviewed draft (explicit approval)')
r = await api(`/api/admin/jobs/${jdJobId}/status`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ status: 'published' }) })
assert(r.status === 200 && ((await j(r)) as JobT).published_at === jdJob.published_at, 'publishing again is idempotent')
assert((await api(`/api/admin/jobs/documents/${jdDoc.id}/apply`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status === 409, 'an extraction cannot be applied to a live job')
const pub = await (await fetch(base + `/api/jobs/${jdJob.slug}`)).json() as JobT & { description: string; education: string[] }
assert(pub.id === jdJobId && pub.title === jdTitle && pub.company_name === 'Sunbeam World School Society' && Number(pub.salary_min) === 25000 && pub.highlights.includes('Urgently hiring') && pub.education.length >= 1, 'public page data matches the approved record')
assert(!('source_document_id' in pub) && (await fetch(base + `/api/jobs/${jdJobId}/document`)).status === 404, 'original JD stays private by default')
assert((await list()).items[0]?.id === jdJobId, 'published JD job is first on Find a Job')
const fdJd = new FormData(); fdJd.set('fullName', 'E2E Flutter Candidate'); fdJd.set('email', `e2e-flutter-${stamp}@example.com`); fdJd.set('resume', new Blob([pdf], { type: 'application/pdf' }), 'e2e-cv.pdf')
r = await fetch(base + `/api/jobs/${jdJobId}/apply`, { method: 'POST', body: fdJd })
const jdApp = await r.json() as { ok: boolean; applicationId: string }
assert(r.status === 201 && jdApp.ok, 'Apply Now on the generated job accepts an application')
assert(((await (await api(`/api/admin/applications/${jdApp.applicationId}`)).json()) as { job_id: string }).job_id === jdJobId, 'application is linked to the generated job id')
assert(((await (await api(`/api/admin/jobs/${jdJobId}`)).json()) as { application_count?: number; documents: unknown[] }).documents.length === 1, 'job detail lists its source document')
assert(((await (await api('/api/admin/jobs?q=flutter')).json()) as { items: { id: string }[] }).items.some((x) => x.id === jdJobId), 'job list search finds the job')
assert(((await (await api('/api/admin/jobs?extraction=failed')).json()) as { items: { id: string }[] }).items.every((x) => x.id !== jdJobId), 'failed-extraction filter excludes a successful job')
assert(((await (await api('/api/admin/jobs?extraction=sourced&status=published')).json()) as { items: { id: string; application_count: number }[] }).items.some((x) => x.id === jdJobId && x.application_count === 1), 'list shows applicant count for the JD job')
r = await api(`/api/admin/jobs/${jdJobId}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...jobFromRow(jdJob as unknown as Record<string, unknown>), sourceDocumentPublic: true }) })
assert(r.status === 200, 'admin opts in to publishing the original JD')
r = await fetch(base + `/api/jobs/${jdJobId}/document`)
assert(r.status === 200 && r.headers.get('content-type') === 'application/pdf' && Buffer.from(await r.arrayBuffer()).equals(jdPdf), 'original JD served publicly only after opt-in, byte-identical')
assert((await api(`/api/admin/jobs/documents/${jdDoc.id}/file`)).status === 200, 'admin can view the original JD')
r = await api(`/api/admin/jobs/${jdJobId}/status`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ status: 'paused' }) })
assert(r.status === 200 && (await fetch(base + `/api/jobs/${jdJob.slug}`)).status === 404, 'unpublished job disappears from the public site')
const fdLate = new FormData(); fdLate.set('fullName', 'Late'); fdLate.set('email', `e2e-late-${stamp}@example.com`); fdLate.set('resume', new Blob([pdf], { type: 'application/pdf' }), 'cv.pdf')
assert((await fetch(base + `/api/jobs/${jdJobId}/apply`, { method: 'POST', body: fdLate })).status === 404, 'applications to an unpublished job are refused')
r = await api(`/api/admin/jobs/${jdJobId}/status`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ status: 'closed' }) })
assert(r.status === 200 && (await fetch(base + `/api/jobs/${jdJobId}/document`)).status === 404, 'closing keeps the record but removes it and its document from the public site')
assert(((await (await api(`/api/admin/applications/${jdApp.applicationId}`)).json()) as { job_id: string }).job_id === jdJobId, 'existing application preserved after closing')
r = await api(`/api/admin/jobs/${jdJobId}/duplicate`, { method: 'POST' })
const copy = await j(r) as JobT
assert(r.status === 201 && copy.status === 'draft' && copy.title === `Copy of ${jdTitle}` && copy.slug !== jdJob.slug && copy.source_document_id === null, 'duplicate as a new draft')
assert((await api(`/api/admin/jobs/${copy.id}`, { method: 'DELETE' })).status === 204, 'draft without applications can be deleted')
r = await api(`/api/admin/jobs/documents/${jdDoc.id}/retry`, { method: 'POST' })
assert(r.status === 202, 'extraction can be re-run')
const rerun = await waitDoc(jdDoc.id, extractionWait)
assert(rerun.extraction_status === 'completed' && ((await (await api(`/api/admin/jobs/${jdJobId}`)).json()) as JobT).title === jdTitle, 're-run completed without changing the job (admin must apply it)')

// ---- Scraping: sources → criteria → background run on the internal database → results → shortlist → history → schedules → cancel ----
type SrcT = { id: string; status: string; operational: boolean; requires: string[] }
// a run aborted inside the Integrations section can leave the fake licensed feed saved; clear it so source statuses are honest
{
  const cat = (await (await api('/api/admin/integrations')).json() as { settings: { integrations: { id: string; fields: { source: string }[] }[] } }).settings
  if (cat.integrations.find((i) => i.id === 'sourcing_feed')?.fields.some((f) => f.source === 'dashboard')) await api('/api/admin/integrations/sourcing_feed/reset', { method: 'POST' })
}
const srcs = await (await api('/api/admin/scraping/sources?fresh=true')).json() as SrcT[]
assert(srcs.length === 6 && srcs.find((x) => x.id === 'talent_db')?.operational === true, 'six sources listed; the Talent candidate database is connected')
assert(srcs.find((x) => x.id === 'indeed')?.status === 'not_supported' && srcs.find((x) => x.id === 'linkedin')?.status === 'authorization_required' && srcs.find((x) => x.id === 'licensed_feed')?.status === 'authorization_required', 'unauthorized platforms are reported honestly, never as connected')
r = await api('/api/admin/scraping/criteria', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jobId: job.id }) })
const crit = await j(r) as { criteria: { titles: string[]; mandatory: string[]; experience: { min: number | null } }; source: string; model: string | null; notes: string[] }
assert(r.status === 200 && crit.criteria.mandatory.includes('Node.js') && crit.criteria.experience.min === 4 && crit.criteria.titles[0] === `E2E Senior Node.js Engineer ${stamp}`, `criteria generated (${crit.source}${crit.model ? ' · ' + crit.model : ''}) from the JD: mandatory skills and experience preserved`)
assert((await api('/api/admin/scraping/search', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jobId: job.id, sources: ['indeed'], criteria: crit.criteria, maxResults: 10 }) })).status === 202, 'a run on an unsupported source is accepted and will record the reason per source')
r = await api('/api/admin/scraping/search', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jobId: job.id, sources: ['talent_db', 'talent_pool', 'linkedin'], criteria: crit.criteria, maxResults: 10 }) })
type RunT = { id: string; status: string; discovered: number; evaluated: number; new_matches: number; shortlisted: number; progress: Record<string, { status: string; found: number; error: string | null }>; error: string | null }
let run = await j(r) as RunT
assert(r.status === 202 && run.status === 'queued', 'sourcing run queued in the background')
const runT0 = Date.now()
while (!['ready_for_review', 'partially_completed', 'failed', 'cancelled'].includes(run.status) && Date.now() - runT0 < (aiLive ? 15 * 60_000 : 60_000)) { await sleep(aiLive ? 3000 : 500); run = (await (await api(`/api/admin/scraping/runs/${run.id}`)).json()) as RunT }
assert(run.status === 'partially_completed' && run.progress.linkedin.status === 'skipped' && /authorization required/.test(run.progress.linkedin.error ?? ''), `run finished as ${run.status}: LinkedIn skipped with the reason recorded, internal sources searched`)
assert(run.progress.talent_db.status === 'done' && run.discovered >= 1 && run.evaluated >= 1, `internal database found ${run.discovered} profile(s) and evaluated ${run.evaluated}`)
type MatchT = { id: string; name: string; status: string; source_id: string; candidate_id: string | null; profile_url: string | null; overall_score: string | null; semantic: { score: number } | null; is_new: boolean; duplicate_of: string | null; has_applied: boolean; skills: string[] }
const results = await (await api(`/api/admin/scraping/runs/${run.id}/results`)).json() as { items: MatchT[]; total: number }
const mine = results.items.find((m) => m.candidate_id === detail.candidate_id)
assert(mine && mine.source_id === 'talent_db' && mine.profile_url === `/admin/candidates/${detail.candidate_id}` && Number(mine.overall_score) >= 40, `the applicant is found by the database source with a genuine internal profile link and an explainable score (${mine?.overall_score})`)
if (embedLive) assert(mine!.semantic && mine!.semantic.score > 0, 'semantic signal attached to the sourced match')
const dupRow = (await (await api(`/api/admin/scraping/runs/${run.id}/results?duplicates=true`)).json() as { items: MatchT[] }).items.find((m) => m.candidate_id === detail.candidate_id && m.source_id === 'talent_pool')
assert(!results.items.some((m) => m.source_id === 'talent_pool' && m.candidate_id === detail.candidate_id) || dupRow?.duplicate_of, 'the same candidate from two internal sources is deduplicated by identifier, not by name')
const md = await (await api(`/api/admin/scraping/matches/${mine!.id}`)).json() as { evaluation: { matched: unknown[]; summary: string } | null; reviews: unknown[]; usage_restrictions: string | null }
assert(md.evaluation && md.evaluation.summary.length > 0 && typeof md.usage_restrictions === 'string', 'match detail carries the explainable evaluation and the source data-use terms')
assert((await api(`/api/admin/scraping/matches/${mine!.id}/review`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'contacted' }) })).status === 409, 'cannot mark contacted before shortlist and contact approval')
r = await api(`/api/admin/scraping/matches/${mine!.id}/shortlist`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ note: 'Strong Node.js background' }) })
let sm = await j(r) as MatchT & { reviews: { action: string; reviewer_email: string | null }[] }
assert(r.status === 200 && sm.status === 'shortlisted' && sm.reviews[0].action === 'shortlisted' && sm.reviews[0].reviewer_email === email, 'recruiter shortlists with note; reviewer and time recorded')
sm = await j(await api(`/api/admin/scraping/matches/${mine!.id}/review`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'contact_approved' }) })) as typeof sm
assert(sm.status === 'contact_approved', 'contact approval is an explicit recruiter step')
sm = await j(await api(`/api/admin/scraping/matches/${mine!.id}/review`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'assign', recruiterId: meId }) })) as typeof sm
assert((sm as unknown as { assigned_recruiter_id: string }).assigned_recruiter_id === meId, 'recruiter assigned to the sourced candidate')
// listing the shortlist reconciles with real applications: this person genuinely applied, so the state becomes APPLIED (never set by the AI)
const shortlistAfter = await (await api(`/api/admin/scraping/shortlist?jobId=${job.id}`)).json() as { items: MatchT[] }
assert(shortlistAfter.items.find((m) => m.id === mine!.id)?.status === 'applied' && mine!.has_applied, 'shortlist lists the candidate, shown as applied because a real application exists')
const ov = await (await api('/api/admin/scraping/overview')).json() as { runs: number; profiles: number; evaluated: number; shortlisted: number; sources: { id: string; status: string }[] }
assert(ov.runs >= 2 && ov.profiles >= 1 && ov.evaluated >= 1 && ov.shortlisted >= 1 && ov.sources.length === 6, 'overview counters come from the database')
assert(((await (await api(`/api/admin/scraping/runs?jobId=${job.id}`)).json()) as { items: { id: string }[] }).items.some((x) => x.id === run.id), 'search history lists the run')
r = await api(`/api/admin/scraping/runs/${run.id}/complete`, { method: 'POST' })
assert(r.status === 200 && ((await j(r)) as RunT).status === 'completed', 'recruiter marks the run reviewed → completed')
r = await api('/api/admin/scraping/schedules', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jobId: job.id, frequency: 'daily', sources: ['talent_db'], criteria: crit.criteria, maxResults: 20, enabled: true }) })
const sched = await j(r) as { id: string; next_run_at: string | null }
assert(r.status === 201 && Boolean(sched.next_run_at), 'daily schedule created with a next run time')
assert((await api(`/api/admin/scraping/schedules/${sched.id}`, { method: 'DELETE' })).status === 204, 'schedule deleted')
r = await api('/api/admin/scraping/search', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jobId: job.id, sources: ['talent_db'], criteria: crit.criteria, maxResults: 5 }) })
const run2 = await j(r) as RunT
r = await api(`/api/admin/scraping/runs/${run2.id}/cancel`, { method: 'POST' })
assert(r.status === 200 && ['cancelled', 'queued', 'searching', 'normalizing', 'matching'].includes(((await j(r)) as RunT).status), 'cancel requested for a running/queued run')
let r2 = run2
for (let i = 0; i < 60 && !['cancelled', 'ready_for_review', 'partially_completed', 'failed'].includes(r2.status); i++) { await sleep(1000); r2 = (await (await api(`/api/admin/scraping/runs/${run2.id}`)).json()) as RunT }
assert(r2.status === 'cancelled' || r2.status === 'ready_for_review', `second run ended as ${r2.status} (cancelled, or it had already finished its only step)`)
assert((await api('/api/admin/scraping/search', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jobId: job.id, sources: ['bogus'], criteria: crit.criteria }) })).status === 400, 'unknown source rejected')

// ---- Talent Data Bank: website submission → durable record → processing stages → admin inbox → profile → search → lifecycle ----
let talentCid = ''
{
  const tfd = new FormData()
  for (const [k, v] of Object.entries({ fullName: 'E2E Talent Submitter', email: `talent-${stamp}@example.com`, phone: '+971 50 123 9876', location: 'Dubai, UAE', currentDesignation: 'Payroll Specialist', currentCompany: 'Example Payroll LLC', totalExperienceYears: '6', skills: 'Workday, Payroll, Excel', preferredLocation: 'Dubai', noticePeriod: '30_days', consentPrivacy: 'true', consentFutureRoles: 'true', clientKey: `e2e-${stamp}` })) tfd.set(k, v)
  assert((await fetch(base + '/api/talent/submissions', { method: 'POST', body: tfd })).status === 400, 'talent submission without a CV is rejected')
  tfd.set('resume', new Blob([pdf], { type: 'application/pdf' }), 'talent-cv.pdf')
  r = await fetch(base + '/api/talent/submissions', { method: 'POST', body: tfd })
  const receipt = await j(r) as { ok: boolean; reference: string; candidateReference: string; kind: string }
  assert(r.status === 201 && /^GCC-SUB-\d{6}$/.test(receipt.reference) && /^GCC-CAN-\d{6}$/.test(receipt.candidateReference), `talent submission accepted as ${receipt.reference} for ${receipt.candidateReference}`)
  r = await fetch(base + '/api/talent/submissions', { method: 'POST', body: tfd })
  assert(r.status === 200 && ((await j(r)) as { reference: string }).reference === receipt.reference, 'replaying the same clientKey returns the same submission (no duplicate record)')
  const pub = await (await fetch(base + `/api/talent/submissions/${receipt.reference}?email=talent-${stamp}@example.com`)).json() as { steps: { key: string; done: boolean }[] }
  assert(Array.isArray(pub.steps) && pub.steps.some((x) => x.key === 'received' && x.done === true), 'candidate can check their submission status with reference + email')
  assert((await fetch(base + `/api/talent/submissions/${receipt.reference}?email=wrong@example.com`)).status === 404, 'status lookup with the wrong email reveals nothing')

  type SubT = { id: string; reference: string; status: string; candidate_id: string; scan_status: string; storage_status: string; extraction_status: string; ai_status: string; index_status: string }
  const inbox = await (await api('/api/admin/talent/submissions?page=1')).json() as { items: SubT[] }
  const sub = inbox.items.find((x) => x.reference === receipt.reference)
  assert(sub && sub.storage_status === 'stored', 'submission appears in the admin inbox with its CV stored')
  const appSub = inbox.items.find((x) => x.candidate_id === detail.candidate_id)
  assert(appSub && (appSub as SubT & { kind: string }).kind === 'application', 'the earlier job application also produced a data-bank submission')

  type ProfileT = { candidate: { id: string; full_name: string; email: string; candidate_status: string; processing_status: string; current_designation: string | null; field_confidence: Record<string, { source: string }>; verified_fields: Record<string, unknown> }; skills: { skill: string; source: string }[]; resumes: { id: string; storage_status: string; version: number }[]; submissions: { reference: string; status: string }[]; events: { stage: string; status: string }[]; notes: { body: string }[]; tags: string[]; statusHistory: { to_status: string }[]; fieldHistory: { field: string; reason: string | null }[]; extraction: { structured_by: string | null } | null }
  const cid = sub!.candidate_id
  talentCid = cid
  let prof = await (await api(`/api/admin/talent/candidates/${cid}`)).json() as ProfileT
  assert(prof.candidate.current_designation === 'Payroll Specialist' && prof.candidate.field_confidence.current_designation?.source === 'form', 'form fields are on the master record with form provenance')
  assert(prof.skills.some((x) => x.skill === 'workday' && x.source === 'form'), 'declared skills are normalised and attributed to the form')
  const procT0 = Date.now()
  while (!['processed', 'needs_review', 'failed'].includes(prof.submissions.find((x) => x.reference === receipt.reference)?.status ?? '') && Date.now() - procT0 < (aiLive ? 12 * 60_000 : 60_000)) { await sleep(aiLive ? 3000 : 500); prof = (await (await api(`/api/admin/talent/candidates/${cid}`)).json()) as ProfileT }
  const finalSub = prof.submissions.find((x) => x.reference === receipt.reference)!
  assert(['processed', 'needs_review'].includes(finalSub.status), `processing pipeline finished (${finalSub.status}) within the time budget`)
  for (const stage of ['scan', 'text', 'profile', 'index', 'complete']) assert(prof.events.some((e) => e.stage === stage), `processing event recorded for stage "${stage}"`)
  assert(prof.candidate.current_designation === 'Payroll Specialist', 'AI extraction did not overwrite the candidate-declared designation')
  if (aiLive) assert(Boolean(prof.extraction?.structured_by) && prof.extraction?.structured_by !== 'heuristic' && prof.skills.some((x) => x.source === 'extracted'), `AI structured the CV (${prof.extraction?.structured_by}) and added extracted skills with provenance`)

  const found = await (await api('/api/admin/talent/candidates/query', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ skills: ['Workday', 'payroll'], minExperience: 5, location: 'Dubai', noticePeriod: ['30_days'] }) })).json() as { items: { id: string }[]; total: number }
  assert(found.items.some((x) => x.id === cid), 'server-side filters (skills AND, experience, location, notice period) find the candidate')
  const kw = await (await api('/api/admin/talent/candidates/query', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ q: 'payroll specialist', sort: 'relevance' }) })).json() as { items: { id: string }[] }
  assert(kw.items.some((x) => x.id === cid), 'keyword search with relevance ranking finds the candidate')
  assert((await api('/api/admin/talent/candidates/query', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ status: ['nonsense'] }) })).status === 400, 'invalid filter values are rejected by the schema')

  r = await api(`/api/admin/talent/candidates/${cid}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ current_designation: 'Senior Payroll Specialist', industries: ['Financial Services'] }) })
  const upd = await j(r) as { updated: string[]; profile: ProfileT }
  assert(r.status === 200 && upd.updated.includes('current_designation') && upd.profile.candidate.verified_fields.current_designation && upd.profile.candidate.field_confidence.current_designation.source === 'manual', 'manual edit marks the field verified with manual provenance')
  assert(upd.profile.fieldHistory.some((h) => h.field === 'current_designation'), 'field change is recorded in the field history')
  r = await api(`/api/admin/talent/candidates/${cid}/status`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ status: 'shortlisted', note: 'Strong payroll background' }) })
  assert(r.status === 200 && ((await j(r)) as { to: string }).to === 'shortlisted', 'candidate lifecycle status changed by a recruiter')
  assert((await api(`/api/admin/talent/candidates/${cid}/notes`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ body: 'E2E note' }) })).status === 201, 'note added')
  assert((await api(`/api/admin/talent/candidates/${cid}/tags`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tag: 'E2E Pool Tag' }) })).status === 201, 'tag added')
  r = await api('/api/admin/talent/pools', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: `E2E Pool ${stamp}` }) })
  const pool = await j(r) as { id: string }
  assert(r.status === 201 && (await api(`/api/admin/talent/pools/${pool.id}/members`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ candidateId: cid, member: true }) })).status === 204, 'talent pool created and candidate added')
  prof = (await (await api(`/api/admin/talent/candidates/${cid}`)).json()) as ProfileT
  assert(prof.candidate.candidate_status === 'shortlisted' && prof.statusHistory[0].to_status === 'shortlisted' && prof.notes.some((n) => n.body === 'E2E note') && prof.tags.includes('e2e pool tag'), 'profile reflects status history, note and normalised tag')
  const byPool = await (await api('/api/admin/talent/candidates/query', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ poolId: pool.id, tags: ['e2e pool tag'], status: ['shortlisted'] }) })).json() as { items: { id: string }[] }
  assert(byPool.items.some((x) => x.id === cid), 'pool, tag and status filters combine')
  const tov = await (await api('/api/admin/talent/overview')).json() as { totals: { active: number }; byStatus: Record<string, number>; capabilities: { worker: boolean } }
  assert(tov.totals.active >= 2 && (tov.byStatus.shortlisted ?? 0) >= 1 && typeof tov.capabilities.worker === 'boolean', 'talent overview metrics come from the database with live capability flags')
  const txt = await (await api(`/api/admin/talent/candidates/${cid}/text`)).json() as { raw_text: string }
  assert(txt.raw_text.length > 50, 'extracted CV text is available to authorised staff')
}

// ---- Integrations: dashboard-managed settings → validated → applied live (no restart) → checked → audited → reset ----
type CatT = { mode: string; dedicatedKey: boolean; integrations: { id: string; status: string; detail: string | null; checks: { name: string; ok: boolean }[]; fields: { key: string; kind: string; source: string; set: boolean; value: string | null }[]; lastChangedBy: string | null }[] }
const cat0 = (await (await api('/api/admin/integrations')).json() as { settings: CatT }).settings
assert(cat0.mode === 'db' && cat0.integrations.map((i) => i.id).join() === 'ai,email,google,storage,google_drive,sourcing_feed,linkedin,naukri', 'integrations catalogue lists the eight managed integrations (dashboard mode)')
assert(cat0.integrations.every((i) => i.fields.filter((f) => f.kind === 'secret').every((f) => f.value === null)), 'secret values are never returned to the browser')
if (cat0.integrations.find((i) => i.id === 'sourcing_feed')!.fields.some((f) => f.source === 'dashboard')) await api('/api/admin/integrations/sourcing_feed/reset', { method: 'POST' })
const feed = createServer((rq, rs) => { if (rq.url === '/health') { rs.writeHead(rq.headers.authorization === 'Bearer e2e-token' ? 200 : 401); return rs.end('{}') } rs.writeHead(404); rs.end() })
await new Promise<void>((ok) => feed.listen(0, '127.0.0.1', () => ok()))
const feedUrl = `http://127.0.0.1:${(feed.address() as { port: number }).port}`
r = await api('/api/admin/integrations/sourcing_feed', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ values: { SOURCING_FEED_URL: feedUrl, SOURCING_FEED_TOKEN: 'e2e-token', SOURCING_FEED_NAME: 'E2E feed' } }) })
let saved = await j(r) as { changed: string[]; result: { status: string; detail: string }; catalog: CatT }
assert(r.status === 200 && saved.result.status === 'connected' && saved.changed.length === 3, `licensed feed saved from the dashboard and verified live: ${saved.result.detail}`)
const feedView = saved.catalog.integrations.find((i) => i.id === 'sourcing_feed')!
assert(feedView.fields.find((f) => f.key === 'SOURCING_FEED_URL')?.source === 'dashboard' && feedView.fields.find((f) => f.key === 'SOURCING_FEED_TOKEN')?.set === true && feedView.fields.find((f) => f.key === 'SOURCING_FEED_TOKEN')?.value === null && feedView.lastChangedBy === email, 'catalogue shows dashboard as the source, the secret as set but hidden, and who changed it')
assert((await (await api('/api/admin/scraping/sources?fresh=true')).json() as { id: string; status: string }[]).find((x) => x.id === 'licensed_feed')?.status === 'connected', 'the Scraping module sees the new source as connected without a restart')
r = await api('/api/admin/integrations/sourcing_feed', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ values: { SOURCING_FEED_TOKEN: '' } }) })
saved = await j(r) as typeof saved
assert(r.status === 200 && saved.changed.length === 0 && saved.result.status === 'connected', 'an empty secret keeps the stored token')
saved = await j(await api('/api/admin/integrations/sourcing_feed', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ values: { SOURCING_FEED_TOKEN: 'wrong' } }) })) as typeof saved
assert(saved.result.status === 'error' && /401/.test(saved.result.detail), 'a rejected credential is reported as an error, never as connected')
assert((await api('/api/admin/integrations/ai', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ values: { AI_TIMEOUT_MS: 'soon' } }) })).status === 400, 'field validation (number)')
assert((await api('/api/admin/integrations/storage', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ values: { RESUME_STORAGE_PROVIDER: 's3' } }) })).status === 400, 'cross-field validation: s3 without bucket/keys is refused and nothing is applied')
assert((await api('/api/admin/integrations/ai', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ values: { EMAIL_FROM: 'x@y.z' } }) })).status === 400, 'a key that belongs to another integration is refused')
const tested = await j(await api('/api/admin/integrations/ai/test', { method: 'POST' })) as { status: string; checks: { name: string; ok: boolean; detail: string }[] }
assert(tested.status === (aiLive ? 'connected' : 'not_configured') || tested.status === 'error', `AI connection test runs a real check (${tested.status}: ${tested.checks.map((c) => `${c.name} ${c.ok ? 'ok' : 'FAIL'}`).join(', ') || 'no backend'})`)
const synced = await j(await api('/api/admin/integrations/sync', { method: 'POST' })) as { results: Record<string, { status: string }> }
assert(Object.keys(synced.results).length === 8 && synced.results.storage.status === 'connected', 'Sync all re-checks every integration (storage probe is real)')
r = await api('/api/admin/integrations/sourcing_feed/reset', { method: 'POST' })
saved = await j(r) as typeof saved
assert(r.status === 200 && saved.changed.length === 3 && saved.result.status === 'not_configured', 'Reset to environment removes the dashboard values and re-checks')
assert((await (await api('/api/admin/scraping/sources?fresh=true')).json() as { id: string; status: string }[]).find((x) => x.id === 'licensed_feed')?.status === 'authorization_required', 'the Scraping module reflects the reset immediately')
feed.close()

// ---- RBAC: a viewer cannot decide, a recruiter cannot manage the team ----
r = await api('/api/admin/team', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: `viewer-${stamp}@example.com`, name: 'E2E Viewer', role: 'viewer' }) })
const member = await j(r) as { id: string; tempPassword: string }
assert(r.status === 201 && member.tempPassword.length >= 12, 'team member created with one-time password')
const adminCookie = cookie; cookie = ''
r = await api('/api/admin/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: `viewer-${stamp}@example.com`, password: member.tempPassword }) })
assert(r.status === 200, 'viewer can log in')
assert((await api(`/api/admin/applications/${app.applicationId}/decision`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ decision: 'rejected' }) })).status === 403, 'viewer cannot record decisions')
assert((await api('/api/admin/team')).status === 403, 'viewer cannot list team')
assert((await api(`/api/admin/resumes/${detail.resume_id}/download`)).status === 403, 'viewer cannot download resumes')
assert((await api('/api/admin/pipeline')).status === 200, 'viewer can read the pipeline')
assert((await upload('E2E-viewer.pdf', jdPdf)).status === 403, 'viewer cannot upload job descriptions')
assert((await api('/api/admin/integrations')).status === 200 && (await api('/api/admin/integrations/sourcing_feed', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ values: { SOURCING_FEED_NAME: 'x' } }) })).status === 403 && (await api('/api/admin/integrations/sync', { method: 'POST' })).status === 403, 'viewer can read integration status but cannot change or sync settings')
assert((await api('/api/admin/scraping/overview')).status === 200 && (await api('/api/admin/scraping/search', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jobId: job.id, sources: ['talent_db'], criteria: crit.criteria }) })).status === 403 && (await api(`/api/admin/scraping/matches/${mine!.id}/shortlist`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status === 403, 'viewer can read sourcing but cannot start runs or shortlist')
assert((await api(`/api/admin/jobs/${jdJobId}/status`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ status: 'published' }) })).status === 403, 'viewer cannot publish jobs')
assert((await api(`/api/admin/talent/candidates/${talentCid}`)).status === 200 && (await api(`/api/admin/talent/candidates/${talentCid}/status`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ status: 'hired' }) })).status === 403 && (await api(`/api/admin/talent/candidates/${talentCid}/text`)).status === 403, 'viewer can read a talent profile but cannot change its status or read CV text')
await api('/api/admin/auth/logout', { method: 'POST' })
cookie = adminCookie
await api(`/api/admin/team/${member.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ is_active: false }) })

// ---- Workforce 360 foundation (Phase 1): modules, legal entities, multi-role users, role ceiling, HR workspace ----
type FeatT = { items: { key: string; enabled: boolean }[] }
const feats = await (await api('/api/admin/features')).json() as FeatT
assert(feats.items.length === 15 && feats.items.find((f) => f.key === 'hr_workspace')?.enabled === true && feats.items.find((f) => f.key === 'payroll')?.enabled === false, 'fifteen module switches listed; HR workspace on, payroll off by default')
r = await api('/api/admin/features/attribution', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled: true }) })
assert(r.status === 200 && ((await j(r)) as { enabled: boolean }).enabled === true, 'super admin can switch a module on')
assert((await api('/api/admin/features/attribution', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled: false }) })).status === 200, 'and off again')
assert((await api('/api/admin/features/not_a_module', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled: true }) })).status === 404, 'unknown module keys are refused')
r = await api('/api/admin/org/entities', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: `E2E-${String(stamp).slice(-5)}`, name: 'E2E Dyau Test Entity', country: 'in', currency: 'inr', city: 'Bengaluru' }) })
const entity = await j(r) as { id: string; code: string; country: string; currency: string }
assert(r.status === 201 && entity.country === 'IN' && entity.currency === 'INR', 'legal entity created with normalised country and currency')
assert((await api('/api/admin/org/entities', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: entity.code, name: 'dup', country: 'IN', currency: 'INR' }) })).status === 409, 'duplicate entity code rejected')
r = await api(`/api/admin/org/entities/${entity.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ taxId: '29ABCDE1234F1Z5' }) })
assert(r.status === 200 && ((await j(r)) as { tax_id: string }).tax_id === '29ABCDE1234F1Z5', 'legal entity updated')
r = await api('/api/admin/team', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: `hr-${stamp}@example.com`, name: 'E2E HR Manager', role: 'hr_manager', roles: ['recruiter'] }) })
const hr = await j(r) as { id: string; tempPassword: string }
assert(r.status === 201, 'HR manager created with an additional recruiter role')
assert((await api(`/api/admin/org/users/${hr.id}/scopes`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ entityIds: [entity.id] }) })).status === 200, 'HR manager scoped to the entity')
r = await api('/api/admin/team', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: `emp-${stamp}@example.com`, name: 'E2E Employee', role: 'employee' }) })
const emp = await j(r) as { id: string; tempPassword: string }
assert(r.status === 201, 'portal-only (employee) account created')
const superCookie = cookie; cookie = ''
r = await api('/api/admin/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: `emp-${stamp}@example.com`, password: emp.tempPassword }) })
assert(r.status === 403 && /no workspace/.test(((await j(r)) as { error: string }).error), 'portal-only account is refused at the admin sign-in with a clear message')
cookie = ''
r = await api('/api/admin/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: `hr-${stamp}@example.com`, password: hr.tempPassword }) })
const hrLogin = await j(r) as { user: { roles: string[] }; workspace: string }
assert(r.status === 200 && hrLogin.workspace === '/admin/hr' && hrLogin.user.roles.includes('hr_manager') && hrLogin.user.roles.includes('recruiter'), 'HR manager signs in, lands on the HR workspace, holds both roles')
const hrMe = await (await api('/api/admin/auth/me')).json() as { user: { roles: string[] } }
assert(hrMe.user.roles.length === 2, '/auth/me reports every held role')
const hrOv = await api('/api/admin/hr/overview')
const ovBody = await j(hrOv) as { counts: { open_requirements: number; talent_bank: number }; mine: { my_open_applications: number }; stages: unknown[] }
assert(hrOv.status === 200 && typeof ovBody.counts.open_requirements === 'number' && typeof ovBody.counts.talent_bank === 'number' && typeof ovBody.mine.my_open_applications === 'number', 'HR overview returns live counts and the personal row')
assert((await api('/api/admin/applications?assignedTo=me')).status === 200, 'applications can be filtered to the signed-in recruiter')
assert((await api('/api/admin/org/entities')).status === 200, 'HR manager reads legal entities')
assert((await api('/api/admin/team')).status === 200, 'HR manager lists the team')
assert((await api('/api/admin/team', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: `x-${stamp}@example.com`, name: 'E2E Escalation', role: 'admin' }) })).status === 403, 'HR manager cannot create an administrator (role ceiling)')
assert((await api('/api/admin/team', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: `x-${stamp}@example.com`, name: 'E2E Escalation', role: 'recruiter', roles: ['finance_manager'] }) })).status === 403, 'nor smuggle a finance role in as an additional role')
assert((await api(`/api/admin/team/${member.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ roles: ['interviewer'] }) })).status === 200, 'HR manager adds an interviewer role to the viewer account')
assert((await api(`/api/admin/team/${member.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ role: 'admin' }) })).status === 403, 'but cannot promote anyone to administrator')
assert((await api('/api/admin/integrations/sourcing_feed', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ values: { SOURCING_FEED_NAME: 'x' } }) })).status === 403, 'HR manager cannot change integrations')
assert((await api('/api/admin/features/payroll', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled: true }) })).status === 403, 'HR manager cannot switch modules')
assert((await api(`/api/admin/applications/${app.applicationId}/decision`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ decision: 'hold', reason: 'e2e hr hold' }) })).status !== 403, 'HR manager can record screening decisions')
await api('/api/admin/auth/logout', { method: 'POST' })
cookie = superCookie
r = await api('/api/admin/features/hr_workspace', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled: false }) })
assert(r.status === 200 && (await api('/api/admin/hr/overview')).status === 403, 'switching the HR workspace off darkens its API')
assert((await api('/api/admin/features/hr_workspace', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled: true }) })).status === 200 && (await api('/api/admin/hr/overview')).status === 200, 'and on again restores it')
// ---- Workforce 360 Phase 2: ownership (first touch), referral links, recruiter uploads, placements, AI drafts ----
const superId = ((await (await api('/api/admin/auth/me')).json()) as { user: { id: string } }).user.id
assert((await api('/api/admin/placements')).status === 403, 'placements API is dark while the attribution module is off')
assert((await api('/api/admin/features/attribution', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled: true }) })).status === 200, 'attribution module switched on')
type AttrT = { sourced_by: string | null; acquisition_channel: string | null; sourced_by_name: string | null; referral_label: string | null; history: { kind: string; reason: string | null }[]; placements: { id: string; reference: string }[] }
type PlacementT = { id: string; reference: string; application_id: string | null; status: string; engagement_type: string; sourcing_recruiter_id: string | null; closing_recruiter_id: string | null; credit_split: { sourcing: number; closing: number } }
// the hire recorded earlier in this run created its placement automatically
const plist = await (await api('/api/admin/placements?limit=100')).json() as { items: PlacementT[]; total: number }
const autoPl = plist.items.find((p) => p.application_id === app.applicationId)
assert(Boolean(autoPl) && autoPl!.status === 'confirmed' && autoPl!.engagement_type === 'permanent' && autoPl!.closing_recruiter_id === superId && autoPl!.sourcing_recruiter_id === null && autoPl!.credit_split.sourcing === 50, 'marking an application hired created a placement: permanent, confirmed, closed by the acting admin, no sourcing credit for a website applicant')
assert(/^GCC-PLC-\d{6}$/.test(autoPl!.reference), `placement carries a sequential reference (${autoPl!.reference})`)
const appAttr = await (await api(`/api/admin/talent/candidates/${cands.items[0].id}/attribution`)).json() as AttrT
assert(appAttr.acquisition_channel === 'job_application' && appAttr.sourced_by === null && appAttr.history.length === 1 && appAttr.history[0].kind === 'system' && appAttr.placements.some((p) => p.id === autoPl!.id), 'the applicant\'s first touch is the job application, recorded by the system, and the placement is linked')
// referral link → a new candidate submitting through it is credited to the recruiter; a second submission does not change ownership
r = await api('/api/admin/referrals', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ label: `E2E LinkedIn post ${stamp}` }) })
const link = await j(r) as { id: string; token: string; uses: number }
assert(r.status === 201 && link.token.length >= 16 && link.uses === 0, 'referral link created')
const fdRef = new FormData(); for (const [k, v] of Object.entries({ fullName: 'E2E Referred Candidate', email: `referred-${stamp}@example.com`, consentPrivacy: 'true', referral: link.token })) fdRef.set(k, v); fdRef.set('resume', new Blob([pdf], { type: 'application/pdf' }), 'cv.pdf')
r = await fetch(base + '/api/talent/submissions', { method: 'POST', body: fdRef })
assert(r.status === 201, 'public submission through a referral link accepted')
const referred = (await (await api(`/api/admin/talent/candidates/query`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ q: `referred-${stamp}@example.com`, page: 1, limit: 5 }) })).json() as { items: { id: string }[] }).items[0]
const refAttr = await (await api(`/api/admin/talent/candidates/${referred.id}/attribution`)).json() as AttrT
assert(refAttr.acquisition_channel === 'referral' && refAttr.sourced_by === superId && refAttr.referral_label === `E2E LinkedIn post ${stamp}`, 'referred candidate is credited to the link\'s recruiter with the link label')
const fdRef2 = new FormData(); for (const [k, v] of Object.entries({ fullName: 'E2E Referred Candidate', email: `referred-${stamp}@example.com`, consentPrivacy: 'true', referral: link.token })) fdRef2.set(k, v); fdRef2.set('resume', new Blob([pdf], { type: 'application/pdf' }), 'cv.pdf')
await fetch(base + '/api/talent/submissions', { method: 'POST', body: fdRef2 })
const links = await (await api('/api/admin/referrals')).json() as { items: { id: string; uses: number }[]; origin: string }
assert(links.items.find((l) => l.id === link.id)?.uses === 1, 'a repeat submission by the same person does not count as a new referral')
assert((await api(`/api/admin/referrals/${link.id}/active`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ active: false }) })).status === 200, 'referral link deactivated')
const fdRef3 = new FormData(); for (const [k, v] of Object.entries({ fullName: 'E2E Late Referral', email: `referred-late-${stamp}@example.com`, consentPrivacy: 'true', referral: link.token })) fdRef3.set(k, v); fdRef3.set('resume', new Blob([pdf], { type: 'application/pdf' }), 'cv.pdf')
assert((await fetch(base + '/api/talent/submissions', { method: 'POST', body: fdRef3 })).status === 201, 'a dead link still accepts the CV (the candidate is never turned away)')
const late = (await (await api(`/api/admin/talent/candidates/query`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ q: `referred-late-${stamp}@example.com`, page: 1, limit: 5 }) })).json() as { items: { id: string }[] }).items[0]
assert(((await (await api(`/api/admin/talent/candidates/${late.id}/attribution`)).json()) as AttrT).acquisition_channel === 'website', 'but without credit: the first touch is the public portal')
// recruiter upload: same intake, credited to the uploader, no candidate email
const fdUp = new FormData(); for (const [k, v] of Object.entries({ fullName: 'E2E Uploaded Candidate', email: `uploaded-${stamp}@example.com`, consentConfirmed: 'true', currentDesignation: 'Payroll Specialist' })) fdUp.set(k, v); fdUp.set('resume', new Blob([pdf], { type: 'application/pdf' }), 'cv.pdf')
r = await api('/api/admin/talent/candidates/upload', { method: 'POST', body: fdUp })
const up = await j(r) as { candidateId: string; submissionId: string; reference: string }
assert(r.status === 201 && /^GCC-SUB-/.test(up.reference), 'recruiter uploaded a CV on a candidate\'s behalf')
const upAttr = await (await api(`/api/admin/talent/candidates/${up.candidateId}/attribution`)).json() as AttrT
assert(upAttr.acquisition_channel === 'recruiter_upload' && upAttr.sourced_by === superId, 'uploaded candidate is credited to the uploading recruiter')
const upMail = await (await api(`/api/admin/communications/deliveries?relatedId=${up.submissionId}`)).json() as { items: unknown[] }
assert(upMail.items.length === 0, 'no confirmation email is sent to a candidate whose CV a recruiter uploaded')
const fdUpNoConsent = new FormData(); for (const [k, v] of Object.entries({ fullName: 'E2E No Consent', email: `noconsent-${stamp}@example.com` })) fdUpNoConsent.set(k, v); fdUpNoConsent.set('resume', new Blob([pdf], { type: 'application/pdf' }), 'cv.pdf')
assert((await api('/api/admin/talent/candidates/upload', { method: 'POST', body: fdUpNoConsent })).status === 400, 'the upload is refused without the representation confirmation')
// ownership correction: HR managers and admins only, always with a reason, always in the history
assert((await api(`/api/admin/talent/candidates/${up.candidateId}/attribution`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sourcedBy: null, reason: 'x' }) })).status === 400, 'a correction needs a real reason')
const hrCookieSaved = cookie; cookie = ''
r = await api('/api/admin/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: `hr-${stamp}@example.com`, password: hr.tempPassword }) })
assert(r.status === 200, 'HR manager signs in again')
r = await api(`/api/admin/talent/candidates/${up.candidateId}/attribution`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sourcedBy: hr.id, reason: 'e2e: credit belongs to the HR manager who met the candidate first' }) })
const corrected = await j(r) as AttrT
assert(r.status === 200 && corrected.sourced_by === hr.id && corrected.history[0].kind === 'correction' && corrected.history.length === 2, 'HR manager corrected the sourcing credit; the change and its reason are in the history')
assert((await api(`/api/admin/talent/candidates/${up.candidateId}/assign`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ recruiterId: hr.id }) })).status === 200, 'HR manager assigned themself as the working recruiter')
assert((await api('/api/admin/referrals?all=true')).status === 200 && ((await (await api('/api/admin/referrals?all=true')).json()) as { items: { id: string }[] }).items.some((l) => l.id === link.id), 'HR manager sees everyone\'s referral links')
await api('/api/admin/auth/logout', { method: 'POST' })
cookie = ''
await api(`/api/admin/team/${member.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ is_active: true }) })
cookie = hrCookieSaved
await api(`/api/admin/team/${member.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ is_active: true }) })
cookie = ''
r = await api('/api/admin/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: `viewer-${stamp}@example.com`, password: member.tempPassword }) })
assert(r.status === 200, 'viewer (now also interviewer) signs in')
assert((await api(`/api/admin/talent/candidates/${up.candidateId}/attribution`)).status === 200, 'viewer can read who sourced a candidate')
assert((await api(`/api/admin/talent/candidates/${up.candidateId}/attribution`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sourcedBy: null, reason: 'viewer tries to erase credit' }) })).status === 403, 'viewer cannot correct ownership')
assert((await api('/api/admin/referrals', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ label: 'E2E viewer link' }) })).status === 403, 'viewer cannot create referral links')
assert((await api(`/api/admin/placements/${autoPl!.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ status: 'cancelled' }) })).status === 403, 'viewer cannot edit placements')
await api('/api/admin/auth/logout', { method: 'POST' })
cookie = hrCookieSaved
await api(`/api/admin/team/${member.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ is_active: false }) })
// placements: credit changes need a reason; the sourcing credit on the placement is frozen at hire time
assert((await api(`/api/admin/placements/${autoPl!.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ creditSplit: { sourcing: 70, closing: 30 } }) })).status === 400, 'changing a credit split without a reason is refused')
r = await api(`/api/admin/placements/${autoPl!.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ creditSplit: { sourcing: 70, closing: 30 }, sourcingRecruiterId: hr.id, status: 'started', startDate: '2026-12-01', reason: 'e2e: agreed split after review' }) })
const patched = await j(r) as PlacementT
assert(r.status === 200 && patched.credit_split.sourcing === 70 && patched.sourcing_recruiter_id === hr.id && patched.status === 'started', 'placement updated with a reason')
assert((await api(`/api/admin/placements/${autoPl!.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ creditSplit: { sourcing: 70, closing: 40 }, reason: 'bad maths' }) })).status === 400, 'splits must add up to 100')
r = await api('/api/admin/placements', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ candidateId: up.candidateId, jobId: job.id, engagementType: 'contract_staffing', creditSplit: { sourcing: 100, closing: 0 }, notes: 'e2e manual placement' }) })
const manual = await j(r) as PlacementT
assert(r.status === 201 && manual.sourcing_recruiter_id === hr.id && manual.engagement_type === 'contract_staffing', 'a manual placement freezes the candidate\'s current sourcing credit')
const mySummary = await (await api('/api/admin/attribution/me')).json() as { sourced: number; closing_credits: number; active_links: number }
assert(mySummary.sourced >= 1 && mySummary.closing_credits >= 1 && mySummary.active_links >= 0, 'recruiter summary counts sourced candidates and placement credits')
// AI drafts (only when a model is configured): summary on the candidate, interview questions on the application
if (aiLive) {
  r = await api(`/api/admin/talent/candidates/${talentCid}/summary`, { method: 'POST' })
  const summary = await j(r) as { summary: string; model: string; strengths: string[] }
  assert(r.status === 200 && summary.summary.length > 20 && summary.model.length > 0, `AI drafted a candidate summary (${summary.model})`)
  assert(((await (await api(`/api/admin/talent/candidates/${talentCid}`)).json()) as { candidate: { ai_summary: { summary: string } | null } }).candidate.ai_summary?.summary === summary.summary, 'the draft is stored on the profile with its model and time')
  r = await api(`/api/admin/applications/${app.applicationId}/interview-questions`, { method: 'POST' })
  const qset = await j(r) as { questions: { question: string; dimension: string }[]; model: string }
  assert(r.status === 201 && qset.questions.length >= 3 && qset.questions.every((q) => q.question.length > 10), `AI drafted ${qset.questions.length} interview questions`)
  assert(((await (await api(`/api/admin/applications/${app.applicationId}/interview-questions`)).json()) as { items: unknown[] }).items.length >= 1, 'question sets are listed on the application')
} else {
  assert((await api(`/api/admin/talent/candidates/${talentCid}/summary`, { method: 'POST' })).status === 400, 'without a model the AI draft is refused with a clear message (never faked)')
}
// ---- Workforce 360 Phase 3: clients, regional entities, contacts, contracts, rate cards, purchase orders, projects, reminders ----
cookie = superCookie
const json = (body: unknown, method = 'POST') => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
const plusDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10)
await api('/api/admin/features/clients', json({ enabled: false }, 'PUT'))
assert((await api('/api/admin/clients')).status === 403, 'clients API is dark while the module is off')
assert((await api('/api/admin/features/clients', json({ enabled: true }, 'PUT'))).status === 200 && (await api('/api/admin/features/projects', json({ enabled: true }, 'PUT'))).status === 200, 'clients and projects modules switched on')
// an employer enquiry from the public site becomes a prospect client with its primary contact
r = await fetch(base + '/api/employer-enquiries', json({ name: 'E2E Hiring Lead', company: `E2E Petrochem ${stamp}`, email: `hiring-${stamp}@example.com`, phone: '+971500000000', location: 'Abu Dhabi', roles: 'Process engineers, 3 roles', details: 'Q1 ramp-up' }))
const enq = await j(r) as { id: string }
assert(r.status === 201, 'employer enquiry submitted from the public site')
r = await api(`/api/admin/clients/from-enquiry/${enq.id}`, { method: 'POST' })
type ClientT = { id: string; reference: string; name: string; status: string; currency: string; payment_terms_days: number; entities: { id: string; name: string }[]; contacts: { name: string; email: string; is_primary: boolean; roles: string[] }[]; active_contracts: number; open_projects: number; open_requirements: number }
const client = await j(r) as ClientT
assert(r.status === 201 && /^GCC-CLI-\d{6}$/.test(client.reference) && client.status === 'prospect' && client.contacts[0]?.is_primary && client.contacts[0].email === `hiring-${stamp}@example.com`, `enquiry converted to client ${client.reference} with its primary contact`)
assert((await api(`/api/admin/clients/from-enquiry/${enq.id}`, { method: 'POST' })).status === 409, 'converting the same enquiry twice is refused')
assert((await api('/api/admin/clients', json({ name: `e2e petrochem ${stamp}`, currency: 'AED' }))).status === 409, 'duplicate client names are refused case-insensitively')
r = await api(`/api/admin/clients/${client.id}`, json({ name: client.name, industry: 'Oil & gas', country: 'ae', city: 'Abu Dhabi', paymentTermsDays: 45, currency: 'aed', status: 'active', taxId: '100123456700003' }, 'PUT'))
const client2 = await j(r) as ClientT & { country: string; tax_id: string }
assert(r.status === 200 && client2.status === 'active' && client2.country === 'AE' && client2.currency === 'AED' && client2.payment_terms_days === 45, 'client profile updated with normalised country and currency')
r = await api(`/api/admin/clients/${client.id}/entities`, json({ name: 'E2E Petrochem KSA', country: 'sa', city: 'Dammam', currency: 'SAR', isBillingDefault: true }))
const cEnt = await j(r) as { id: string; country: string; is_billing_default: boolean }
assert(r.status === 201 && cEnt.country === 'SA' && cEnt.is_billing_default, 'regional client entity added as billing default')
r = await api(`/api/admin/clients/${client.id}/contacts`, json({ name: 'E2E Billing Contact', email: `ap-${stamp}@example.com`, roles: ['billing', 'authorized'], clientEntityId: cEnt.id }))
assert(r.status === 201 && ((await j(r)) as { roles: string[] }).roles.includes('billing'), 'billing contact added to the regional entity')
assert((await api(`/api/admin/clients/${client.id}/contacts`, json({ name: 'E2E Bad Role', roles: ['ceo'] }))).status === 400, 'unknown contact roles are refused')
const cDetail = await (await api(`/api/admin/clients/${client.id}`)).json() as ClientT
assert(cDetail.entities.length === 1 && cDetail.contacts.length === 2, 'client detail lists entities and contacts')
// contracts: frozen commercial terms once active, effective-dated rate cards, purchase orders
type ContractT = { id: string; reference: string; status: string; end_date: string | null; placement_fee_minor: string | null; currency: string; legal_entity_code: string; timesheet_required: boolean; rateCards: { version: number; status: string; effective_from: string; effective_to: string | null; lines: { bill_rate_minor: string }[] }[]; purchaseOrders: { po_number: string }[] }
r = await api('/api/admin/contracts', json({ clientId: client.id, clientEntityId: cEnt.id, legalEntityId: entity.id, kind: 'msa', title: 'E2E Master Services Agreement', status: 'active', engagementType: 'contract_staffing', startDate: plusDays(-30), endDate: plusDays(40), renewalNoticeDays: 60, currency: 'AED', paymentTermsDays: 45, billingCycle: 'monthly', placementFee: '12500.50', guaranteeDays: 90 }))
const msa = await j(r) as ContractT
assert(r.status === 201 && /^GCC-CON-\d{6}$/.test(msa.reference) && msa.placement_fee_minor === '1250050' && msa.end_date === plusDays(40) && msa.legal_entity_code === entity.code, `contract ${msa.reference} created; fee stored in minor units, dates kept exactly`)
assert((await api('/api/admin/contracts', json({ clientId: client.id, legalEntityId: entity.id, kind: 'sow', title: 'E2E Bad Dates', currency: 'AED', startDate: '2026-06-01', endDate: '2026-05-01' }))).status === 400, 'a contract ending before it starts is refused')
assert((await api(`/api/admin/contracts/${msa.id}`, json({ currency: 'USD' }, 'PATCH'))).status === 409, 'commercial terms of an active contract are frozen (amendment required)')
r = await api(`/api/admin/contracts/${msa.id}`, json({ notes: 'renewal call booked' }, 'PATCH'))
const msa2 = await j(r) as ContractT
assert(r.status === 200 && msa2.status === 'active' && msa2.end_date === msa.end_date && msa2.timesheet_required === true, 'a notes-only patch leaves status, dates and flags untouched')
r = await api('/api/admin/contracts', json({ clientId: client.id, legalEntityId: entity.id, parentId: msa.id, kind: 'amendment', title: 'E2E Amendment 1 — rates', status: 'active', currency: 'AED', startDate: plusDays(0) }))
assert(r.status === 201 && ((await j(r)) as { parent_reference: string }).parent_reference === msa.reference, 'amendment recorded under the MSA')
r = await api(`/api/admin/contracts/${msa.id}/rate-cards`, json({ name: 'E2E 2026 rates', effectiveFrom: '2026-01-01', lines: [{ roleTitle: 'Process Engineer', unit: 'month', billRate: '18000.00', costRate: '12000.00' }, { roleTitle: 'Welder', unit: 'hour', billRate: '45.50', overtimeMultiplier: 1.5 }] }))
assert(r.status === 201 && ((await j(r)) as ContractT).rateCards[0].lines[0].bill_rate_minor === '1800000', 'rate card v1 published with rates in minor units')
r = await api(`/api/admin/contracts/${msa.id}/rate-cards`, json({ name: 'E2E 2027 rates', effectiveFrom: '2027-01-01', lines: [{ roleTitle: 'Process Engineer', unit: 'month', billRate: '19000.00' }] }))
const withCards = await j(r) as ContractT
const v1 = withCards.rateCards.find((c) => c.version === 1)!; const v2 = withCards.rateCards.find((c) => c.version === 2)!
assert(r.status === 201 && v1.status === 'superseded' && v1.effective_to === '2026-12-31' && v2.status === 'active' && v2.effective_to === null, 'rate card v2 supersedes v1 from its effective date; v1 history is kept')
assert((await api(`/api/admin/contracts/${msa.id}/rate-cards`, json({ name: 'E2E backdated', effectiveFrom: '2026-06-01', lines: [{ roleTitle: 'X', unit: 'hour', billRate: '1' }] }))).status === 400, 'a rate card cannot start before the current one')
assert(((await (await api(`/api/admin/contracts/${msa.id}/rate?role=Process%20Engineer&on=2026-06-01`)).json()) as { rate: { bill_rate_minor: string } }).rate.bill_rate_minor === '1800000', 'effective rate on 2026-06-01 comes from v1')
assert(((await (await api(`/api/admin/contracts/${msa.id}/rate?role=process%20engineer&on=2027-03-01`)).json()) as { rate: { bill_rate_minor: string } }).rate.bill_rate_minor === '1900000', 'effective rate on 2027-03-01 comes from v2 (role match is case-insensitive)')
r = await api('/api/admin/purchase-orders', json({ clientId: client.id, contractId: msa.id, poNumber: `E2E-PO-${stamp}`, amount: '250000', currency: 'AED', endDate: plusDays(20) }))
const po = await j(r) as { id: string; amount_minor: string; status: string }
assert(r.status === 201 && po.amount_minor === '25000000' && po.status === 'open', 'purchase order recorded in minor units')
assert((await api('/api/admin/purchase-orders', json({ clientId: client.id, poNumber: `E2E-PO-${stamp}`, amount: '1', currency: 'AED' }))).status === 409, 'duplicate PO number for the same client is refused')
assert((await api(`/api/admin/purchase-orders/${po.id}`, json({ notes: 'approved by AP' }, 'PATCH'))).status === 200, 'PO notes updated')
// projects: linked to client, contract and PO; anchored to a legal entity
type ProjectT = { id: string; reference: string; status: string; contract_reference: string; po_number: string; open_requirements: number }
r = await api('/api/admin/projects', json({ name: 'E2E Refinery Turnaround', clientId: client.id, clientEntityId: cEnt.id, legalEntityId: entity.id, contractId: msa.id, purchaseOrderId: po.id, projectManagerId: hr.id, engagementType: 'contract_staffing', currency: 'AED', country: 'ae', city: 'Ruwais', workMode: 'on_site', status: 'active', startDate: plusDays(-10), endDate: plusDays(5) }))
const project = await j(r) as ProjectT
assert(r.status === 201 && /^GCC-PRJ-\d{6}$/.test(project.reference) && project.contract_reference === msa.reference && project.po_number === `E2E-PO-${stamp}`, `project ${project.reference} created and linked to the MSA and PO`)
assert((await api('/api/admin/projects', json({ name: 'E2E Refinery Turnaround', clientId: client.id, legalEntityId: entity.id, engagementType: 'hourly', currency: 'AED' }))).status === 409, 'a second open project with the same name for the client is refused')
r = await api(`/api/admin/jobs/${job.id}`, json({ title: `E2E Senior Node.js Engineer ${stamp}`, location: 'Bengaluru', country: 'India', category: 'Technology', employmentType: 'permanent', summary: 'E2E test role (edited)', description: 'Build APIs with Node.js, TypeScript and PostgreSQL.', requiredSkills: ['Node.js', 'TypeScript', 'PostgreSQL'], preferredSkills: ['Docker', 'AWS'], minExperienceYears: 4, clientId: client.id, projectId: project.id }, 'PUT'))
assert(r.status === 200 && ((await j(r)) as { client_id: string; project_id: string }).client_id === client.id, 'the e2e requirement is tagged with the client and project')
const cAfter = await (await api(`/api/admin/clients/${client.id}`)).json() as ClientT
assert(cAfter.active_contracts === 2 && cAfter.open_projects === 1, 'client counts reflect its live contracts and projects')
assert(((await (await api(`/api/admin/projects?clientId=${client.id}`)).json()) as { items: ProjectT[] }).items.some((p) => p.id === project.id), 'projects list filters by client')
// commercial reminders: once per milestone per day, never duplicated
r = await api('/api/admin/clients/reminders/run', { method: 'POST' })
const run1 = await j(r) as { sent: number }
assert(r.status === 200 && run1.sent >= 3, `reminder sweep sent ${run1.sent} notifications (contract notice, PO and project expiry)`)
assert(((await j(await api('/api/admin/clients/reminders/run', { method: 'POST' }))) as { sent: number }).sent === 0, 'a second sweep the same day sends nothing')
const outlook = await (await api('/api/admin/clients/outlook')).json() as { contracts: { id: string }[]; purchaseOrders: { id: string }[]; projects: { id: string }[] }
assert(outlook.contracts.some((x) => x.id === msa.id) && outlook.purchaseOrders.some((x) => x.id === po.id) && outlook.projects.some((x) => x.id === project.id), 'the 60-day outlook lists the contract, PO and project')
// entity scoping: an operations manager scoped to another legal entity cannot see or create under this one
r = await api('/api/admin/org/entities', json({ code: `E2E-B${String(stamp).slice(-4)}`, name: 'E2E Other Entity', country: 'AE', currency: 'AED' }))
const otherEntity = await j(r) as { id: string }
r = await api('/api/admin/team', json({ email: `ops-${stamp}@example.com`, name: 'E2E Operations Manager', role: 'operations_manager' }))
const ops = await j(r) as { id: string; tempPassword: string }
assert(r.status === 201 && (await api(`/api/admin/org/users/${ops.id}/scopes`, json({ entityIds: [otherEntity.id] }, 'PUT'))).status === 200, 'operations manager created and scoped to the other entity')
cookie = ''
r = await api('/api/admin/auth/login', json({ email: `ops-${stamp}@example.com`, password: ops.tempPassword }))
assert(r.status === 200, 'operations manager signs in')
assert((await api(`/api/admin/contracts/${msa.id}`)).status === 404, 'a contract outside their entity scope is not found')
assert(!((await (await api(`/api/admin/contracts?clientId=${client.id}`)).json()) as { items: { id: string }[] }).items.some((x) => x.id === msa.id), 'nor listed')
assert((await api(`/api/admin/projects/${project.id}`)).status === 404, 'the project is hidden too')
assert((await api('/api/admin/contracts', json({ clientId: client.id, legalEntityId: entity.id, kind: 'sow', title: 'E2E Out of scope', currency: 'AED' }))).status === 404, 'and they cannot create a contract under an entity they are not scoped to')
assert((await api('/api/admin/contracts', json({ clientId: client.id, legalEntityId: otherEntity.id, kind: 'sow', title: 'E2E In scope SOW', currency: 'AED' }))).status === 201, 'but can under their own entity')
assert((await api(`/api/admin/clients/${client.id}`)).status === 200, 'client master records are not entity-scoped')
await api('/api/admin/auth/logout', { method: 'POST' })
cookie = superCookie
await api(`/api/admin/team/${ops.id}`, json({ is_active: false }, 'PATCH'))
cookie = hrCookieSaved
await api(`/api/admin/team/${hr.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ is_active: false }) })
await api(`/api/admin/team/${emp.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ is_active: false }) })

const report = await (await api('/api/admin/reports?days=1')).json() as { conversion: { hired: number }; perJob: { id: string }[] }
assert(report.conversion.hired >= 1 && report.perJob.some((x) => x.id === job.id), 'reports computed from database')
await fetch(base + '/api/events', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ event: 'page_view', path: '/find-a-job' }) })
const an = await (await api('/api/admin/analytics?days=1')).json() as { totals: { page_views: number } }
assert(an.totals.page_views >= 1, 'analytics event recorded')
const act = { items: (await Promise.all([1, 2, 3].map(async (pg) => ((await (await api(`/api/admin/activity?limit=100&page=${pg}`)).json()) as { items: { action: string }[] }).items))).flat() } // the run now writes >100 log rows
for (const a of ['application.submitted', 'job.published', 'job.paused', 'job.updated', 'sourcing.run_requested', 'sourcing.shortlisted', 'sourcing.contact_approved', 'sourcing.run_completed', 'integrations.settings_updated', 'integrations.settings_reset', 'integrations.synced', 'job_document.uploaded', 'job.draft_generated', 'job.extraction_applied', 'job.duplicated', 'application.stage_moved', 'screening.approved', 'resume.downloaded', 'interview.scheduled', 'interview.completed', 'team.member_created']) assert(act.items.some((x) => x.action === a), `activity log contains ${a}`)
await api('/api/admin/auth/logout', { method: 'POST' })
assert((await fetch(base + '/api/admin/auth/me', { headers: { cookie, 'x-requested-with': 'fetch' } })).status === 401, 'logout invalidates session')
// leave no test rows behind (the suite's job/candidate/member are recognisable fixtures)
{
  const { createPool } = await import('../db/pool.js')
  const { loadConfig } = await import('../config.js')
  const { purgeTestData, removeOrphanResumeFiles } = await import('./purge-test-data.js')
  const config = loadConfig()
  const db = createPool(config)
  const removed = await purgeTestData(db)
  await removeOrphanResumeFiles(db, config)
  await db.end()
  assert(removed.jobs >= 2 && removed.candidates >= 1 && removed.job_documents >= 1, 'test data (jobs, candidates, JD documents) purged after the run')
}
console.log('\nE2E PASSED')
