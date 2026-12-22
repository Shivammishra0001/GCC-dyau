# Recruitment Automation & Admin Dashboard

Added 30 Nov 2026 on top of the existing admin portal and PostgreSQL backend (`docs/BACKEND_ARCHITECTURE.md`). Nothing on the public website changed except the job pages now show the richer job fields and the apply form triggers the workflow.

## What happens to an application
```
candidate applies (POST /api/jobs/:id/apply, transaction commits)
  └─ workflow.onApplicationSubmitted
       ├─ email: application_received  (delivery row + send_email job)
       └─ job: process_application     (idempotent key process:<applicationId>)
            worker ──▶ stage new → screening (automated)
                   ──▶ extract text (pdf-parse / mammoth) → heuristic structure → resume_extractions
                   ──▶ evaluate: deterministic matcher (+ Anthropic model when ANTHROPIC_API_KEY is set)
                   ──▶ ai_evaluations row, applications.ai_score / ai_status = completed
                   ──▶ stage screening → reviewing (automated, if autoMoveToReview)
                   ──▶ in-app notification + team_review_requested email to the assigned recruiter
human (admin/recruiter) ──▶ POST /applications/:id/decision {approved|hold|rejected}
                              approved → shortlisted (+ candidate_shortlisted email)
                              hold     → on_hold     (+ candidate_on_hold email)
                              rejected → rejected    (+ candidate_rejected email)
human ──▶ POST /interviews/schedule (only shortlisted/on_hold/interviewed applications)
            ├─ conflict check: interviews table (tstzrange overlap) + Google free/busy when connected
            ├─ stage → interviewing (automated)
            ├─ calendar_sync job (when the interviewer has a Google connection) → event + Meet link
            │     then interview_invitation + team_interview_scheduled emails with the Meet link
            │   otherwise the emails are queued immediately
            └─ interview_reminder jobs at reminderHours (default 24 h and 1 h) → interview_reminder email
human ──▶ POST /interviews/:id/close {completed}  → stage interviewing → interviewed
human ──▶ move interviewed → offered/hired (pipeline move, validated server-side)
```
Rules that are enforced in `server/services/workflow.ts` and cannot be bypassed from the UI:
- `shortlisted` is only reachable through an approve decision (or from `on_hold`).
- Interviews cannot be scheduled unless the application is shortlisted / on hold / already interviewed.
- Hired is final; rejected/withdrawn can only be reopened to `reviewing`.
- No email is ever marked `sent` unless the provider accepted it; with `EMAIL_PROVIDER=none` deliveries are logged as `skipped`.

## Pipeline stages (Kanban columns)
`new` New Applications · `screening` Resume Screening · `reviewing` Admin Review · `shortlisted` · `interviewing` Interview Scheduled · `interviewed` Interview Completed · `hired` Selected / Hired. Side columns: `rejected`, `withdrawn`, `on_hold`, `offered`. Columns map 1:1 to `applications.status` (enum `application_status`).

## AI resume screening
- **Extraction** (`server/services/extraction.ts`): PDF via `pdf-parse`, DOCX via `mammoth`; legacy `.doc` is stored but not parsed (status `unsupported`). A heuristic pass finds contact details, skills (lexicon + job skills), tools, certifications, education/experience/project lines and an experience estimate.
- **Matching** (`server/services/screening.ts`): job requirements come from `required_skills`, `preferred_skills`, `min_experience_years` plus terms inferred from the description. Weights default to 40 / 30 / 15 / 10 / 5 (mandatory skills / experience / preferred skills / projects / certifications), editable globally (Automation Workflows) or per job.
- **Deterministic evaluator** always runs and produces the same JSON shape as the model: score, breakdown, matched / missing / unverified items with evidence snippets, experience relevance, confidence, human-verification list, suggested questions, summary. It is labelled "Rule-based matcher" everywhere.
- **Model evaluator** runs when a backend is configured (`docs/AI_MODELS.md`): Anthropic (structured output via `zodOutputFormat`, default `claude-opus-5-5`) Ollama's native API (`format` = JSON schema, `num_ctx` from `AI_CONTEXT_TOKENS`, streamed), or any OpenAI-compatible server — Hugging Face router, vLLM — through `AI_BASE_URL` + `AI_MODEL` with streamed `response_format: json_schema` (fallback `json_object`); every reply is zod-validated. Resume text is wrapped in an untrusted block, the system prompt forbids following instructions inside it and forbids using protected characteristics; `redactProtected()` masks age / marital status / religion / gender statements before the text is quoted or sent. A refusal or API error falls back to the deterministic result with a note in `humanVerification`.
- Every evaluation is stored in `ai_evaluations` with provider, model, version, weights and token usage. Re-screen from the UI creates a new row; the latest is linked from `applications.ai_evaluation_id`.
- **The AI never changes a status beyond `reviewing` and never sends an interview invitation.**

