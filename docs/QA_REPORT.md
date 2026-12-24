# DYAU — QA Report

## Workforce 360 — Phase 2: ownership, referral links, recruiter uploads, placements, AI drafts (24 Dec 2026, latest, branch `feature/workforce-360`)
Environment: as below (local PostgreSQL 16, Ollama `qwen3:8b` + `bge-m3`, local storage).

| Check | Method | Result |
|---|---|---|
| `tsc` (app + server) · `oxlint` · `pnpm build` | type-check both projects, lint (only pre-existing warnings), production build (AdminApp 550 kB / 105 kB gzip) | PASS |
| `pnpm test` — 134 tests | previous 126 + credit split / placement input / engagement types / channels (5), AI summary and question-set schemas (3) | PASS |
| `pnpm test:e2e` — 266 assertions | previous 231 + Phase 2 section: placements API dark while the module is off → the hire recorded earlier in the run created a `GCC-PLC-` placement (permanent, confirmed, closed by the acting admin, no sourcing credit for a website applicant) → applicant's first touch = job application (system history) → referral link created → public submission with `referral` credited to the recruiter with the link label → repeat submission by the same person adds no use → deactivated link still accepts the CV but gives no credit → recruiter upload (201, `recruiter_upload`, sourcer = uploader, **zero** deliveries to the candidate, 400 without the representation confirmation) → correction refused with a short reason; HR manager corrects with reason (history `correction`, 2 entries), assigns themself, sees everyone's links → viewer reads attribution but gets 403 on correct / create link / edit placement → split change without reason 400, with reason 200 (70/30, sourcing recruiter, status started), split ≠ 100 → 400 → manual placement freezes the candidate's current sourcing credit → `/attribution/me` counts → **AI live:** qwen3:8b drafted a candidate summary (stored on the profile) and 6 interview questions (listed on the application) | PASS (`E2E PASSED`) |
| Browser — admin (`phase2.mjs`, `phase2b.mjs`, 1280 px) | sidebar shows Placements + Referral Links (module on); Referral links page: stats, create link, row with copyable URL; Talent Search → Upload CV modal → lands on the new candidate; Ownership card shows "Sourced by Administrator · Recruiter upload", Assign modal opens, AI summary "Draft summary" button present; Placements page filters, row shows sourcing/closing names and 50/50; Edit modal: moving the split reveals the mandatory reason, save → "Placement updated", row shows 60/40; Bulk Import shows "Credit sourcing to"; application page shows the Interview questions card; `/submit-resume?ref=…` renders; 390 px overflow 0; no console errors | PASS |
| Migration 0011 | applied on API restart; existing candidates backfilled (`job_application`/`website`/`legacy`, `sourced_at = created_at`, no recruiter credit) | PASS |
| Regression | every pre-existing e2e assertion and unit test still passes; `upsertCandidate` callers unchanged apart from the optional attribution argument; merge/undo snapshot extended, not changed | PASS |
| Fixed during QA | Placements page read `sourcing_name`/`closing_name` while the API returns `sourcing_recruiter_name`/`closing_recruiter_name` (names showed "No credit"); frontend aligned | FIXED |
| Not verified | referral link expiry (no expired link exercised beyond schema); AI drafts against Anthropic/OpenAI-compatible backends (only Ollama available); incentive payout from credit splits is Phase 8 and not implemented | — |

## Workforce 360 — Phase 1: roles, organisation, HR workspace (24 Dec 2026, latest, branch `feature/workforce-360`)
Environment: as below (local PostgreSQL 16, Ollama `qwen3:8b` + `bge-m3`, local storage). Baseline before changes: vitest 115/115, e2e 205/205 on `main` 397abde.

| Check | Method | Result |
|---|---|---|
| `tsc` (app + server) · `oxlint` · `pnpm build` | type-check both projects, lint (only pre-existing warnings), production build | PASS |
| `pnpm test` — 126 tests | previous 115 + rbac multi-role/ceiling/workspace (5), feature flags cache/guard (4), organisation scope/input (2) | PASS |
| `pnpm test:e2e` — 231 assertions | previous 205 + Workforce section: 15 module switches (HR on, payroll off) → super admin toggles a module on/off, unknown key 404 → legal entity create (normalised IN/INR), duplicate code 409, patch → HR manager created with an extra recruiter role and scoped to the entity → portal-only employee account refused at sign-in ("no workspace") → HR manager signs in, `workspace=/admin/hr`, `/auth/me` lists both roles → HR overview live counts → `assignedTo=me` filter → HR manager reads entities/team, cannot create an admin, cannot smuggle finance as an extra role, can add interviewer to a viewer, cannot promote to admin, cannot change integrations or modules, can record decisions → switching `hr_workspace` off darkens `/hr/overview` (403) and on restores it | PASS (`E2E PASSED`) |
| Browser — admin (`workforce1.mjs`) | login → sidebar shows the HR Workspace group and Organisation; `/admin/hr` renders counts, personal row, pipeline bars, workstreams, planned items; `/admin/organisation` creates an entity through the modal (row appears); Team page shows role badges and "You can grant: …" from the API; Settings → Modules shows 15 switches; `/admin/applications?assignedTo=me` toggle pressed; 390 px: no horizontal overflow; console: only the expected 401 from the session probe on the login page | PASS |
| Migration 0010 | applied automatically on API restart; `user_roles` backfilled (1 row for the sole admin); role CHECK widened; 15 flags seeded | PASS |
| Regression | every pre-existing e2e assertion and unit test still passes; no existing route changed semantics (`can()` keeps single-role calls working) | PASS |
| Not verified | entity scope *enforcement* (no entity-bearing records exist until Phase 3); employee/client portals (Phase 5/9) | — |

