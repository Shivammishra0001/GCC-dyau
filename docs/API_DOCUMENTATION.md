# API Documentation

Base path `/api`. All responses are JSON unless noted. Errors: `{ "error": string, "details"?: [{ path, message }] }`.

## Conventions
- **Admin endpoints** require the `dy_admin` session cookie (set by login) **and**, for POST/PUT/PATCH/DELETE, the header `X-Requested-With: fetch` plus a same-origin `Origin`/`Referer`. Missing session → `401`; missing header / foreign origin → `403`.
- Rate limits: `/api/*` 600/min; public writes 20/10 min; events 120/min; login & reset 10/15 min (all per IP).
- Timestamps are ISO-8601 UTC. IDs are UUIDs.

## Public
| Method | Path | Body | Response |
|---|---|---|---|
| GET | `/health` | — | `{ ok: true }` (checks DB) |
| GET | `/jobs?q&search&country&location&category&page&limit` | — | `{ items: Job[], total, page, limit, facets: { countries[], categories[], categoryCounts: { category, count }[] } }` — `categoryCounts` always lists every canonical sector (Technology & Digital, Banking & Financial Services, Engineering & Infrastructure, Healthcare & Life Sciences, Consumer, Retail & Services, Corporate Functions) with its live count, zero included, plus any stored value outside the list; `category=` matches the canonical name or any of its aliases (e.g. `Technology`) — published and not past `closes_at`, **newest publication first**, paged (`limit` 1–50, default 12). `q` (alias `search`) matches title, location, company, category and required skills. Same visibility rule for the default listing and any search. `Cache-Control: no-store` |
| GET | `/jobs/:idOrSlug` | — | `Job` or 404 |
| GET | `/jobs/:id/document` | — | the original uploaded JD (PDF/DOCX, inline) **only** when the job is live and an admin switched on `sourceDocumentPublic`; otherwise 404. Never lists or exposes documents of unpublished jobs. |
| POST | `/talent/submissions` | multipart: `fullName`, `email`, `phone?`, `location?`, `currentDesignation?`, `currentCompany?`, `totalExperienceYears?`, `skills?`, `preferredLocation?`, `noticePeriod?`, `linkedin?`, `message?`, `consentPrivacy` (required), `consentFutureRoles?`, `clientKey?` (idempotency), `updateToken?` (signed update link), `resume` (file), `website` (honeypot) | `201 { ok, reference, candidateReference, kind }` · `200` on replay of the same `clientKey` · 400 · 413 · 429 |
| GET | `/talent/submissions/:reference?email=` | reference + the submitting email | `{ reference, status, steps[] }` · 404 when the pair does not match |
| GET | `/talent/update-link/:token` | signed token from the receipt email | `{ valid, candidate: { fullName, email } }` |
| POST | `/jobs/:id/apply` | multipart: `fullName`, `email`, `phone?`, `location?`, `headline?`, `linkedin?`, `coverMessage?`, `resume` (file, PDF/DOC/DOCX ≤ `RESUME_MAX_MB`), `website` (honeypot, must be empty) | `201 { ok, applicationId, jobTitle }` · 400 validation/type mismatch · 404 job not open · 409 already applied · 413 too large |
| POST | `/enquiries` | multipart: `audience` (candidate\|employer), `fullName`, `email`, `enquiry`, `context?`, `cv?` (candidate only) | `201 { ok, id }` |
| POST | `/employer-enquiries` | JSON: `name`, `company`, `email`, `phone?`, `location?`, `roles`, `details?` | `201 { ok, id }` |
| POST | `/newsletter` | JSON `{ email }` | `201 { ok }` (idempotent) |
| GET | `/content/settings` | — | `SiteSettings` (public, cached 60 s) |
| GET | `/content/testimonials` · `/content/case-studies` · `/content/articles` | — | published items (bodies omitted from lists) |
| GET | `/content/case-studies/:slug` · `/content/articles/:slug` | — | item or 404 |
| POST | `/events` | JSON `{ event, path, referrer?, jobId?, meta? }`; `event` ∈ page_view, job_view, application_start, application_submit, hire_talent_click, employer_enquiry_submit, enquiry_submit | `204`; sets anonymous `dy_vid` (1 y) and `dy_sid` (30 min) cookies |