## Background queue
`background_jobs` table + `server/services/queue.ts` worker (started in the API process when `QUEUE_WORKER=true`). Claims with `FOR UPDATE SKIP LOCKED`, exponential backoff (30 s × 2ⁿ, max 1 h), `max_attempts` then `dead`, lock TTL 10 min, unique `idempotency_key`. Job types: `process_application`, `evaluate_application`, `send_email`, `calendar_sync`, `interview_reminder`. Monitor and retry under Admin → Automation Workflows; `GET /api/admin/automation/jobs`.

## Google Calendar / Meet
`server/services/google.ts`. Per-interviewer OAuth 2.0 (scopes `calendar.events`, `calendar.readonly`, `userinfo.email`). Tokens encrypted with AES-256-GCM (`TOKEN_ENCRYPTION_KEY`, falls back to `SESSION_SECRET`) in `calendar_connections`; never sent to the browser. Free/busy → `suggestSlots()` inside the interviewer's working hours; events carry `privateExtendedProperty dyauInterviewId` so re-syncs update instead of duplicating; Meet link via `conferenceData.createRequest`. Reschedule/cancel bump `sync_version` and queue another `calendar_sync`. Without `GOOGLE_CLIENT_ID/SECRET` everything still works minus the event (`calendar_status = none`).

## Email
`notification_templates` (10 seeded, editable in Communications → Templates, `{{variables}}`), `notification_deliveries` (one row per message, unique idempotency key), `send_email` job → `deliverEmail()` (Resend HTTP API when `EMAIL_PROVIDER=resend`). Statuses: queued → sent / failed / skipped; `delivered` is reserved for a provider webhook (not wired).

## Roles (server-enforced, `server/services/rbac.ts`)
| Role | Can |
|---|---|
| super_admin | everything incl. Settings |
| admin | everything except super-admin settings |
| recruiter | jobs, applications, decisions, assignments, interviews, communications, reports |
| interviewer | only applications they are assigned to interview; feedback and notes; own calendar |
| viewer | read-only pipeline, jobs, reports |
`attachRole` reads the role from `admin_users` on every request (a demoted or deactivated user loses access immediately); `requirePermission()` guards each route. The sidebar hides what a role cannot use, but the API is the authority.

## Job descriptions: upload → AI extraction → review → publish (1 Dec 2026)
Admins no longer have to type a job in by hand (the manual form remains). Job Management → **Upload Job Description** accepts a PDF or DOCX (≤ `JD_MAX_MB`, default 10 MB; magic-number checked, stored with the same private storage abstraction as CVs — never under a public path).

```
upload (XHR, real progress) → job_documents row (queued) → worker: extracting_text → analyzing → structuring → completed
                                                                     │                                   │
                                                                     └ failed (corrupt / scanned / empty) └ draft job created (status draft, source_document_id set)
```
- **Extraction state lives on `job_documents`, publication state on `jobs`.** A failed or re-run extraction can never change a job by itself; the admin applies it explicitly (`POST /jobs/documents/:id/apply`, refused while the job is live).
- **Extractor**: the configured model (same backend as resume screening — Anthropic, Ollama, OpenAI-compatible) receives the document as untrusted data inside tags with a system prompt that forbids following instructions in it, and must return JSON matching `jdExtractionSchema` (company, job, salary, experience, lists, `uncertain_fields`, `suggestions`). Output is validated with zod before it is stored; invalid JSON is an error. If the model fails (down, timeout, invalid output) the **rule-based extractor** runs instead and `ai_error` records why — the draft still appears, labelled "rule-based". With no model configured the rule-based extractor is used directly.
- **Nothing is invented**: missing values are `null`/empty and listed in `needs_review[]`; the editor highlights those fields with a "Needs review" tag. Model inferences go to `suggestions` and are shown separately with a "Use" button, never applied automatically.
- **Scanned PDFs**: no OCR engine is installed, so a PDF without a text layer fails with a clear message instead of a half-empty draft. (Add OCR by extending `extractText` in `server/services/extraction.ts`.)
- **Duplicate upload** (same SHA-256) → 409 pointing at the earlier document and its job, with an explicit "Upload anyway".
- **Publication requires a person**: `jobs.manage` (super_admin, admin, recruiter) to upload / edit / publish; viewers get 403. Publishing is idempotent and records `reviewed_by`/`reviewed_at`.
- **Public page** (`/find-a-job/:slug`) renders only the approved record: header (company monogram, title, company, location, salary with frequency, type | work mode | experience), salary details, confirmed highlights, Job Details / About Company tabs, expandable description with Show more / Show less, Job role, Job requirements, benefits, and a single **Apply Now** (sticky on mobile) that uses the existing application form. The same component powers Admin → **Preview** for drafts. The original JD stays private unless the admin switches on "Offer the original JD on the public page" (`GET /api/jobs/:id/document`, only while live).
- **Sync**: edits keep the slug (unless the title changes) and the applications; unpublish/close removes the job (and its public document) from `/api/jobs`, and `POST /jobs/:id/apply` answers 404; existing applications remain linked.