## Talent Data Bank + Find a Job category strip (23 Dec 2026)
Environment: local PostgreSQL 16, Ollama (`qwen3:8b` extraction/translation, `bge-m3` embeddings), `RESUME_STORAGE_PROVIDER=local`, no ClamAV, no `AI_VISION_MODEL`, no Google OAuth client with the Drive API, `EMAIL_PROVIDER=none`. Reference: `docs/TALENT_DATA_BANK.md`.

| Check | Method | Result |
|---|---|---|
| `tsc` (app + server) · `oxlint` · `pnpm build` | type-check both projects, lint (only pre-existing warnings), production build (AdminApp 484 kB / 93 kB gzip) | PASS |
| `pnpm test` — 112 tests | previous 84 + Drive REST client against a fake Drive server (7), storage router/staging (5), Drive connection (3), AI extraction normalisation (6), ClamAV protocol (3), filter compiler incl. count/sort parameter split and injection (6), NL heuristic + grounding guard (6), CSV parser (3), match scoring (4) | PASS |
| `pnpm test:e2e` | script extended with a Talent Data Bank section (submission → replay → status lookup → inbox → stage events → form-vs-AI provenance → filters/keyword search → manual edit verified → status/note/tag/pool → viewer RBAC). At the time of this commit the full run was still in progress (it waits on local AI); the previous run passed 100 assertions before being interrupted by a dev-server reload, not by a failure. Result to be appended. | PASS — 205 assertions, `E2E PASSED` (23 Dec, run 11; Ollama `qwen3:8b` + `bge-m3` live). Earlier runs were aborted by a keep-alive `ECONNRESET` in the test client (now sends `connection: close`) and by two stale counts of seven integrations (now eight with Google Drive); a run aborted mid-Integrations left the fake licensed feed saved, so the Scraping section now resets it first. |
| Live chain — website → DB → admin → AI → searchable | `POST /api/talent/submissions` with the fixture CV → `GCC-SUB-000001` / `GCC-CAN-000003` → stages scan `skipped` (no scanner, reason recorded), storage `stored`, text `pdf-parse 273 chars`, AI `completed` (ollama qwen3:8b, 128 s, 5 skills, 1 role, evidence quotes), profile (form values kept, AI designation not applied over the form value), index (`full-text + bge-m3`) → appears in inbox, profile, keyword search (`backend engineer` via CV text, migration 0009), skills filter and relevance sort | PASS |
| Natural-language search | "HCM consultant in Dubai with at least 5 years Workday experience, available within a month" → qwen3:8b → `{skills:[Workday], minExperience:5, location:Dubai, designation:HCM consultant, noticePeriod:[immediate,15_days,30_days]}` shown to the user; a second phrasing produced an invented `noticePeriod` → **grounding guard added** (drops any value not traceable to the request, reports it); 5 CVs ranked semantically | PASS |
| Match to job | Workday migration job → 6 ranked candidates, six dimensions with evidence, unavailable dimensions excluded from weighting; "Why this score" lists matched/partial/missing per requirement; candidate → open jobs view | PASS |
| Bulk import | local import: 2 files + CSV (one row metadata-only) → batch completed 3/3: `sample-cv.pdf` succeeded, metadata-only row succeeded, `blank-page.pdf` failed with "No email address could be found in the CV…"; checksum duplicate flagged against the existing identical CV | PASS |
| Duplicates merge / undo | direct service test: merge moved 1 CV, 5 skills, 2 submissions, 1 tag; duplicate's current CV demoted first (unique index `idx_resumes_current`); undo restored both records exactly and set the pair back to `pending`; bigint-id history tables cast correctly (bug found and fixed in this pass) | PASS |
| Browser — admin (`admin-talent.mjs`, `admin-talent2.mjs`, 1440 px + 390 px) | login → Overview (metrics, capability strip, live inbox row) → Talent Search (URL-synced filters, NL panel "Understood as…", semantic badges) → profile (note, tag, status change recorded; event log; CV versions; job matches; delete modal disabled until a reason is given) → Match → Duplicates (3 pairs) → Imports list + detail (3 items) → header title follows the deepest route; 0 page errors, 0 failed API calls, no horizontal overflow at 390 px | PASS |
| Browser — public (`jobs-cats.mjs`) | `/find-a-job` shows **all categories** first — since the follow-up fix the strip and dropdown list every canonical sector (six, zero counts included, from `server/lib/jobCategories.ts`) rather than only sectors with a live role ("All categories 2 · Technology & Digital 2 · Banking & Financial Services 0 · …"); legacy stored values such as `Technology` fold into their sector and still filter, clicking a category filters instantly (`?category=Technology`), dropdown stays in sync, "All categories" clears; 0 page errors, no overflow at 390 px | PASS |
| Security | `talent.*` permissions enforced (viewer: read profile 200, change status 403, CV text 403 — asserted in e2e); public status lookup needs reference + email; update links signed/expiring; filters parameterised, model output validated by zod and grounded; secrets never in responses; deletion requires `talent.delete` + reason and is audited with a hashed email | PASS |
| **Not verified** | Google Drive against Google (no OAuth client with the Drive API here — REST layer unit-tested only); ClamAV scanning (reports `skipped`); OCR of scanned PDFs (reports `needs_ocr`); e-mail delivery of receipts (`EMAIL_PROVIDER=none`, queued and logged); performance at 100k profiles (indexes + pagination in place, not benchmarked) | NOT VERIFIED |