`Job` fields: `id, slug, title, location, country, category, employment_type (permanent|contract|interim|executive|part_time|internship), salary_range, summary, description, responsibilities, department, required_skills[], preferred_skills[], min_experience_years, max_experience_years, vacancies, status, published_at, closes_at, created_at, updated_at`, plus the structured fields the public job page renders: `company_name, company_description, company_website, company_location, work_mode (on_site|remote|hybrid), salary_min, salary_max, salary_currency, salary_period (hourly|daily|weekly|monthly|yearly), salary_notes, education[], certifications[], languages[], benefits[], technologies[], highlights[], urgent, source_document_public`. Fields the record does not have are `null`/`[]` and the page hides them.

## Admin — authentication (`/api/admin/auth`)
| Method | Path | Body | Notes |
|---|---|---|---|
| POST | `/login` | `{ email, password }` | 200 `{ user }` + session cookie; 401 wrong credentials or locked (5 failures/15 min); 429 rate limited |
| POST | `/logout` | — | 204 |
| GET | `/me` | — | `{ user }` or 401 |
| POST | `/change-password` | `{ currentPassword, newPassword }` (≥ 8 chars) | 200 |
| POST | `/forgot-password` | `{ email }` | always 200; emails/logs a 30-min reset link |
| POST | `/reset-password` | `{ token, newPassword }` | 200; invalidates all sessions |

