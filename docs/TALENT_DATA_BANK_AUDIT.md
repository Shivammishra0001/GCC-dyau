# Talent Data Bank — Phase 0 audit and gap analysis (23 Dec 2026)

Scope: extend the existing GCC/Dyau application into an AI-powered Talent Data Bank and Recruitment Management System, reusing what already exists. This document is the baseline every later phase reports against.

## 1. Existing stack (verified by inspection)
| Area | What exists |
|---|---|
| Frontend | React 19 + Vite 8 + TypeScript + Tailwind v4 + Motion; public site under `src/pages`, admin SPA under `src/admin` (lazy route `/admin/*`), shared primitives in `src/admin/components/ui.tsx` |
| Backend | Express 5 + PostgreSQL (`pg`), zod validation, forward-only SQL migrations (`server/db/migrations`, 6 applied), `AppContext { config, db, storage, settings }` |
| Auth / RBAC | server-side sessions (PostgreSQL), bcrypt, CSRF guard, rate limits, lockout; roles `super_admin admin recruiter interviewer viewer`; permission matrix in `server/services/rbac.ts` |
| Admin dashboard | Overview, Pipeline (kanban), Job Management (+ JD upload → AI extraction → publish), Applications, Candidates (basic profile edit + resumes), Interviews (Google Calendar/Meet), Communications, AI Resume Screening, Scraping (sourcing), Automation, Team, Reports, Activity, Content, Integrations (dashboard-managed settings), Settings |
| Careers / applications | `/find-a-job`, `/jobs/:slug`, `POST /api/jobs/:id/apply` (multipart CV, honeypot, rate limit, magic-number sniffing, duplicate application 409), "Register your interest" = generic contact enquiry with optional CV (`contact_enquiries.resume_id`) — no processing, no profile |
| File upload / storage | `ResumeStorage` interface (`put/get/remove`) with `local`, `db` (BYTEA), `s3` providers; resumes keyed by random id, `sha256` stored, served only through authenticated preview/download endpoints |
| AI | `server/services/llm.ts`: provider resolution (`ollama` native `/api/chat` with `format: json_schema`, `openai_compatible`, `anthropic`), structured JSON completions validated by zod, prompt budgets, thinking-model handling; embeddings via Ollama `/api/embed` (`bge-m3`), cosine ranking in SQL-free `real[]` (`embeddings` table). Local server: Ollama 0.40.25 with `qwen3:8b`, `qwen3:4b`, `qwen3-vl:4b` (vision), `bge-m3`, `qwen2.5:1.5b`. **Production (talent.dyau.ai) has no AI endpoint reachable yet** |
| Resume processing | `extractText` (pdf-parse 2.4.5 / mammoth; legacy .doc unparsed; no OCR), `heuristicStructure` (lexicon + regex, **not AI**), `resume_extractions` (one row per resume), AI used for *evaluation against a job* (`screening.ts`) and JD extraction (`jdExtraction.ts`), not for resume field extraction |
| Queue / workers | `background_jobs` table, `Worker` with idempotency keys, retries with backoff, `max_attempts`, dead status, reclaim of stuck jobs; worker runs in the API process (`QUEUE_WORKER=true`); 9 job types |
| Search | semantic candidate search (`/candidates/semantic`), `similarCandidatesForJob`; keyword search = `ILIKE` on name/email only; no full-text index, no structured filters |
| Matching | Scraping module: sourcing runs against `talent_db` / `talent_pool` with criteria from the JD, evaluation rubric (mandatory/preferred skills, experience, projects, certifications, evidence, confidence), dedup by identifiers, recruiter-controlled shortlist states, schedules |
| Email / notifications | Resend provider or `none` (logged); templates in DB; in-app notifications |
| Google | OAuth 2.0 web client per admin for Calendar (scopes calendar.*), tokens AES-256-GCM encrypted (`TOKEN_ENCRYPTION_KEY`), redirect `/api/admin/integrations/google/callback` |
| Deployment | DigitalOcean App Platform Web Service + managed PostgreSQL (`dyau` database); resumes in PostgreSQL (`RESUME_STORAGE_PROVIDER=db`); see `docs/DEPLOYMENT.md` |
| Tests | 69 unit tests (vitest), API e2e script (174 assertions, live Ollama), Playwright browser scripts |

