# GCC Workforce 360 — Implementation status

Statuses: **EXISTING** (works today, reused as is) · **REUSE** (existing capability wired into a new flow) · **EXTEND** (existing code changed additively) · **DEVELOP** (new) · **BLOCKED** (needs owner input/credentials) · **TESTED** (automated test evidence exists).
Updated at the end of every phase. Evidence column names the test or script.

## Phase tracker

| Phase | Scope | Status | Evidence |
|---|---|---|---|
| 0 | Audit, baseline, gap analysis | DONE 24 Dec 2026 | vitest 115/115, e2e 205/205 on `main` 397abde; this document |
| 1 | Roles, permissions, organisation, HR workspace | BUILT 24 Dec 2026 — see Phase 1 report below | vitest `rbac/features/org` (11 tests), e2e Workforce section |
| 2 | Attribution, Talent Data Bank, AI | BUILT 24 Dec 2026 — see Phase 2 report below | vitest `attribution/aiAssist` (8 tests), e2e Phase 2 section |
| 3 | Clients, contracts, projects, rate cards | pending | |
| 4 | Onboarding, employees, deployment | pending | |
| 5 | Employee portal, attendance, leave, timesheets | pending | |
| 6 | Payroll | pending | |
| 7 | Billing and month-end | pending | |
| 8 | Incentives and performance | pending | |
| 9 | Client portal, finance workspace | pending | |
| 10 | Analytics and AI assistance | pending | |
| 11 | Hardening and performance | pending | |
| 12 | Staging validation, runbook | pending | |

## Capability matrix (from the brief, sections 5–24)

| # | Capability | Status | Where / notes |
|---|---|---|---|
| 5 | Single login for all users | EXISTING | `admin_users`, sessions in PostgreSQL |
| 5 | Multiple roles per user | DEVELOP (Phase 1) | `user_roles`, `can(roles, p)` |
| 5 | New roles (HR, ops, PM, finance, employee, client) | DEVELOP (Phase 1) | `rbac.ts` |
| 5 | Entity/country/client/project scoping | DEVELOP (Phase 1 model, enforced from Phase 3) | `legal_entities`, `user_entity_scopes` |
| 5 | Server-side permission enforcement | EXISTING + EXTEND | `requirePermission`, record rules |
| 5 | Workspace redirect after login | DEVELOP (Phase 1) | `/auth/login` returns `workspace` |
| 6 | HR dashboard overview | DEVELOP (Phase 1) | `/admin/hr`, metrics from DB |
| 6 | Job requirements / post a job / publish to site | EXISTING | Job Management, JD upload, public Find a Job |
| 6 | Candidate hunting | EXISTING | Scraping module |
| 6 | AI Talent Data Bank | EXISTING | Talent module (23 Dec) |
| 6 | My / assigned candidates | EXTEND (Phase 1) | `assigned_recruiter_id` exists; filter + view added |
| 6 | Candidate submissions inbox | EXISTING | Talent Overview inbox |
| 6 | Pipeline, interviews | EXISTING | Pipeline, Interview Scheduling |
| 6 | Offers & onboarding | DEVELOP (Phase 4) | |
| 6 | Employee deployment, placements | DEVELOP (Phase 4) | |
| 6 | Recruiter performance, incentives | DEVELOP (Phase 8) | |
| 7 | Master candidate ID | EXISTING | `candidates.reference` GCC-CAN-… |
| 7 | Sourcing recruiter, channel, uploader, current recruiter, attribution history | TESTED (Phase 2) | columns on `candidates`, `attribution_history`, Ownership card |
| 7 | Placement attribution record | TESTED (Phase 2) | `placements`, auto-created on hire, Placements page |
| 7 | Referral links | TESTED (Phase 2) | `referral_links`, `?ref=` on the public portal, Referral Links page |
| 7 | Duplicate handling without duplicate credit | TESTED (Phase 2) | merge keeps the earliest first touch; undo restores |
| 8 | Resume submissions from site, jobs, imports, Drive | EXISTING | Talent Data Bank |
| 8 | Recruiter upload from HR dashboard | TESTED (Phase 2) | Talent Search → Upload CV; same intake pipeline |
| 8 | Google Drive as primary repository | EXISTING, BLOCKED in production (OAuth client not created) | `docs/TALENT_DATA_BANK.md` |
| 8 | Malware scan | EXISTING (ClamAV optional → recorded as skipped) | |
| 9 | AI adapter reuse | EXISTING | `llm.ts` |
| 9 | AI: parsing, skills, JD, NL search, matching | EXISTING | |
| 9 | AI: interview questions, summaries, contract extraction, anomalies, assistant | DEVELOP (Phases 4–10) | |
| 10 | Clients, entities, contacts, payment terms | DEVELOP (Phase 3) | |
| 10 | Contracts, SOWs, POs, rate cards (effective-dated) | DEVELOP (Phase 3) | |
| 11 | Engagement models | DEVELOP (Phase 3/4) | enum on placements/assignments |
| 12 | Onboarding workflow, employee IDs, accounts | DEVELOP (Phase 4) | |
| 13 | Projects and assignments | DEVELOP (Phase 4) | |
| 14 | Employee portal | DEVELOP (Phase 5) | |
| 15 | Attendance | DEVELOP (Phase 5) | |
| 16 | Timesheets | DEVELOP (Phase 5) | |
| 17 | Leave | DEVELOP (Phase 5) | |
| 18 | Payroll | DEVELOP (Phase 6) · BLOCKED for statutory rules until owner supplies them | |
| 19 | Invoicing | DEVELOP (Phase 7) | |
| 20 | Month-end automation | DEVELOP (Phase 7) | existing queue |
| 21 | Incentives | DEVELOP (Phase 8) | |
| 22 | Client portal | DEVELOP (Phase 9) | |
| 23 | Finance workspace | DEVELOP (Phase 9) | |
| 24 | Super Admin BI | EXTEND (Phase 10) | existing dashboard/reports |
| 26 | Security controls | EXISTING baseline (helmet, CSRF, rate limits, encrypted settings, audit) + EXTEND per phase | |
| 27 | Queue, retries, dead letters, health | EXISTING | `queue.ts`, `/api/health` |