## Admin — data (`/api/admin`, session required)
| Method | Path | Purpose |
|---|---|---|
| GET | `/dashboard` | counts, recent applications, pipeline, upcoming interviews |
| GET | `/analytics?days=30` | totals, daily series, pages, sources, devices, countries, job pages, funnel |
| GET | `/activity?page&limit&entityType` | audit log (paged) |
| GET / POST | `/notifications`, `/notifications/read-all` | inbox |
| GET | `/jobs?page&limit&status&q&extraction` | **paged** `{ items, total }`; `q` searches title / company / location / category; `extraction` ∈ `failed`, `completed`, `processing`, `sourced` (jobs created from an uploaded JD). Items carry `application_count` and the source document's `extraction_status`, `extraction_provider`, `extraction_model`, `source_filename`, `needs_review[]` |
| POST | `/jobs` | [jobs.manage] create (draft). Body: the fields above in camelCase (`title, location, country, category?, employmentType, salaryRange?, summary?, description, closesAt?, department?, responsibilities?, requiredSkills[], preferredSkills[], minExperienceYears?, maxExperienceYears?, vacancies, assignedRecruiterId?, scoringWeights?, aiScreeningEnabled, companyName?, companyDescription?, companyWebsite?, companyLocation?, workMode?, salaryMin?, salaryMax?, salaryCurrency?, salaryPeriod?, salaryNotes?, education[], certifications[], languages[], benefits[], technologies[], highlights[], urgent, sourceDocumentPublic`) |
| GET / PUT | `/jobs/:id` | read (with `documents[]` — the uploaded JDs linked to it) / [jobs.manage] update. The slug (public URL) is kept unless the title changes |
| POST | `/jobs/:id/status` | [jobs.manage] `{ status }` — allowed transitions: draft→published/archived; published→paused/closed/archived; paused→published/closed/archived; closed→published/archived; archived→draft (409 otherwise). **Idempotent**: the current status is returned unchanged with 200. Publishing records `reviewed_by` / `reviewed_at` |
| POST | `/jobs/:id/duplicate` | [jobs.manage] 201 — new draft "Copy of …" with the same content, new slug, no applications, no source document |
| DELETE | `/jobs/:id` | [jobs.delete] 204; 409 if it has applications |
| POST | `/jobs/upload-jd` | [jobs.manage] multipart `document` (PDF/DOCX ≤ `JD_MAX_MB`, magic-number checked), optional `force=true`, `jobId`. Stores the file privately, queues `extract_job_description`, returns `201 JobDocument` (`extraction_status: queued`). `409 { details: { documentId, jobId, jobTitle, jobStatus } }` when the same bytes were uploaded before (unless `force`); 400 type / empty / mismatch; 413 too large |
| GET | `/jobs/documents/:id` | `JobDocument`: `extraction_status` (`queued → extracting_text → analyzing → structuring → completed | failed`), `extraction_provider` (`anthropic | ollama | openai_compatible | heuristic`), `extraction_model`, `extraction_result` (validated JSON, see `server/services/jdExtraction.ts`), `needs_review[]`, `ai_error` (model failed → rule-based fallback used), `error` (document unreadable / scanned / empty), token counts, linked `job { id, slug, title, status }` |
| GET | `/jobs/documents/:id/file` | [jobs.manage] streams the original document inline (private; access is logged) |
| GET | `/jobs/:id/semantic-candidates?limit` | `{ model, indexed, items[] }` — every indexed CV ranked by embedding similarity with the job (`cosine`, `score` 0–100, `applied`). 409 without an embedding model |
| GET | `/candidates/semantic?q&limit` | semantic CV search for a free-text profile description; same shape. 409 without an embedding model |
| POST | `/candidates/semantic/index` | [automation.manage] 202 — queues a background pass embedding every parsed CV that has no vector yet |
| POST | `/jobs/documents/:id/retry` | [jobs.manage] 202 — re-queues extraction. Never changes the job |
| POST | `/jobs/documents/:id/apply` | [jobs.manage] `{ fields?: string[] }` — copies the latest extraction onto the linked job (all content fields, or only the named ones). 409 while the job is `published` |
| GET | `/applications?page&limit&status&jobId&q` | paged list with candidate + job + latest resume id |
| GET | `/applications/:id` | detail with history, notes, interviews, resumes, decisions, AI fields |
| POST | `/applications/:id/status` | `{ status, note? }` — validated by the pipeline rules (409 with an explanation when not allowed) |
| POST | `/applications/:id/notes` | `{ body }` |
| GET | `/candidates?page&limit&q&jobId&status` | paged |
| GET / PUT | `/candidates/:id` | detail (applications, resumes) / update profile (`fullName, phone, location, headline, skills[], experience, linkedin`) |
| GET | `/resumes/:id/meta` | metadata (no storage key) |
| GET | `/resumes/:id/preview` | file inline (`Content-Disposition: inline`, sandboxed CSP, no-store) |
| GET | `/resumes/:id/download` | file as attachment |
| GET | `/interviews?from&to&status` | list (ISO range) |
| POST | `/interviews` | `{ applicationId, scheduledAt, durationMin, mode (video\|phone\|in_person), location?, interviewer?, notes? }` — moves application to `interviewing` |
| PATCH | `/interviews/:id` | partial update incl. `status` (scheduled\|completed\|cancelled\|no_show) |
| GET / POST | `/interviews/:id/feedback` | feedback list / add `{ rating?, recommendation?, body }` |
| GET | `/enquiries/:kind?status` | kind = contact \| employer |
| POST | `/enquiries/:kind/:id/status` | `{ status: new\|in_progress\|closed }` |
| GET | `/subscribers` | newsletter list |
| GET / PUT | `/content/settings` | site settings (contact, social, map, hero copy, siteUrl, announcement) |
| GET / POST | `/content/testimonials` · `/content/case-studies` · `/content/articles` | list / create |
| PUT / DELETE | `/content/{collection}/:id` | update / delete |