## Find a Job listing (1 Dec 2026 fix)
Reported: a newly published job appeared only after searching. Root cause (reproduced): re-publishing kept the job's original `published_at`, so with 12+ newer jobs it sorted onto page 2 of the client-side pagination while the client-side search filter ran over the full list and found it. A second contributor: the listing fetched once on mount and never refreshed. Fix: every move into `published` stamps `published_at = now()` (slug unchanged); `GET /api/jobs` is now the single server-side listing (visibility rule + newest-first + pagination + search/filters + facets, `Cache-Control: no-store`); Find a Job fetches every view from it (no browser-side filtering/paging) and refetches on focus/visibility and every 60 s while visible.

## Semantic matching (bge-m3)
With `AI_EMBED_MODEL`/`OLLAMA_EMBED_MODEL` set, every screening also stores a job ↔ CV cosine similarity (shown as "Semantic match", separate from the score — rubric in `docs/AI_MODELS.md`); the job editor offers "Similar candidates" across all indexed CVs; Candidates has a semantic search mode; Integrations can queue a backfill that indexes older CVs (`embed_resumes` queue job). Vectors live in `embeddings` keyed by content hash, so unchanged text is never re-embedded.

## Scraping (candidate sourcing)
See `docs/SOURCING.md` and `docs/adr/ADR-001-candidate-sourcing-connectors.md`: authorized-source connectors, background sourcing runs on the existing queue, bge-m3 retrieval + the existing evaluation rubric, recruiter-controlled shortlist states, scheduled polling.

## Score visibility while screening runs
Screening is a background job; with a local model it can take several minutes per CV. Every list that shows a score (Overview → Recent applications, Applications, AI Resume Screening, Candidate Pipeline, the application page) renders the state instead of a blank: `screening…` (pulsing), `failed`, `AI off` (screening disabled for the job or globally) or `no score`. Pages auto-refresh every 8–10 s while any visible application is still pending / queued / processing (`useAutoReload` in `src/admin/components/ui.tsx`) and stop once every row has a result.

## Admin pages
`/admin/jobs` Job Management (paged search, status + extraction filters, Upload Job Description, Preview / Edit / Publish / Unpublish / Close / Duplicate / Applicants / Delete) · `/admin/jobs/:id` editor with the extraction review panel · `/admin/jobs/:id/preview` public-page preview · `/admin/scraping` Scraping (Overview · New Search · Candidate Results · Shortlisted · Search History · Source Connections · Automation) · `/admin/dashboard` Overview · `/admin/pipeline` Candidate Pipeline (Kanban, filters, drag-and-drop, drawer with screening + decision + scheduling; polls every 15 s) · `/admin/screening` AI Resume Screening · `/admin/automation` Automation Workflows (switches, weights, reminders, job monitor) · `/admin/team` Team Members · `/admin/reports` Reports & Analytics · `/admin/integrations` Integrations (dashboard-managed settings for AI, email, Google, storage and sourcing providers with live checks — `docs/INTEGRATIONS.md`) · `/admin/communications` (delivery log, templates) · existing Jobs / Applications / Candidates / Interviews / Activity / Content / Settings pages, extended.

## Configuration
All integration variables below can also be set from Admin → Integrations (dashboard > environment, see `docs/INTEGRATIONS.md`). See `.env.example`: `QUEUE_WORKER`, `JD_MAX_MB`, `AI_PROVIDER`, `ANTHROPIC_API_KEY`, `AI_BASE_URL`, `AI_API_KEY`, `AI_MODEL`, `AI_TIMEOUT_MS`, `AI_SCREENING`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`, `TOKEN_ENCRYPTION_KEY`, `COMPANY_NAME`, plus the email variables already documented. Google Cloud: enable the Calendar API, create an OAuth web client, add the redirect URI shown on Admin → Integrations, add test users while the consent screen is in testing mode.

## Status of external integrations in this repository (30 Nov 2026)
| Integration | Code | Verified | Why |
|---|---|---|---|
| Resume parsing (PDF/DOCX) | yes | yes (unit + e2e with a text PDF) | — |
| Deterministic matcher | yes | yes | — |
| Anthropic model evaluation | yes | **not verified** | no `ANTHROPIC_API_KEY` available in the environment; fallback path tested |
| Ollama (native) evaluation | yes | **verified live** with `qwen2.5:1.5b` on this machine (see `docs/QA_REPORT.md`) | — |
| JD extraction (PDF/DOCX → structured draft) | yes | **verified live** with Ollama `qwen3:8b` (≈ 2.5–3 min per JD on this CPU-only laptop) and with the rule-based extractor | — |
| OCR for scanned JDs | no | — | no OCR engine on this machine; scanned PDFs fail with an explicit message |
| OpenAI-compatible evaluation (Hugging Face, vLLM…) | yes | unit-tested with a fake streaming server; no hosted credentials to run live | — |
| Google Calendar / Meet | yes | **not verified** | no OAuth client credentials; "not configured" path tested, slot suggestion unit-tested |
| Email sending (Resend) | yes | **not verified** | `EMAIL_PROVIDER=none`; queueing, templating, idempotency and `skipped` logging tested |