## Production deployment — talent.dyau.ai on DigitalOcean App Platform (22 Dec 2026, latest)
**Found.** The app was still a Static Site with the local `.env` copied in; `/api/*` returned the SPA HTML and the admin login POST got a 400 from the file host. Builds of the day's commits failed on `ERR_PNPM_IGNORED_BUILDS` (pnpm 12, unapproved esbuild script). The referenced database cluster belonged to another app and was not attached.
**Fixed.** `pnpm-workspace.yaml` build approval (f4a37dc); Web Service `dyau-web` (port 8080, health `/api/health`, `apps-s-1vcpu-1gb-fixed`) with production env, encrypted `SESSION_SECRET` / `TOKEN_ENCRYPTION_KEY`, storage in PostgreSQL; dedicated database `dyau` in the existing cluster `db-pgsql-blr1-56163`, app added as trusted source; `server/db/connection.ts` strips `sslmode=require` so `DATABASE_SSL` governs TLS against the managed CA (024c903); admin provisioned once from a temporarily trusted IP, removed afterwards.

| Check | Result |
|---|---|
| Deployment `49513096` of commit `024c903` | ACTIVE |
| `GET /api/health` → `{"ok":true}` · `GET /api/jobs` JSON · `/admin/login` HTML | PASS |
| `POST /api/admin/auth/login` with the provisioned administrator | 200 |
| Browser: login → dashboard renders, 3 integration badges, 0 page errors; public Find a Job page loads | PASS |
| Production database: 6 migrations applied, 1 super_admin, 0 jobs (fresh) | PASS |
| Not configured yet | email provider (`EMAIL_PROVIDER=none`), AI model (rule-based matcher until set in Admin → Integrations), Spaces storage (resumes stored in PostgreSQL) |

## Score visibility fix — applications showed no score in the admin dashboard (2 Dec 2026, latest)
**Cause.** Screening worked (the real application had `ai_status = completed`, `ai_score = 38.00`, evaluation by `qwen3:8b`), but (1) the Overview page's "Recent applications" query and table never included the score, and (2) the local model takes minutes (4 m 25 s for that application) while the Applications / Screening / detail pages showed a bare "no score" and never refreshed.
**Fix.** `dashboardStats` now selects `ai_status` + `ai_score`; Overview has a **Match** column; the `Score` pill explains a missing score (`screening…` with a pulse, `failed`, `AI off`, or `no score`); Overview, Applications, AI Resume Screening, the application page and the screening panel auto-refresh every 8–10 s while any visible application is still `pending / queued / processing`, and stop once every row has a result. Background reloads no longer flash "Loading…" (`useAsync` keeps the current data).

| Check | Method | Result |
|---|---|---|
| `tsc` (both) · `oxlint` · `pnpm test` (66) | type-check, lint (15 warnings, same as before the change), unit tests | PASS |
| Browser — `score-ui.cjs` (10 steps) | Overview has a Match column → existing application shows 38 → test application submitted → Overview shows "screening…" → Applications list shows the screening state → application page explains screening is running → score (82) appears on the Overview **without a manual reload** after 240 s → equals the stored evaluation → application page shows the pill → no page errors | PASS |
| Data | test job closed, `pnpm db:purge-test` run; the user's "Data Migra (Oracle HCM to Workday)" job and its application untouched | PASS |

## Integrations — dashboard-managed settings (2 Dec 2026, latest)
Environment: local PostgreSQL, Ollama 0.40 (`qwen3:8b`, `bge-m3`, `qwen2.5:1.5b`), no Resend / Google / S3 / provider credentials — those checks were exercised with fake providers in unit tests and report their real status live. The user's "Oracle Fusion Finance Consultant" job was not touched; dashboard settings were reset to the environment after every test.