### Scraping — candidate sourcing (`/api/admin/scraping`, see `docs/SOURCING.md`)
| Method | Path | Purpose |
|---|---|---|
| GET | `/scraping/overview` | [sourcing.view] counters from the database (runs, active, failed, profiles, evaluated, shortlisted, new, identity reviews, last success) + source statuses |
| GET | `/scraping/sources?fresh` | [sourcing.view] every connector with a live `status` (`connected` · `not_connected` · `authorization_required` · `unavailable` · `not_supported`), `detail`, `requires[]`, `usageRestrictions`, `setupHelp`, `enabled`, `lastSyncAt` |
| PATCH | `/scraping/sources/:id` | [sourcing.configure] `{ enabled }` |
| POST | `/scraping/criteria` | [sourcing.manage] `{ jobId }` → `{ criteria, source: model\|heuristic, model, notes[] }` — criteria from the job record, optionally enriched by the chat model and validated against the JD |
| POST | `/scraping/search` | [sourcing.manage] `{ jobId, sources[], criteria, maxResults }` → 202 run (`queued`); runs in the background queue |
| GET | `/scraping/runs?page&limit&status&jobId` | [sourcing.view] history `{ items, total }` |
| GET | `/scraping/runs/:id` | run with per-source `progress`, counters, criteria |
| GET | `/scraping/runs/:id/results?page&status&source&minScore&q&duplicates` | matches ranked by score (duplicates hidden unless `duplicates=true`) |
| POST | `/scraping/runs/:id/cancel` · `/complete` | [sourcing.manage] request cancellation (checked between steps) · mark reviewed |
| GET | `/scraping/matches/:id` | profile, evaluation (same shape as screening), semantic signal, source provenance, review history, earlier runs |
| POST | `/scraping/matches/:id/shortlist` | [sourcing.manage] `{ note? }` → SHORTLISTED (records reviewer + time) |
| POST | `/scraping/matches/:id/review` | [sourcing.manage] `{ action: reviewed\|shortlisted\|contact_approved\|contacted\|interested\|not_interested\|archived\|note\|assign\|identity_confirmed, note?, recruiterId? }` — transitions enforced (409 otherwise); `applied` is never settable here |
| GET | `/scraping/shortlist?page&jobId&status&q` | shortlisted / contact-approved / contacted / interested / applied |
| GET / POST / PUT / DELETE | `/scraping/schedules[/:id]` | [sourcing.configure] `{ jobId, frequency: manual\|daily\|weekly\|on_new, sources[], criteria, maxResults, enabled }` |

