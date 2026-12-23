# Talent Data Bank — how it works, how to run it, what is verified

Status as of **23 Dec 2026**. The Talent Data Bank extends the existing GCC/Dyau recruitment application; nothing was rebuilt. This document is the operator and developer reference. The Phase 0 baseline is in `TALENT_DATA_BANK_AUDIT.md`; test results are in `QA_REPORT.md`.

## 1. What a candidate sees
| Step | Where | Behaviour |
|---|---|---|
| Submit a CV without applying to a job | `/submit-resume` (nav "Submit Your CV", footer) | Form: name, email, phone, location, current designation/company, total experience, primary skills, preferred location, notice period, LinkedIn, message, **privacy consent (required)**, future-roles consent. PDF/DOC/DOCX up to `RESUME_MAX_MB`. Honeypot + rate limit. |
| Confirmation | same page, then email | Receipt with submission reference `GCC-SUB-000123` and candidate reference `GCC-CAN-000045`; email template `talent_resume_received` carries a **signed update link** (HMAC, 90 days). |
| Update a CV later | `/submit-resume?update=<token>` | Token is verified server-side and prefills the identity; the new file becomes version N+1 and the old versions are kept. |
| Check status | "Check a submission" on `/submit-resume` | Reference + email → plain-language steps (received, stored, content read, profile ready). Wrong email returns nothing. |
| Apply to a job | existing `/find-a-job/:slug` flow | Unchanged for the candidate; the application also creates a data-bank submission of kind `application`, so every CV ends up in one place. |

Success is shown **only after** the candidate record, the CV file and the submission row are committed. Processing (scan, storage mirror, text, AI, index) happens afterwards in the queue and never blocks the candidate.

## 2. Processing pipeline (`server/services/talent/processing.ts`)
Each submission carries five independent stage statuses (`scan_status`, `storage_status`, `extraction_status`, `ai_status`, `index_status`) plus an overall `status` (`accepted → processing → processed | needs_review | failed`). Every stage writes a `processing_events` row (status, detail, model, version, duration) that the admin profile shows.

| Stage | Implementation | When it is *not* available |
|---|---|---|
| Virus scan | ClamAV `zINSTREAM` over TCP (`CLAMAV_HOST`, `CLAMAV_PORT`) | recorded as `skipped` with the reason; never shown as "scanned" |
| Storage | file staged in `resume_blobs`, then `upload_resume` job → Google Drive (`gdrive:` keys) or kept on the configured provider | `staged`/`upload_failed` visible per CV; Integrations → Retry uploads |
| Text | pdf-parse / mammoth; scanned PDFs rendered (`getScreenshot`) and read by `AI_VISION_MODEL` (Ollama `images` or OpenAI-compatible `image_url`) | `needs_ocr` → submission `needs_review` |
| AI extraction | `structuredCompletion` with a bounded JSON schema (`aiExtraction.ts`, version `2026.12.23-1`), protected characteristics masked, evidence quotes per role/skill | heuristic lexicon parsing, labelled `heuristic` |
| Normalise | skill aliases → canonical, titles/companies tidied, dates parsed, overlap-free experience years (0.5 rounding) | — |
| Profile | provenance rules (§3) applied to the master record; skills/experience/education/certifications tables replaced where `source='extracted'` | — |
| Index | `search_text` (experience + education + certifications + CV text, bounded) → weighted `tsvector`; `bge-m3` embedding when configured | keyword only |

Reprocess: **Reprocess CV** on the profile (`POST /talent/candidates/:id/reprocess`) re-runs the pipeline with `force`; verified and manual fields are never touched.

## 3. Provenance — who may change a field
`candidates.field_confidence[field] = { level, source }` with `source ∈ form | ai | heuristic | manual | import`; `candidates.verified_fields[field] = { by, at }`.
- Candidate-entered form values win over AI; AI never overwrites `form`, `manual`, `import` or verified values, and never *clears* a value.
- A recruiter edit (`PUT /talent/candidates/:id`) marks the field **verified** and `manual`; "undo" removes the verification so AI may update it again.
- Every change is in `candidate_field_history` (old, new, reason, who). Merges fill only empty fields and record the fill.
- AI output is treated as **data**: the model never decides a status, never writes SQL, never sees other candidates.

## 4. Admin module (Talent Data Bank group in the sidebar)
| Page | Route | Permission | Notes |
|---|---|---|---|
| Talent Overview | `/admin/talent` | `talent.view` (all roles) | database counts, capability strip (AI/OCR/scan/embeddings/Drive/worker are *live* checks), live inbox polling every 10 s, top skills/locations |
| Talent Search | `/admin/talent/candidates` | `talent.view` | keyword search (names, titles, skills, companies, CV text) + 20 server-side filters in the URL; **Search by description** translates a sentence into the same validated filter schema (AI when configured, rule-based otherwise), shows the compiled filters, drops any filter not grounded in the request, and ranks CVs by meaning when an embedding model exists |
| Candidate profile | `/admin/talent/candidates/:id` | view: all · edit: `talent.manage` · delete: `talent.delete` | provenance badges, verified marks, skills by kind, experience with evidence quotes, CV versions (preview/download/extracted text), processing timeline, notes, tags, pools, status history, field history, duplicates, applications, matching open jobs, consent & retention, reprocess, delete |
| Match to Job | `/admin/talent/match?job=` | `talent.view` · shortlist: `talent.manage` | ranks the pool for a job with six dimensions (required skills 40 %, preferred 15 %, experience 20 %, CV relevance 15 %, location 5 %, title 5 %; unavailable dimensions are left out of the weighting, not scored 0) and the evidence behind each; "Shortlist" = status change + note + `job:<slug>` tag |
| Duplicates | `/admin/talent/duplicates` | view: all · dismiss: `talent.manage` · merge/undo: `talent.configure` | pairs flagged by checksum, phone, LinkedIn; merge keeps the chosen record, moves everything, fills blanks, archives the other with `merged_into`; a snapshot in `candidate_merges` makes **Undo** exact |
| Bulk Import | `/admin/talent/imports` | `talent.manage` | local files (+ CSV: filename, email, name, phone, location, designation, company, experience, skills, notice, tags, notes) or an authorised Drive folder; lawful basis is mandatory and stored on each record; per-file status; identity is never guessed (no email → failed with the reason) |
| Integrations → Google Drive | `/admin/integrations` | `talent.configure` | connect (minimum `drive.file` scope; optional extended), health check, usage, retry uploads, reconcile, disconnect |