| Check | Method | Result |
|---|---|---|
| `tsc` (both) · `oxlint` · `pnpm build` | type-check, lint (12 pre-existing warnings only), build (AdminApp 343 kB / 67 kB gzip) | PASS |
| `pnpm test` — 66 tests | previous 52 + settings (8): dashboard > environment with per-field source, secrets encrypted at rest and never in the view, empty secret keeps / null clears / cleared text falls back to env, same validation as the environment (number, url, email, select, s3 cross-field, foreign key refused) with nothing applied on failure, storage client rebuilt on change and reset, `INTEGRATION_SETTINGS=env` ignores stored values and refuses writes, second process reloads via version counter, rows under a rotated key ignored, real checks recorded; registry (6): every field is a real config key, Ollama per-role model presence incl. `ollama pull` hint and unreachable server, Anthropic key rejected/accepted, Resend key + sender-domain verification, Google `invalid_client` vs `invalid_grant`, sourcing providers (missing → not configured, rejected → error, partner without contract → not supported) | PASS |
| `pnpm test:e2e` — 174 assertions | previous 156 + integrations: catalogue of seven integrations in dashboard mode → no secret value in any response → fake licensed feed on a random port saved from the API → verified live → source tag `dashboard`, secret `set` but hidden, changed-by recorded → Scraping lists the feed as connected without a restart → empty secret keeps the token → wrong token reported as error → number / s3 cross-field / foreign-key validation → AI test runs a real Ollama check (all four roles ok) → Sync all re-checks all seven → Reset to environment → Scraping reflects it immediately → viewer reads status but gets 403 on change/sync → activity log has settings_updated / settings_reset / synced | PASS |
| Browser — Integrations (`integrations-ui.cjs`, 20 steps) | seven cards → Sync all shows installed Ollama models and the real directory probe → feed configured from the form, Save & sync, secret field cleared and shown as "set", source tags → Scraping → Source Connections shows it connected → Reset to environment → viewer (one-time password) at 390 px sees statuses, no Sync/Save controls, read-only values with secrets as set/not set, no horizontal overflow → no page errors | PASS |
| Security | secrets write-only, AES-256-GCM at rest (`TOKEN_ENCRYPTION_KEY` ?? `SESSION_SECRET`; the page warns when no dedicated key is set), `integrations.manage` for every mutation, audit entries carry key names only, no background calls to third parties (checks run only on an administrator's action), env lock for regulated deployments | PASS by inspection + tests |
| Not verified live | Resend, Anthropic, OpenAI-compatible, Google OAuth client, S3 bucket checks (no credentials in this environment — fake-provider unit tests only); multi-replica reload tested with two in-process managers, not two hosts | NOT VERIFIED |

## Scraping module — candidate sourcing (1 Dec 2026, latest)
Environment as in the sections below (local PostgreSQL, Ollama 0.40 with `qwen3:8b`, `bge-m3`, `qwen2.5:1.5b`). No external provider credentials exist, so every external source reports its real status; nothing external was queried. The user's "Oracle Fusion Finance Consultant" job was not touched. Fixture candidates come from the test CV, never from real people.

| Check | Method | Result |
|---|---|---|
| `tsc` (both) · `oxlint` · `pnpm build` | type-check, lint (only pre-existing warnings), build (AdminApp 339 kB / 65 kB gzip) | PASS |
| `pnpm test` — 52 tests | previous 46 + sourcing (6): criteria from the job record, model proposals validated against the JD (unstated mandatory item demoted and reported, unknown certification dropped, job minimum experience wins), heuristic fallback when no model / model down; external profile normalisation (only supplied fields, https-only links, email hashed and discarded, records without id/name rejected); connector registry; partner-only sources report `not_supported` / `authorization_required` with the exact variables; licensed-feed connector against a fake server: health, bearer token, search body, cursor, skipped malformed profile, 401/403 → permission (no retry), 429 → rate limit with Retry-After, 5xx → unavailable, bad JSON → invalid, timeout | PASS |
| `pnpm test:e2e` — 156 assertions | previous 127 + sourcing: six sources listed with honest statuses → criteria generated by `qwen3:8b` from the JD with mandatory skills and experience preserved → run on an unsupported source accepted (reason recorded per source) → run on talent_db + talent_pool + linkedin queued → finished `partially_completed` (LinkedIn skipped: authorization required; internal sources searched) → the real applicant found with a genuine internal profile link and explainable score 82 (+ semantic signal) → same person from two internal sources deduplicated by identifier → match detail with evaluation and data-use terms → contacted-before-approval refused 409 → shortlist with note (reviewer/time recorded) → contact approval → recruiter assignment → shortlist reconciles to APPLIED only because a real application exists → overview counters → history → run marked completed → daily schedule created/deleted → second run cancelled → unknown source 400 → viewer can read but gets 403 on start/shortlist → activity log entries | PASS (live `qwen3:8b` criteria + evaluation, `bge-m3` retrieval; ≈ 20 min wall time) |
| Browser — Scraping (`scraping-ui.cjs`, 29 steps) | sidebar item → 7 overview cards → New Search: job select generates criteria (required skills auto-filled), six sources with Indeed "not supported" / LinkedIn "authorization required" disabled, Talent DB checked by default → Start Scraping → Candidate Results polls the background run → applicant appears → drawer: AI evaluation, "Open candidate record", data-use terms, Save to shortlist → Shortlisted tab → Search History → Source Connections explain the exact configuration / partner approval → Automation: schedule created (copy says scheduled polling) and deleted → 390 px: no horizontal overflow on overview / results / sources → no page errors | PASS (run finished in 113 s with Qwen3 evaluating one profile) |
| Dedup design | hard identifiers only (candidate id, source id, hashed email); same-name-different-source flagged for identity review and blocks contact approval until confirmed | PASS (unit + e2e for the identifier path; identity-review path exercised by code review only — no second source supplies profiles here) |
| Security / privacy | RBAC `sourcing.view / manage / configure`; credentials env-only; no profile photos or protected characteristics in evaluation (same masked prompts as screening); no automatic outreach; external data retention `SOURCING_RETENTION_DAYS`; audit in `sourcing_reviews` + `activity_logs`; prompt-injection wrapping on JD and profiles | PASS by inspection + e2e RBAC assertions |

### Status by capability
- **Fully implemented and tested with live data (our own database)**: criteria generation, background runs, Talent candidate database and consented talent pool sources, bge-m3 retrieval, Qwen3 evaluation, dedup, shortlist workflow, schedules, dashboard.
- **Tested with fixtures only**: licensed-feed connector (fake provider), rate-limit / timeout / permission handling.
- **Awaiting provider authorization**: LinkedIn Talent Solutions, Naukri Resdex (credentials + API contract + adapter), any licensed feed (`SOURCING_FEED_URL/TOKEN`).
- **Not implemented by design**: Indeed candidate search (no API; scraping forbidden), any page scraping, CAPTCHA/proxy/session tricks, automated messaging.

## Find a Job visibility fix, Ollama model roles & semantic matching (1 Dec 2026, later session)
Environment as below plus `bge-m3` (1024-dim embeddings) and `qwen2.5:1.5b` on Ollama 0.40; `.env` now sets `AI_MODEL=qwen3:8b`, `AI_EMBED_MODEL=bge-m3`, `AI_LIGHT_MODEL=qwen2.5:1.5b`. The user's own job ("Oracle Fusion Finance Consultant", created from a JD upload during this session) was left untouched; the purge script only removes `E2E`/`UI` fixtures.

| Check | Method | Result |
|---|---|---|
| Root cause of "published job only appears after searching" | Reproduced with seeded rows: `setJobStatus` kept the original `published_at` on re-publish, so with 12+ newer jobs the job sorted onto page 2 of the client-side pagination (invisible by default) while the browser-side search filter ran over the full list and found it. Contributor: the listing fetched once on mount and never refreshed, so an open tab stayed stale | CONFIRMED (seeded 12 newer jobs + 1 re-published → index 13 → page 2) |
| Fix | every move into `published` stamps `published_at = now()` (slug/URL unchanged); `GET /api/jobs` is now the single server-side listing (one visibility rule, newest-first with id tie-break, `page`/`limit` 1–50, `q`/`search`, `country`/`category`, facets, `Cache-Control: no-store`); Find a Job fetches every view from the API (no browser-side filter/paging), refetches on focus/visibility and every 60 s while visible, and has loading / error (retry) / no-results / no-roles states | PASS |
| `pnpm test` — 46 tests | previous 39 + embeddings (config aliases `OLLAMA_*`, native `/api/embed`, OpenAI-compatible `/embeddings` with bearer token, error surfacing, cosine + rubric, matching texts strip contact details) + light-model classification (routes to the small model, enum-constrained, off without a model) | PASS |
| `pnpm test:e2e` — 127 assertions | previous 105 + visibility: draft hidden → published job FIRST on the empty-search listing → search by title / skill / `search` alias → no-results page → country+category filters and facets → `limit=1`, `page=999`, invalid paging 400 → `no-store` on listing and detail → published job past `closes_at` not listed / 404 → edit visible immediately with unchanged slug → unpublish removes it (404) → re-publish stamps a newer `published_at`, keeps the slug and is first again → activity log `job.paused`, `job.updated`; semantic: evaluation carries `semantic {bge-m3, cosine 0.662 → 69}`, `/jobs/:id/semantic-candidates` ranks the applicant (marked applied), `/candidates/semantic` ranks the matching CV first (75), query validation, backfill queued (202) | PASS (live Qwen3 + bge-m3; ≈ 15 min) |
| Browser — visibility (`visibility-ui.cjs`, 16 steps) | Find a Job open first → draft invisible → job published from the admin API → appears in the open tab after a focus refresh, first card, no search term → survives reload → search / location filter / no-results / clear → detail page with the existing form → edited company visible → unpublish removes it on the next refresh, URL 404 | PASS |
| Browser — semantic admin (`semantic-ui.cjs`, 7 steps) | apply with the sample CV → screened in 268 s with `semantic {score 64, cosine 0.637}` → screening panel shows "Semantic match (bge-m3)" → job editor "Find matches" lists the applicant (applied) → Candidates semantic search ranks them first → Integrations lists chat / embedding / light model roles and the "Index CVs" action → no page errors | PASS |
| Ordering bug found by the suite | the first run read the evaluation before the semantic signal was attached (3 s later): fixed by computing the signal before the evaluation row is written, so a `completed` evaluation is always whole | PASS after fix |
| Light model | `qwen2.5:1.5b` proposes a job category only when the JD names none, as a suggestion with a stated confidence (unit-tested with a fake server; the sample JD names a category, so the live suites did not exercise it) | NOT EXERCISED LIVE |
| Build / lint | `pnpm build` (AdminApp 280 kB / 54 kB gzip, JobDetailView 25 kB, index 92 kB); `oxlint` only pre-existing warnings | PASS |

### Still not available here
Anthropic / Hugging Face live calls (no credentials), OCR for scanned PDFs (no engine), Google Calendar / Meet and email sending (no OAuth client / provider — code paths unchanged from 30 Nov, still honest "not configured"), malware scanning. Ollama must run on or next to the deployed API host (see `docs/AI_MODELS.md` → "Running Ollama for a deployed backend"); it cannot be reached from a hosted backend on this Mac.

## AI-powered JD upload & job management (1 Dec 2026)
Environment: local PostgreSQL 16, Node 24.15, Ollama 0.40.18 with `qwen3:8b` (5.2 GB, CPU-only Intel i7 → ≈ 160 s per document) and `qwen2.5:1.5b`, `EMAIL_PROVIDER=none`, no `ANTHROPIC_API_KEY`, no Google OAuth client, no OCR engine installed. `.env` now points `AI_BASE_URL`/`AI_MODEL` at Ollama, so resume screening also runs through Qwen3 (slow but live).

| Check | Method | Result |
|---|---|---|
| `tsc -b` (frontend) and `tsc -p tsconfig.server.json` | type-check | PASS |
| `oxlint` | lint | PASS — remaining warnings are the pre-existing ones (fast-refresh helper exports, `Date` purity, ternary expressions in `public.ts`, set-state in `auth.tsx`) |
| `pnpm test` — 39 tests | vitest: previous 29 + `jdExtraction.test.ts` (10): PDF text layer read / image-only PDF yields no text / corrupt PDF rejected; rule-based extraction fills only stated facts (title, company, location, country, type, work mode, vacancies, urgency, salary 25,000–35,000 INR monthly, 6 months → 0.5 y, deadline, summary, responsibilities, skills, preferred skills, languages, education, benefits, highlights; website/certifications/suggestions empty); sparse JD flags `company.name`, `job.location`, `job.salary`, `job.experience`, `job.education`, `job.required_skills`; salary phrasings (12–18 LPA, AED range + commission, SAR 25k/month fixed, "Competitive"); experience phrasings (3-5 years, 8+ years, freshers); enum mapping and salary display; draft placeholders only where the table needs a value; fake-Ollama model path (document sent as untrusted data, JSON-schema `format`, `think:false` for Qwen3, `num_predict` 6000, normalisation of "Full-time"/"Hybrid"/"3"/"yes"/"20,000"/"aed"/"per month"); invalid JSON / schema failure / ECONNREFUSED / timeout all raise; normalisation never invents values | PASS |
| `pnpm test:e2e` — 105 assertions | scripted API workflow against the running server with Ollama `qwen3:8b` live: previous suite (resume screened by the model: score 82 by `ollama · qwen3:8b`, matched evidence) + JD flow: upload requires session → .txt / renamed executable / empty / 11 MB (413) rejected → corrupt PDF and image-only PDF accepted then **fail in extraction with explicit messages, no job created** → sample JD queued (`job_id` null) → duplicate upload 409 pointing at the earlier document → worker: extracted by `ollama · qwen3:8b`, draft created with company, structured salary, work mode, urgency, skills, linked to its document, hidden from the public site → admin PUT edits saved → field-level re-apply of the extraction → publish (explicit) → publish again idempotent → apply-to-live refused 409 → public JSON matches the approved record (title, company, salary, highlight, education) → original JD private (404) → listed on Find a Job → Apply Now creates an application linked to the generated job id → job detail lists its document → list search `q=flutter`, `extraction=failed` / `extraction=sourced` filters, applicant count → opt-in makes `GET /api/jobs/:id/document` serve byte-identical PDF → unpublish hides the job and refuses applications (404) → close removes job + document from public, keeps the application → duplicate as new draft → delete draft → re-run extraction completes without changing the job → viewer 403 on upload and publish → activity log (`job_document.uploaded`, `job.draft_generated`, `job.extraction_applied`, `job.duplicated`) → purge removes jobs, candidates and JD documents | PASS (≈ 14 min wall time with four Qwen3 calls on CPU; ≈ 1 min with the rule-based fallback) |
| Browser workflow — 45 steps | Playwright (`jd-ui.cjs`, Chrome): Job Management shows **Upload Job Description** + manual "New job" → modal states formats and 10 MB limit, rejects .txt client-side, shows file name/size → real XHR progress completes step 1 → server-driven steps 2–5 all marked done (`131` s with Qwen3) → "Review the draft" opens the editor pre-filled (title, company, salary 25000) with the extraction panel → original JD opens in the private viewer → edit + save → Preview page renders the real public component with both tabs and "Apply Now is disabled" → publish → public desktop page: approved title, company monogram + name, `₹25,000–₹35,000 / month`, `Full-time | Work from office | Min. 6 months`, confirmed highlight chip, Job description / Job role / Job requirements, About Company tab with company data, keyboard tab switching (ArrowLeft), Show more / Show less, **only Apply Now (no Call HR)** → Apply Now reaches the existing form → application submitted → 390 px: no horizontal overflow, sticky bottom Apply Now bar, tabs work, bar scrolls to the form → job list shows 1 applicant and the extraction state → Close from the list → public page gone → failed-extraction filter and dashboard render → no console/page errors | PASS on the final run (alone against Ollama). An earlier attempt that ran concurrently with the API suite stalled: the server finished the extraction after 5.5 min (queued behind four other Qwen3 calls) but the modal never reached "Ready for review" within 15 min; the root cause was not pinned down, so the modal now treats transient poll failures as retryable instead of ending the watch, and the test prints the modal state every 30 s |
| Live model extraction | `jd-ollama-check.mts` with `qwen3:8b` on `sample-jd.pdf` | PASS — 163 s, 663 in / 727 out tokens, every field correct, `needs_review` empty. The first attempt exposed two normaliser bugs (NaN from a precedence slip in the months→years mapping; bullet prefixes inside list items) — both fixed and covered by unit tests |
| Bundle split | `pnpm build` + inspection of `dist/index.html` and chunk imports | PASS after fix — the forced `admin` `manualChunks` rule made Rolldown absorb shared public modules into the admin chunk (600 kB) and preload it on every public page; removed in favour of the lazy `/admin/*` boundary: `AdminApp` 272 kB (52 kB gzip, not preloaded), shared `JobDetailView` 25 kB (6.5 kB gzip), public `JobDetailPage` imports nothing from admin |
| Responsive probe | Playwright at 360 / 390 / 768 / 1280 px on a published job (`mobile-probe.cjs`) | PASS after fix — no horizontal overflow at any width; the whole page was wrapped in one reveal animation whose in-view threshold a 4,000 px block never meets on a phone (body invisible until scroll), so only the header card animates now; the sticky Apply Now button no longer wraps onto two lines |
| Production build | `pnpm build` → `dist/` + `server-dist/` (migrations and the new PDF fixtures copied) | PASS |
| Data hygiene | `pnpm db:purge-test` now also removes `job_documents`, orphaned extraction queue jobs and JD files on disk; the e2e suite purges after itself | PASS |

### Screens captured (session scratchpad `qa/shots/`)
`jd-01-jobs-list`, `jd-02-modal-file`, `jd-03-modal-processing`, `jd-04-modal-done`, `jd-05-editor`, `jd-06-preview`, `jd-07-public-desktop`, `jd-08-public-mobile`, `jd-09-public-mobile-apply`, `jd-10-jobs-list-after`.

### Not verified / outstanding
- **Anthropic** and **Hugging Face / other OpenAI-compatible** JD extraction: unit-tested with fake servers only (no credentials here). Same transport code as the Ollama path that was verified live.
- **Scanned PDFs**: no OCR engine exists on this machine, so they fail with an explicit "scanned or image-only" message rather than being extracted. Adding OCR means extending `extractText` (e.g. `tesseract` CLI or a hosted OCR) — documented in `docs/RECRUITMENT_AUTOMATION.md`.
- **DOCX JD**: the DOCX text path (`mammoth`) is the same one verified for CVs on 30 Nov; no DOCX JD fixture was run through the full upload flow today.
- **Concurrent admin updates**: last write wins on `PUT /jobs/:id` (no version check), as before this change.
- **Malware scanning**: not available in this environment; uploads are magic-number checked, size-limited, stored under random keys outside any public path and only streamed back to authenticated staff.
- Everything remains **uncommitted** on `main` (the user has not asked for a commit or push).

## Recruitment automation & admin dashboard (30 Nov 2026, later session)
Environment: local PostgreSQL 16, Node 24.15, Chrome via Playwright (installed browser), `EMAIL_PROVIDER=none`, no `ANTHROPIC_API_KEY`, no Google OAuth client.

| Check | Method | Result |
|---|---|---|
| `tsc -b` (frontend) and `tsc -p tsconfig.server.json` | type-check | PASS |
| `oxlint` | lint | PASS — remaining warnings are pre-existing (fast-refresh helper exports, `Date` purity in week calendar, ternary expressions in `public.ts`) |
| `pnpm test` — 23 tests | vitest: previous 17 + deterministic screening (strong vs weak resume, evidence, verification items, protected-characteristic redaction), resume structure extraction (contacts, skills, "2019 – Present" span), template rendering, pipeline transition rules, slot suggestion around busy intervals / working hours | PASS |
| `pnpm test:e2e` — 57 assertions | scripted API workflow against the running server: previous 19 + worker screens a real text PDF (extraction status, skills found, score ≥ 60 with matched evidence, verification items) → auto-move to Admin Review → Kanban query with `minScore` → drag to Shortlisted rejected 409 → scheduling before approval rejected 409 → approve → shortlisted with decision row + history → schedule (round, interviewer, `calendar_status=none`) → stage Interview Scheduled → double booking 409 → reminder jobs queued (24 h, 1 h) → delivery rows `application_received`, `candidate_shortlisted`, `interview_invitation` → nothing marked `sent` without a provider → complete → `interviewed` → hired → team member created with one-time password → viewer login → viewer 403 on decision / team / resume download, 200 on pipeline → reports from DB → activity log entries (`application.stage_moved`, `screening.approved`, `interview.scheduled`, `interview.completed`, `team.member_created`) → logout | PASS |
| Browser workflow — 36 steps | Playwright (`automation-ui.cjs`): overview counters → regrouped sidebar (3 groups, 7 new items) → job with mandatory/preferred skills persisted → public apply with PDF → card appears in Admin Review with parsed skills after background screening → drag to Shortlisted refused with explanation, card snaps back → drawer shows rule-based explainable screening → Approve moves card → schedule from drawer moves card to Interview Scheduled → application page shows round + decision log → screening, automation (job monitor), communications (log + templates), reports, integrations ("not configured" shown honestly), team (one-time password) pages render → viewer sees restricted nav, read-only pipeline, 403 on team → no console/page errors | PASS |
| Responsive | 390 px probe of all 8 new/changed admin pages for document overflow | PASS after fixes (card/table `min-w-0`, positioned Kanban card for the sr-only label) |
| Production build | `pnpm build` → `dist/` (admin chunk 365 kB / 88 kB gzip) + `server-dist/` with migrations and the PDF fixture | PASS |
| Idempotency | unique `idempotency_key` on `background_jobs` and `notification_deliveries`; re-running intake / reminders / calendar sync does not duplicate | PASS (observed in e2e reruns) |

### Screens captured (session scratchpad `qa/shots/`)
`auto-overview`, `auto-pipeline`, `auto-drawer`, `auto-application`, `auto-automation`, `auto-integrations`, `auto-team`, `auto-pipeline-mobile`.

### Model backends (later the same day)
| Check | Method | Result |
|---|---|---|
| Provider resolution + OpenAI-compatible + Ollama evaluators | vitest with fake streaming servers (SSE and NDJSON): schema/format sent, bearer token, json_schema→json_object fallback, clamping, refusal/invalid-JSON/HTTP-error/timeout handling, `maxLength` stripped from the grammar schema | PASS (6 tests, suite now 29) |
| **Ollama live** | `qwen2.5:1.5b` on this CPU-only laptop through the native `/api/chat` path with structured output: a sample CV screened against a Node.js job → validated JSON (score, breakdown, matched evidence, verification items, questions) in ≈ 20 s | PASS — but the 1.5B model's evidence is thin (one matched skill, a hallucinated LinkedIn reference); use a 7B+ model for real screening |
| Findings fixed during the live check | (1) OpenAI-compatible endpoint of Ollama truncates at 4096 tokens → native API with `num_ctx`; (2) Node fetch gives up after 5 min without headers → streaming; (3) unbounded arrays let the model loop for 11k tokens → `maxItems` + `num_predict`; (4) `maxLength` in the grammar slowed generation to 0.06 tok/s → stripped; (5) repetition loop inside a string → `repeat_penalty 1.15` | — |
| Test-data purge | `pnpm db:purge-test --all` removed 18 jobs, 17 candidates, 17 applications, 6 test members, 97 events, 215 activity rows, 62 queue jobs, 36 deliveries and 17 orphan resume files; e2e now purges after itself (verified: 0 jobs / 0 candidates afterwards) | PASS |

### Not verified (credentials not available in this environment)
- **Anthropic model evaluation** — code path (`llmEvaluation`, structured output, refusal handling, fallback) is unexecuted; the deterministic path and the Ollama path are what the tests exercised.
- **Hugging Face / other hosted OpenAI-compatible servers** — unit-tested against a fake server only.
- **Google Calendar / Meet** — OAuth flow, free/busy, event + Meet creation, reschedule/cancel sync are unexecuted; conflict detection against the local interviews table and slot suggestion are tested.
- **Email sending** — Resend call unexecuted; queueing, templating, idempotency and `skipped` logging tested.
- Legacy `.doc` parsing (stored, not parsed, status `unsupported`); DOCX parsing is implemented via mammoth but the e2e uses a PDF.
- Load behaviour of the worker with many concurrent applications; multi-replica deployment.

## Admin portal & backend (30 Nov 2026)
Environment: local PostgreSQL 16.14, Node 24.15, Chrome 157 via Playwright, `RESUME_STORAGE_PROVIDER=local`.

| Check | Method | Result |
|---|---|---|
| `tsc -b` (frontend) and `tsc -p tsconfig.server.json` | type-check | PASS |
| `oxlint src server` | lint | PASS (2 pre-existing fast-refresh warnings in `Field.tsx`) |
| `pnpm test` — 17 tests | vitest unit (resume sniffing, analytics helpers, slug, config) + supertest integration (health, 401 on every admin route without session, 403 without CSRF header, 403 cross-origin, validation 400, 404 unpublished job, security headers, analytics cookie flags) | PASS |
| `pnpm test:e2e` — 29 assertions | scripted API workflow: login (wrong password, lockout layer, cookie flags) → draft job hidden → publish → public listing + detail → apply with PDF → duplicate 409 → renamed executable 400 → application stored with resume → candidate search → preview (inline PDF) → download (byte-identical) → download without session 401 → status change + history → interview → analytics event → activity log entries → logout invalidates | PASS |
| Browser workflow — 21 steps | Playwright: footer **Admin Login** link → `/admin/login` → unauthenticated deep link redirects → wrong password error → login → dashboard (no localStorage auth state) → create + publish job in UI → appears on public Find a Job → public detail → apply with PDF upload → genuine confirmation → admin list → application detail → resume preview iframe from authenticated API → download as attachment → status change persists after refresh → schedule interview → calendar → activity log → analytics page → admin-entered contact details render on public Contact page → sign out locks API → mobile login | PASS |
| Production mode | `pnpm build` then `NODE_ENV=production node server-dist/index.js`: home 200 HTML, deep route 200, `/admin/login` 200, `/api/health` 200, hashed assets `max-age=31536000, immutable`, CSP/HSTS/nosniff/referrer headers present, admin API 401 without session | PASS |
| Rate limiting | 10 login attempts/15 min per IP (observed 429 during repeated runs), 5 failures/15 min per email lockout | PASS |
| Resume safety | random storage key, private directory, magic-number check, 5 MB cap, no public URL, every preview/download logged | PASS |

### Screens captured
`admin-login`, `admin-dashboard`, `admin-job-editor`, `public-jobs`, `public-applied`, `admin-resume-preview`, `admin-application`, `admin-analytics`, `admin-mobile` (session scratchpad).

### Not verified / outstanding
- Email delivery (no provider key): reset links are printed to the server log in `none` mode.
- S3/Spaces storage provider (no bucket credentials): code path exists, untested against a live bucket.
- Malware scanning: not available in the environment; `scan_status` placeholder.
- Production hosting: DigitalOcean component must be converted from Static Site to Web Service with a managed PostgreSQL (`docs/DEPLOYMENT.md`); not performed from this session.
- Load testing of the API; Safari/Firefox; screen-reader walkthrough of the admin.

## Public site (V2 rebuild, 11 Nov 2026)

Method: `tsc -b` + `vite build` → Playwright (Chrome 157, installed browser) sweep of all 14 routes at 1440×900 and 390×844 (plus earlier 1280/768/360 passes on the shared layout) checking console/page errors, failed requests, horizontal overflow, broken images, missing alt, heading count, small pointer targets and internal-link validity; full-page screenshots reviewed for hero brightness, section variety and footer height.

## Build & static
| Check | Result |
|---|---|
| `tsc -b` | PASS |
| `vite build` | PASS — main bundle 277 kB (86 kB gzip); motion 179 kB; router 98 kB; pages code-split |
| `oxlint` | PASS — 2 non-blocking fast-refresh warnings (`PageChrome.tsx` helper exports) |
| Competitor content scan | PASS — no "Aventus", no aventusglobal URLs, no PDF-derived images in `src/` or `public/` |

## Route sweep (dev server, after fixes)
| Check | Result |
|---|---|
| Console / page errors | PASS — 0 on all routes (duplicate React keys in the credibility grid were found and fixed) |
| Overflow at 390 / 1440 | PASS — 0 px |
| Broken images / missing alt | PASS — 0 / 0 |
| One `<h1>` per page | PASS |
| Internal links | PASS — 20 distinct paths, 0 unknown (no links to unbuilt routes) |
| Pointer targets | PASS — only the visually-hidden skip link flagged |

## Design review against V2 brief
| Requirement | Result |
|---|---|
| Hero 100vh, bright natural image, subject visible, restrained gradient | PASS — `min-h-[100svh]`; grade +6% brightness/−10% saturation; gradient confined to the left column and base; façade uncovered |
| Natural, compact typography | PASS — display scale reduced (h1 ≤ 76px), body 16px/1.6, lede ≤ 18px, eyebrow tracking 0.14em |
| Distinct section designs | PASS — split intro, bento credibility, horizontal pinned services, three offset sector panels, charcoal process band, editorial theme grid, cinematic CTA |
| Compact footer (target ≈220–300px) | PARTIAL — 335 px at 1440 (was 517). Four columns, slim newsletter inside the brand column, single legal line; remaining height is readable 14px link text. 799 px at 390 (two-column stacking). |
| Only verified business facts | PASS — see docs/BUSINESS_INFORMATION_REQUIRED.md; no numbers, clients, people, offices or contacts |
| No empty routes | PASS — 13 content routes + 404; unbuilt routes documented in docs/SITEMAP.md |
| Reduced motion | PASS — static hero, native carousel, no parallax (MotionConfig + hooks) |

## Interaction pass (carried over from V1 components, re-run on V2 routes)
Desktop dropdowns (hover/Enter/Escape) · mobile menu (focus, scroll lock, Escape, closes on navigation) · pinned horizontal Talent Solutions (progress, prev/next, keyboard focus scrolls) · job board URL filters and empty state · enquiry/hire forms validation, focus to first error, honest "not connected" state · newsletter not-connected state — all PASS.

## NOT VERIFIED
Real form submission (no endpoint) · Lighthouse scores · VoiceOver walkthrough · Safari/Firefox · Unsplash licence re-check per photo page (recorded for pre-launch in docs/ASSET_INVENTORY.md).

## Blocked / dependencies
Form, newsletter and jobs endpoints · approved DY logo SVG · contact details and social URLs · legal privacy text · confirmation of service line-up and sector framework · production domain.