### Recruitment automation (all require a session; role shown in brackets, see `docs/RECRUITMENT_AUTOMATION.md`)
| Method | Path | Purpose |
|---|---|---|
| GET | `/overview` | live counters (`total_applications, new_today, pending_screening, pending_approval, shortlisted, upcoming_interviews, completed_interviews, open_positions, failed_jobs, failed_screenings`) + integration status [all] |
| GET | `/pipeline?jobId&recruiterId&q&skill&minScore&maxScore&minExperience&from&to&stage` | Kanban cards (`stages`, `sideStages`, `items`); interviewers only see assigned applications [all] |
| POST | `/pipeline/:id/move` | `{ status, note? }` validated transition [recruiter+] |
| POST | `/pipeline/:id/assign` | `{ recruiterId?, priority?, followUpAt? }` [recruiter+] |
| GET | `/applications/:id/screening` | latest evaluations, parsed resume structure, AI status [all, interviewer if assigned] |
| POST | `/applications/:id/screening/rerun` | queue a new evaluation (202) [recruiter+] |
| POST | `/applications/:id/decision` | `{ decision: approved\|hold\|rejected, reason? }` → shortlisted / on_hold / rejected, logged in `screening_decisions`, candidate email [recruiter+] |
| GET | `/interviewers` | active members who can interview, with calendar flag [all] |
| GET | `/interviews/availability?interviewerId&from&days&durationMin` | Google free/busy + local interviews → suggested slots (`configured:false` without Google) [recruiter+] |
| POST | `/interviews/schedule` | `{ applicationId, interviewerId?, scheduledAt, durationMin, mode, round (initial_screening\|technical\|managerial\|hr\|final), location?, notes?, timezone? }` — 409 if not shortlisted or the interviewer is busy; queues calendar sync, invitation and reminders [recruiter+] |
| POST | `/interviews/:id/reschedule` | `{ scheduledAt }` — conflict check, calendar update, rescheduled email, reminders re-queued [recruiter+] |
| POST | `/interviews/:id/close` | `{ status: completed\|cancelled\|no_show }` — completed moves the application to `interviewed`; cancelled removes the event and emails the candidate [interviewer+ (cancel: recruiter+)] |
| GET / POST | `/team` | list members with workload / create `{ email, name, role, timezone }` → one-time password returned once [admin+] |
| PATCH | `/team/:id` | `{ name?, role?, is_active?, timezone? }` (super_admin protected) [admin+] |
| POST | `/team/:id/reset-password` | new one-time password, sessions ended [admin+] |
| GET | `/integrations` | configured/connected state of Google, AI model, email, storage (no secrets) [all] + `settings` catalogue: `{ mode: db\|env, dedicatedKey, integrations: [{ id, name, description, docs, status, detail, checks[], checkedAt, lastChangedAt, lastChangedBy, fields: [{ key, label, kind, source: dashboard\|environment\|default, set, value (null for secrets) }] }] }` — see `docs/INTEGRATIONS.md` |
| GET | `/integrations/catalog` | the `settings` object alone [all] |
| PUT | `/integrations/:id` | [integrations.manage] `{ values: { KEY: string \| null } }` → validate (field kind + full config schema) → store encrypted → apply live → run the check → `{ changed[], result, catalog }`; empty secret keeps the stored one, `null` clears the dashboard value; 400 on validation, 409 when locked to the environment |
| POST | `/integrations/:id/reset` | [integrations.manage] remove every dashboard value of the integration → `{ changed[], result, catalog }` |
| POST | `/integrations/:id/test` | [integrations.manage] live connection check → `{ status, detail, checks[] }` |
| POST | `/integrations/sync` | [integrations.manage] check all → `{ results: { id: result }, catalog }` |
| POST | `/integrations/email/test-send` | [integrations.manage] real message to the signed-in admin through the provider → `{ ok, to, id }`; 409 when no provider, 502 with the provider's answer on failure |
| GET | `/integrations/google/connect` | `{ url }` to start OAuth for the current user [interviewer+] |
| GET | `/integrations/google/callback` | OAuth redirect target → `/admin/integrations?google=connected\|error` |
| POST / PUT | `/integrations/google/disconnect` · `/integrations/google/prefs` | remove connection / `{ timezone?, working_hours? }` |
| GET / PUT | `/automation` | `{ settings, queue, workerEnabled }` / save settings (`autoScreening, autoMoveToReview, notifyRecruiterOnReview, emailCandidateOnReceipt, emailCandidateOnDecision, reminderHours[], weights{}` must sum to 1) [admin+] |
| GET | `/automation/jobs?page&limit&status&type` | background job monitor [all] |
| POST | `/automation/jobs/:id/retry` | re-queue a failed/dead job [admin+] |
| GET | `/communications/deliveries?page&limit&status&relatedId` | email delivery log [recruiter+] |
| GET / PUT | `/communications/templates` · `/communications/templates/:key` | templates / `{ subject, body_text, enabled }` [recruiter+ / admin+] |
| GET | `/reports?days=30` | applications per job, time to decision, conversion, time to hire, pipeline, workload, interviews, screening status [viewer+] |

Retries and timeouts: the browser client does not retry automatically; public forms show the server message and let the visitor resubmit. Duplicate applications are rejected by the database constraint, so a double-click cannot create two records.


## Admin — Talent Data Bank (`/api/admin/talent`, session required)
See `docs/TALENT_DATA_BANK.md` §8 for the endpoint list and §6 for permissions. All list endpoints paginate; `POST /talent/candidates/query` takes the validated filter object (`candidateFilters`) as JSON; `POST /talent/search/translate` returns the filters a sentence was translated into plus optional semantic hits — the client then runs the normal query with them.