Candidate lifecycle (`candidate_status`: new → under_review → contacted → shortlisted → submitted_to_client → interview_scheduled → interview_completed → offer → hired / rejected / on_hold / archived) is separate from job-application status and is changed only by people; history is kept.

## 5. Storage: Google Drive
- Provider `google_drive` behind the existing `ResumeStorage` interface. A router dispatches by key prefix, so `local`, `db`, `s3` and `gdrive:` files coexist.
- Organisation-level connection (`storage_connections`), tokens AES-256-GCM encrypted (`TOKEN_ENCRYPTION_KEY ?? SESSION_SECRET`), never sent to the browser. Redirect URI `<PUBLIC_ORIGIN>/api/admin/integrations/drive/callback`.
- Folder tree `GCC Talent Data Bank / Resumes / YYYY / MM`, `Authorized Imports`, `Archive`; filenames `GCC-CAN-000045-v2.pdf`; `appProperties {resumeId, sha256}` make uploads idempotent across retries.
- Reconcile (`storage_sync_runs`) marks missing files, repairs metadata, counts orphans — it never deletes.
- Deletion of a candidate deletes Drive files permanently (not trash), the embeddings and the rows, and writes an audit entry with a hashed email only.

## 6. Security and privacy
- RBAC: `talent.view` (all), `talent.manage` (super_admin, admin, recruiter), `talent.configure` and `talent.delete` (super_admin, admin). CV text and downloads need `resumes.view`.
- Public endpoints are rate-limited, honeypotted, size-limited and magic-number sniffed; status lookup needs reference **and** email; update links are signed and expire.
- All queries are parameterised; natural-language search produces a zod-validated filter object, never SQL. Every filter value from the model must be traceable to the request text.
- Consent (`candidates.consent`: privacy, future roles, basis, time, policy version) and `retention_until` (`RESUME_RETENTION_DAYS`, default 730) are stored per candidate. Daily `talent_maintenance` archives expired profiles and notifies the team; **deletion is always a human decision** (`talent.delete`, reason required, audited).
- Activity log actions: `talent.resume_submitted/updated`, `talent.reprocess_requested`, `talent.pool_saved`, `talent.duplicate_dismissed`, `talent.merged`, `talent.merge_undone`, `talent.import_created/cancelled`, `talent.imported`, `talent.deletion_requested`, `talent.deleted`.

## 7. Configuration
```
RESUME_STORAGE_PROVIDER=google_drive   # or local | db | s3
GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET (Drive API enabled; can be set in Admin → Integrations)
GOOGLE_DRIVE_FOLDER_ID=   # optional existing root folder
GOOGLE_SHARED_DRIVE_ID=   # optional shared drive
CLAMAV_HOST= / CLAMAV_PORT=3310         # optional virus scanning
AI_VISION_MODEL=qwen3-vl:4b             # optional OCR for scanned PDFs (Ollama)
RESUME_RETENTION_DAYS=730
RESUME_MAX_MB=10
ADMIN_NOTIFY_EMAIL=                     # optional alert per new submission
```
Migrations `0007_talent_data_bank.sql`, `0008_talent_submissions.sql`, `0009_candidate_search_text.sql` run automatically on API start.

## 8. API summary
Public: `POST /api/talent/submissions` (multipart `resume`) · `GET /api/talent/submissions/:reference?email=` · `GET /api/talent/update-link/:token`.
Admin (`/api/admin/talent/...`): `overview`, `filters`, `submissions`, `candidates/query` (POST filters), `candidates/:id` (GET/PUT), `.../text`, `.../status`, `.../notes`, `.../tags`, `.../unverify`, `.../reprocess`, `.../job-matches`, `.../delete`, `search/translate`, `jobs/:id/matches`, `duplicates`, `duplicates/:id/dismiss`, `merge`, `merges/:id/undo`, `imports` (+ `/local`, `/drive`, `/:id`, `/:id/cancel`), `pools` (+ `/:id/members`). Drive: `/api/admin/integrations/drive[/connect|/callback|/health|/retry-uploads|/reconcile|/disconnect]`.

## 9. Verified / blocked / not verified
See `QA_REPORT.md` → "Talent Data Bank". In short: the full chain website → database → admin → AI (local Ollama `qwen3:8b`, `bge-m3`) → searchable profile is verified locally by API, browser and the e2e script. **Google Drive is implemented and unit-tested against a fake Drive API but not verified against Google** (no OAuth client with the Drive API in this environment). ClamAV and OCR are implemented and report `skipped`/`needs_ocr` honestly when not configured. Performance at 100k profiles is not benchmarked.