## 2. Gap analysis
| Requirement | Status | Notes / reuse |
|---|---|---|
| Submit resume without a job, register interest, confirmation, verified update | **Missing** (interest = enquiry only) | new `candidate_submissions`, public portal, confirmation email template, signed update link |
| Submission form fields (designation, experience, primary skills, preferred location, notice period, consent) | **Missing** | extend `candidates` columns; keep `applicationInput` compatible |
| Durable acceptance before success, independent stage statuses | **Partial** (application row + resume stored transactionally; single `ai_status`) | per-submission `scan/storage/extraction/ai/index` statuses |
| Google Drive storage provider, admin connect/test/usage/reconcile | **Missing** | new provider on top of the `ResumeStorage` interface + `storage_connections`; reuse OAuth client and token encryption |
| Durable staging then upload to primary storage | **Missing** | staging in `resume_blobs`, `upload_resume` job, retry-safe (checksum + idempotency key) |
| Malware scanning | **Missing** (`scan_status` column exists, never set) | ClamAV `INSTREAM` when `CLAMAV_HOST` is set, otherwise recorded as `skipped` — never claimed as scanned |
| AI structured extraction of resume fields with confidence + evidence | **Missing** (heuristic only) | `resumeExtraction.ts` using `structuredCompletion` (same adapter as JD extraction) |
| OCR fallback for scanned PDFs | **Missing** | pdf-parse `getScreenshot` + local vision model (`qwen3-vl`) when present; otherwise `needs_ocr` |
| Normalisation (titles, skills aliases, companies, countries, dates, overlap-free experience) | **Partial** (skill lexicon) | `normalise.ts` with alias tables + tests |
| Candidate master record, versions, verified fields | **Partial** (`candidates` unique by email; several resumes per candidate; no versions) | `resumes.version/is_current`, `verified_fields` |
| Relational entities (skills, experience, education, certifications, notes, tags, pools, duplicates, imports) | **Missing** | migration `0007_talent_data_bank.sql` |
| Full-text + semantic search with validated filters | **Partial** (semantic only) | `tsvector` + GIN, filter schema, natural-language query → validated filters via AI (never SQL) |
| Duplicate detection / merge / undo | **Partial** (email upsert; sourcing dedup) | checksum + email + phone; `candidate_duplicates`, `candidate_merges` with snapshot for undo |
| JD matching across the talent bank with dimensions + evidence | **Exists** (sourcing `talent_db` source, evaluation rubric) | surfaced inside Talent Data Bank; paste/upload JD → draft job via existing JD extraction |
| Candidate-level lifecycle separate from application status | **Missing** | `candidate_status` + history |
| Admin module: inbox, profile, filters, metrics | **Partial** (Candidates page is basic) | new Talent Data Bank module (tabs) reusing ui primitives, ResumeViewer, ScreeningPanel |
| Bulk import (local files, Drive folder, CSV metadata) | **Missing** | `import_batches/items`, `import_resume` job; Drive files are registered, not re-uploaded |
| Security (RBAC, IDOR, private files, audit, prompt-injection wrapping) | **Exists** for current features | add `talent.*` permissions; reuse masked prompts and untrusted-document wrapping |
| Retention / deletion across DB, Drive, embeddings | **Partial** (sourcing retention) | authorised deletion job; `retention_until` |
| Health, metrics, monitoring | **Partial** (`/api/health`, queue stats) | Talent Data Bank overview + storage health in Integrations |
| Performance targets (100k profiles, 100 sessions) | **Not verified** | FTS + GIN indexes + pagination; benchmark with synthetic data before claiming |

## 3. Dependencies and blockers
- **Google Drive**: needs a Google OAuth client (`GOOGLE_CLIENT_ID/SECRET`, redirect URI) with the Drive API enabled, and an administrator to click *Connect* once. Without it the provider is implemented and unit-tested against a fake Drive API only; production resumes stay in PostgreSQL staging.
- **AI in production**: the deployed App Platform service cannot reach the local Ollama. A reachable, authenticated endpoint (Ollama/vLLM on a VM or GPU host) must be configured under Admin → Integrations. Until then production falls back to the heuristic extractor and says so.
- **ClamAV**: optional; `CLAMAV_HOST/PORT`. Not installed locally → scans report `skipped`.
- **Email**: `EMAIL_PROVIDER=none` in production → confirmation emails are logged, not sent.

## 4. Development sequence
0. Audit (this document) and baseline tests.
1. Migration `0007_talent_data_bank.sql`, types, services skeleton.
2. Google Drive provider + storage connection + Integrations card + `upload_resume` job.
3. Public **Submit Your Resume** portal (`/submit-resume`), `POST /api/talent/submissions`, confirmation, verified update link.
4. Admin **Talent Data Bank**: overview, inbox (polling), candidate profile, filters.
5. Processing pipeline: scan → store → extract text (OCR fallback) → AI extraction → normalise → profile → index; reprocess.
6. Search (FTS + semantic + natural language → validated filters) and duplicate management.
7. JD matching entry points (reusing sourcing) and candidate lifecycle.
8. Bulk import, Drive reconciliation, monitoring.
9. Security hardening, tests, performance check, documentation.