## Admin — Workforce 360 foundation (`/api/admin`, session required; Phase 1, 24 Dec 2026)

Roles are additive: `/auth/login` and `/auth/me` return `user.roles` (every held role) and `workspace` (where the UI lands: `/admin/dashboard`, `/admin/hr`, `/admin/finance`, `/portal`, `/client`). Accounts holding only portal roles (`employee`, `client`) receive `403 This account has no workspace yet` at admin sign-in until their portals ship.

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/features` | any session | `{ items: [{ key, enabled, description, updated_at, updated_by_email }] }` — 15 module switches |
| PUT | `/features/:key` | `features.manage` | body `{ enabled }`; unknown key → 404; routes of a switched-off module answer 403 |
| GET | `/team/assignable-roles` | `team.manage` | `{ roles }` the caller may grant (admins: all but super_admin; HR managers: recruiter, interviewer, viewer, employee) |
| POST | `/team` | `team.manage` | existing, now accepts `roles: Role[]` (additional roles); every role must be within the caller's ceiling (403 otherwise) |
| PATCH | `/team/:id` | `team.manage` | existing, now accepts `roles`; a member holding a role above the caller's ceiling cannot be managed |
| GET | `/org/entities?all=true` | `org.view` | GCC legal entities (`code, name, country, state, city, address, tax_id, registration_no, currency, timezone, is_active, scoped_users`) |
| POST | `/org/entities` | `org.manage` | `{ code, name, country (ISO-2), currency (ISO-3), state?, city?, address?, taxId?, registrationNo?, timezone?, isActive? }`; duplicate code → 409 |
| PATCH | `/org/entities/:id` | `org.manage` | partial update |
| PUT | `/org/users/:id/scopes` | `org.manage` | `{ entityIds }` — empty = unrestricted; scope is loaded into the session on every request |
| GET | `/hr/overview` | `hr.view` + module `hr_workspace` | `{ counts, mine, stages, recentSubmissions, myInterviews }` — all live counts |
| GET | `/applications?assignedTo=me|<uuid>` | `applications.view` | existing list, new filter |

## Admin — Workforce 360 Phase 2: ownership, referrals, placements, AI drafts (`/api/admin`, session required; 24 Dec 2026)

All routes below also require the **`attribution` module** to be on (`PUT /features/attribution`), otherwise 403. Public: `POST /api/talent/submissions` accepts an optional `referral` field (the `?ref=` token of a recruiter link).

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/talent/candidates/:id/attribution` | `attribution.view` | `{ sourced_by, sourced_at, acquisition_channel, referral_link_id, assigned_recruiter_id, *_name, referral_label, history[], placements[] }` |
| POST | `/talent/candidates/:id/attribution` | `attribution.correct` (HR/admins) | `{ sourcedBy: uuid|null, reason (≥5) }` — audited correction of the original sourcer (R2.1) |
| POST | `/talent/candidates/:id/assign` | `talent.manage` | `{ recruiterId: uuid|null, reason? }` — current working recruiter (R2.3) |
| GET | `/attribution/me` | `attribution.view` | `{ sourced, sourcing_credits, closing_credits, active_links }` for the signed-in user |
| POST | `/talent/candidates/upload` | `talent.manage` | multipart: `resume` + `fullName, email, phone?, location?, currentDesignation?, currentCompany?, …, consentConfirmed=true`; same intake as the portal, channel `recruiter_upload`, sourcer = caller, no candidate email; 201 `{ candidateId, submissionId, reference, kind, replay }` |
| GET | `/referrals?all=true` | `attribution.view` | own links; `all=true` lists everyone's for `attribution.correct` holders; `{ items, origin }` (link = `origin/submit-resume?ref=token`) |
| POST | `/referrals` | `talent.manage` | `{ label, expiresAt? }` → 201 link with `token` |
| POST | `/referrals/:id/active` | `talent.manage` | `{ active }` — own links, or any for HR/admins |
| GET | `/placements?page&limit&status&recruiterId=me|uuid` | `attribution.view` | `{ items, total }` with candidate/job/recruiter names |
| POST | `/placements` | `placements.manage` | `{ candidateId, applicationId?, jobId?, engagementType?, startDate?, closingRecruiterId?, creditSplit?, notes? }`; freezes the candidate's sourcing credit; 409 if the application already has a live placement |
| GET | `/placements/:id` | `attribution.view` | |
| PATCH | `/placements/:id` | `placements.manage` | partial; a change to `creditSplit`, `sourcingRecruiterId` or `closingRecruiterId` requires `reason` (≥5) → otherwise 400; split must total 100 |
| POST | `/talent/candidates/:id/summary` | `talent.manage` | AI draft `{ summary, strengths, gaps, suggested_roles, model, generated_at, generated_by }` stored in `candidates.ai_summary`; 400 when no model is configured |
| GET | `/applications/:id/interview-questions` | `interviews.notes` | `{ items: QuestionSet[] }` (latest 5 drafts) |
| POST | `/applications/:id/interview-questions` | `interviews.notes` | 201 draft `{ id, model, questions[{ question, intent, dimension, evidence }], generated_by_name, created_at }` |