## Known technical issues carried into the programme
- Google Drive storage is implemented but not verified against a real Google project (needs an OAuth client).
- ClamAV, OCR and email delivery are optional integrations that record `skipped`/`needs_ocr`/`none` when unconfigured.
- The production admin password is weak (owner's choice, warned).
- 100k-profile performance is a validation target, not measured yet (Phase 11).

## Regression risks and how they are contained
- RBAC change touches every admin request → `can()` keeps its single-role signature working; unit tests cover both shapes; e2e RBAC section extended.
- `admin_users.role` CHECK constraint widened additively; no existing row changes.
- New modules are behind feature flags and new routes only; no existing route changes semantics.

## Phase 1 report (24 Dec 2026)

**Implemented**
- Multiple roles per account (`user_roles`), seven new roles, `can(roles, permission)` any-match, roles and entity scope loaded from the database on every request.
- Role ceiling for team management (R1.3); HR managers manage staff within their ceiling.
- Portal-only accounts refused at admin sign-in with a clear message; `workspace` returned by login/me; UI lands HR users on `/admin/hr`.
- Legal entities (`legal_entities`) with CRUD and per-user entity scopes (`user_entity_scopes`) + `scopeClause` helper for later phases.
- Feature flags (`feature_flags`, 15 keys) with `requireFeature` route guard, Settings → Modules UI, sidebar mirroring.
- HR workspace overview (`/admin/hr`): live counts, personal row, pipeline by stage, my interviews, latest submissions, workstream links to existing modules, planned items labelled as such.
- Applications list: `assignedTo=me` filter and an "Assigned to me" toggle.
- Team page: role badges, Roles modal (primary + additional roles + entity scope), assignable roles from the API.

**Reused:** existing auth/session, `logActivity`, `admin_users`, applications/interviews/talent queries, UI primitives.
**Modified files:** `server/services/{rbac,team,auth,workflow,applications}.ts`, `server/routes/admin/{auth,index,recruitment}.ts`, `server/scripts/{e2e,purge-test-data}.ts`, `src/admin/{api.ts,AdminLayout.tsx,AdminApp.tsx}`, `src/admin/pages/{TeamPage,SettingsPage,ApplicationsPage,LoginPage}.tsx`.
**Added files:** `server/db/migrations/0010_workforce_foundation.sql`, `server/services/{features,org}.ts`, `server/services/hr/overview.ts`, `server/routes/admin/workforce.ts`, `src/admin/pages/workforce/{HrOverviewPage,OrganisationPage}.tsx`, tests `server/services/{rbac,features,org}.test.ts`.
**Dependencies added:** none. **Migrations:** 0010 (additive; widened role CHECK; backfill of `user_roles`).
**Security checks:** permissions enforced server-side (`requirePermission` + ceiling in `team.ts`); feature guard on module routes; activity log entries for role, scope, entity and module changes; no secrets in responses.
**Remaining / next:** entity scope enforcement attaches to entity-bearing tables from Phase 3; employee/client portals Phase 5/9; Phase 2 (attribution) next.

## Phase 2 report (24 Dec 2026)

**Implemented**
- Candidate ownership by first touch (R2.1): channel, time, original sourcer and referral link on `candidates`; set once by every intake path (job application, portal, referral, recruiter upload, import with "Credit sourcing to", enquiry); existing rows backfilled as `legacy`/derived channel with no recruiter credit.
- Audited history (`attribution_history`): system first touch, HR/admin corrections with reason, reassignments, merge transfers (and their undo).
- Recruiter referral links (`/submit-resume?ref=…`): personal links, uses counter (new candidates only), activate/deactivate, HR view of everyone's links; dead links still accept CVs without credit.
- Recruiter CV upload from Talent Search: same intake, scan, extraction and indexing pipeline as the public portal; the uploader is the sourcer; representation confirmation stored as consent; no candidate email.
- Placements (`placements`, `GCC-PLC-` references): created automatically when an application is marked hired (idempotent), sourcing credit frozen at that moment, closing recruiter = assigned recruiter or acting user, engagement type from the job, editable with a mandatory reason for credit changes; manual placements; Placements page with status/"my credits" filters; recruiter summary (`/attribution/me`).
- Duplicates: merge moves placements and history and keeps the earliest first touch; undo restores the previous ownership.
- AI drafts on the existing backend (R8): candidate profile summary (stored on the profile, labelled with model/time/author) and interview question sets per application (several drafts, dimension + intent + evidence); protected attributes redacted before the prompt; refused with a clear message when no model is configured.
- UI: Ownership card + AI summary card on the Talent candidate page (feature-gated), Interview questions card on the application page, Upload CV modal, "Credit sourcing to" in both import forms, Placements and Referral Links pages in the sidebar (module `attribution`), shared `useFeatures` hook.

**Reused:** `upsertCandidate`, `submitResume`/`onResumeSubmitted`, `moveStage`, duplicates merge/undo snapshot, `structuredCompletion`/`redactProtected`/`promptBudgetChars`, `requireFeature`, `logActivity`, UI primitives.
**Modified files:** `server/services/{applications,enquiries,workflow,rbac}.ts`, `server/services/talent/{submissions,imports,duplicates}.ts`, `server/routes/admin/index.ts`, `server/scripts/{e2e,purge-test-data}.ts`, `src/admin/{api.ts,AdminLayout.tsx,AdminApp.tsx}`, `src/admin/pages/{ApplicationsPage}.tsx`, `src/admin/pages/talent/{TalentCandidateDetailPage,TalentCandidatesPage,TalentImportsPage}.tsx`, `src/features/talent/SubmitResumeForm.tsx`, `src/pages/SubmitResumePage.tsx`.
**Added files:** `server/db/migrations/0011_attribution.sql`, `server/services/attribution/{attribution,aiAssist}.ts` (+ tests), `server/routes/admin/attribution.ts`, `src/admin/features.ts`, `src/admin/components/attribution/{AttributionCard,InterviewQuestionsCard,UploadCvModal}.tsx`, `src/admin/pages/workforce/{PlacementsPage,ReferralsPage}.tsx`.
**Dependencies added:** none. **Migrations:** 0011 (additive; backfill of channel/time).
**Security checks:** every route behind `requirePermission` + the `attribution` module guard; corrections limited to `attribution.correct` (HR/admins), placements to `placements.manage`; referral tokens are random 18-byte values and resolve only while active and unexpired; recruiter upload validates the same schema as the public form plus the representation confirmation; AI prompts exclude protected attributes and AI output is stored as a labelled draft only — no status, score, rate or owner is changed by a model; activity log entries for first touch corrections, reassignment, links, placements, AI drafts.
**Remaining / owner inputs:** default credit split and guarantee-period handling (R2.4 note); whether referral links should expire by default; incentive rules themselves are Phase 8. **Next:** Phase 3 (clients, contracts, projects, rate cards, purchase orders).