Side effects on existing endpoints: `POST /pipeline/:id/move` and `POST /applications/:id/status` to `hired` create the placement and return `placementId`; `POST /talent/imports/*` accept `sourcedBy` (uuid) in the options; the merge/undo endpoints move placements and history and keep the earliest first touch.

## Admin — Workforce 360 Phase 3: clients, contracts, rate cards, purchase orders, projects (`/api/admin`, session required; 24 Dec 2026)

Client routes require the **`clients` module**, project routes the **`projects` module** (403 "module is switched off" otherwise). Contracts, purchase orders and projects are anchored to a GCC legal entity and filtered by the caller's entity scope (`user_entity_scopes`; empty scope = unrestricted): a record outside the scope is a 404, creating under an out-of-scope entity is a 404 too. Client master records are not scoped. Money is returned as integer minor units (`*_minor`, text) with an ISO-4217 `currency`; inputs take decimal strings (`"12500.50"`).

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/clients?q&status&page&limit` | `clients.view` | `{ items, total }`; rows carry `entities, contacts, active_contracts, open_projects, open_requirements` counts and `owner_name` |
| GET | `/clients/options` | `clients.view` | `{ items: [{ id, name, reference, status, currency }] }` for pickers |
| GET | `/clients/outlook` | `clients.view` | next 60 days: `{ contracts[], purchaseOrders[], projects[] }` ending or over their PO alert threshold (scoped) |
| POST | `/clients/reminders/run` | `contracts.manage` | runs the commercial reminder sweep now → `{ sent, checked }`; the worker also runs it daily (`commercial_reminders` job) |
| POST | `/clients` | `clients.manage` | `{ name, corporateGroup?, industry?, region?, country? (ISO-2), state?, city?, billingAddress?, website?, taxId?, registrationNo?, paymentTermsDays=30, currency=INR, status=active, ownerId?, notes? }` → 201 `GCC-CLI-` reference; 409 on a duplicate name (case-insensitive) |
| POST | `/clients/from-enquiry/:id` | `clients.manage` | converts an `employer_enquiries` row into a `prospect` client with its primary `authorized` contact, marks the enquiry `in_progress`; 409 if already converted |
| GET / PUT | `/clients/:id` | `clients.view` / `clients.manage` | detail = client + `entities[]` + `contacts[]`; PUT takes the full client body |
| POST / PUT | `/clients/:id/entities`, `/clients/:id/entities/:entityId` | `clients.manage` | regional/billing entity `{ name, country?, state?, city?, address?, taxId?, registrationNo?, currency?, isBillingDefault, isActive }` |
| POST / PUT | `/clients/:id/contacts`, `/clients/:id/contacts/:contactId` | `clients.manage` | `{ clientEntityId?, name, title?, email?, phone?, roles[] ⊂ authorized/billing/hiring_manager/timesheet_approver/executive, isPrimary, isActive }` |
| GET | `/contracts?clientId&status&kind&expiringDays&page&limit` | `clients.view` | scoped list with client / legal-entity / parent names and `active_rate_cards, open_pos, children` counts |
| POST | `/contracts` | `contracts.manage` | `{ clientId, clientEntityId?, legalEntityId, parentId?, kind msa/sow/amendment/nda/other, title, externalReference?, status=draft, engagementType?, startDate?, endDate?, autoRenew=false, renewalNoticeDays=60, currency, paymentTermsDays?, billingCycle?, timesheetRequired=true, leaveBillable=false, overtimePolicy?, placementFeePercent?, placementFee? (decimal), guaranteeDays?, commercialTerms?, notes? }` → 201 `GCC-CON-` reference; 400 if the end date precedes the start |
| GET | `/contracts/:id` | `clients.view` | contract + `rateCards[]` (each with `lines[]`) + `purchaseOrders[]` |
| PATCH | `/contracts/:id` | `contracts.manage` | partial; once the status is not `draft`, the commercial fields (`currency, engagementType, paymentTermsDays, billingCycle, timesheetRequired, leaveBillable, overtimePolicy, placementFeePercent, placementFee, guaranteeDays, commercialTerms, clientId, legalEntityId, kind`) are frozen → 409 "Record an amendment instead" |
| POST | `/contracts/:id/rate-cards` | `contracts.manage` | `{ name, effectiveFrom, currency?, notes?, lines[{ roleTitle, level?, location?, unit hour/day/month/milestone/placement, billRate, costRate?, overtimeMultiplier?, notes? }] }` → next version; the previous active card becomes `superseded` with `effective_to = effectiveFrom − 1 day`; 400 if `effectiveFrom` is not after the current card |
| GET | `/contracts/:id/rate?role&on` | `clients.view` | `{ rate }` — the line for the role (case-insensitive) from the card effective on `on` (default today), or `null` |
| GET | `/purchase-orders?clientId&contractId&status&page&limit` | `clients.view` | scoped through the linked contract |
| POST | `/purchase-orders` | `contracts.manage` | `{ clientId, contractId?, poNumber, amount (decimal), currency, startDate?, endDate?, status=open, alertThresholdPercent=80, notes? }`; 409 on a duplicate PO number for the client |
| PATCH | `/purchase-orders/:id` | `contracts.manage` | `{ status?, startDate?, endDate?, alertThresholdPercent?, notes? }` — amount and currency are frozen |
| GET | `/projects?q&clientId&status&managerId=me|uuid&page&limit` | `projects.view` | scoped list with client, entity, contract, PO and manager names and `open_requirements` |
| GET | `/projects/options` | `projects.view` | `{ items: [{ id, name, reference, client_id, status }] }` for pickers |
| POST | `/projects` | `projects.manage` | `{ name, clientId, clientEntityId?, legalEntityId, contractId?, purchaseOrderId?, projectManagerId?, region?, country?, state?, city?, workLocation?, workMode?, engagementType, currency, holidayCalendar?, startDate?, endDate?, status=planned, notes? }` → 201 `GCC-PRJ-` reference; the client entity, contract and PO must belong to the client (400); 409 on a second open project with the same name for the client |
| GET / PATCH | `/projects/:id` | `projects.view` / `projects.manage` | partial patch with the same link checks |

Side effects on existing endpoints: `POST/PUT /jobs` accept `clientId` and `projectId` (nullable uuids) and the admin job rows return `client_id` / `project_id`; `open_requirements` on clients and projects counts their `published` jobs. Notifications of type `commercial` are raised by the reminder sweep (contract renewal notice / 60 / 30 / 7 days / expired; PO threshold / expiry; project expiry), once per milestone per record.

