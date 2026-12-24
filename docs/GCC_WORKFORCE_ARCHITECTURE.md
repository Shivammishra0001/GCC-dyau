# GCC Workforce 360 — Architecture (extension of the existing GCC application)

**Status:** living document · started 24 Dec 2026 · branch `feature/workforce-360`
**Rule of the programme:** one application, one codebase, one database, one login. Every module below is an internal domain of the existing Express 5 + PostgreSQL + React 19 application. Nothing is rebuilt.

## 1. The application as audited (Phase 0, 24 Dec 2026)

| Layer | What exists (verified in the repository) |
|---|---|
| Frontend | React 19 + Vite 8 + TypeScript + Tailwind v4 + Motion. Public site under `src/pages`, admin SPA under `src/admin` (shell `AdminLayout.tsx`, routes `AdminApp.tsx`, typed client `src/admin/api.ts`, primitives `src/admin/components/ui.tsx`). |
| Backend | Express 5 (`server/app.ts`), typed env (`server/config.ts`), `AppContext { config, db, storage, settings }`, routes `server/routes/{public,admin/*}.ts`, services `server/services/**`, durable queue + worker (`services/queue.ts`, `worker.ts`), migrations applied at boot (`db/migrate.ts`, `db/migrations/0001–0009`). |
| Auth | `admin_users` (bcrypt, single `role` column, CHECK on five roles), `express-session` in PostgreSQL (`admin_sessions`), CSRF header + origin guard, login rate limit and lockout, password reset tokens, `attachRole` reads the role from the DB on every request. |
| RBAC | `services/rbac.ts`: roles `super_admin, admin, recruiter, interviewer, viewer`; permission matrix (`jobs.*, applications.*, resumes.view, interviews.*, communications.*, content.manage, analytics.view, activity.view, team.manage, integrations.manage, automation.manage, settings.manage, sourcing.*, talent.*`); record rule for interviewers. |
| Recruitment | jobs (draft/published/paused/closed/archived, JD upload → AI extraction → reviewable draft), applications with 11-state pipeline (`services/workflow.ts`), AI screening + human decision, interviews (Google Calendar/Meet), notes, templates/communications, reports. |
| Talent Data Bank | candidates master (`reference GCC-CAN-…`, provenance per field, consent, retention, duplicates/merges), submissions (`GCC-SUB-…`, stage statuses), resumes + versions + extractions, Google Drive storage provider, NL search, JD matching, imports, pools, deletion workflow (`services/talent/*`, `docs/TALENT_DATA_BANK.md`). |
| Sourcing | authorised connectors, criteria, runs, reviews, schedules (`services/sourcing/*`). |
| AI | `services/llm.ts` adapter (Anthropic / Ollama / OpenAI-compatible; local default Ollama `qwen3:8b`, embeddings `bge-m3`), structured output with zod validation, prompt budget, effort levels. |
| Integrations | dashboard-managed encrypted settings (`services/integrations/*`): AI, email, Google, storage, Google Drive, licensed feed, LinkedIn, Naukri. |
| Ops | activity log (`activity_logs`), in-app notifications, email deliveries, website analytics, DigitalOcean App Platform deployment from `main`. |
| Tests | 21 vitest files / 115 tests; `pnpm test:e2e` 205 assertions (API lifecycle incl. AI); Playwright walkthrough scripts. |

Sizes: server ≈ 10.7k lines, frontend ≈ 9.6k lines, 59 tables.

## 2. Target domain map

```
                ┌──────────────── existing ────────────────┐
 Public site ─► Jobs ─► Applications ─► Interviews ─► Offer ─┐
 Submit CV ──► Talent Data Bank (candidates, resumes, AI) ───┤
 Sourcing ───► sourced profiles ─────────────────────────────┤
                                                             ▼
          Phase 2  Attribution (sourcing / closing credit) ◄─┤
          Phase 3  Clients · Contracts · Rate cards · POs    │
          Phase 4  Onboarding ─► Employees ─► Assignments ◄──┘
          Phase 5  Employee portal · Attendance · Leave · Timesheets
          Phase 6  Payroll runs (deterministic rules, versioned)
          Phase 7  Billing events ─► Draft invoices ─► Issue ─► Payments
          Phase 8  Recruiter performance · Incentives
          Phase 9  Client portal · Finance workspace
          Phase 10 Management analytics · AI assistant (permission-aware)
```

Every arrow is a foreign key or a service call inside the same process. No second backend, no second auth, no second database.

## 3. Cross-cutting decisions

### 3.1 Identity, roles and workspaces (Phase 1)
- `admin_users` stays the single account table for every internal and external user. The existing `role` column remains the **primary role** (backward compatible with all current code paths).
- New table `user_roles(user_id, role)` holds **additional roles**. Effective roles = primary ∪ additional. One person, one account, many roles.
- Roles: `super_admin, admin, recruiter, interviewer, viewer` (existing) + `hr_manager, operations_manager, project_manager, finance_manager, finance_executive, employee, client`.
- `can(roles, permission)` grants when **any** held role is in the permission's list. `req.session.roles` is loaded from the database on every request (`attachRole`), never from the cookie.
- `employee` and `client` are **portal roles**: they hold no admin permission. Until their portals ship (Phases 5 and 9) sign-in for an account that holds only portal roles is refused with a clear message instead of showing an empty admin shell.
- Scope: `legal_entities` (GCC's own contracting/employing entities) and `user_entity_scopes(user_id, legal_entity_id)`. Empty scope = unrestricted (admins). Record-level enforcement attaches to entity-bearing records as they appear (employees, projects, payroll runs, invoices); the helper `entityScope(req)` is introduced in Phase 1 so later phases only add a `WHERE` clause.
- Workspace routing after login: HR → `/admin/hr`, finance → `/admin/finance` (Phase 9), employee → `/portal` (Phase 5), client → `/client` (Phase 9), everyone else → `/admin/dashboard`.

### 3.2 Feature flags
`feature_flags(key, enabled)` with keys `hr_workspace, attribution, clients, projects, onboarding, employee_portal, attendance, leave, timesheets, payroll, invoicing, incentives, client_portal, finance_workspace, analytics_ai`. Toggled in **Settings → Modules** (`features.manage`), enforced by `requireFeature(ctx, key)` on every route of the module and mirrored in the sidebar. New modules ship **disabled by default in production**; the owner switches them on.

### 3.3 Money and time
- All money is stored as `numeric(14,2)` (or `numeric(18,6)` for rates) and computed with integer minor units in TypeScript (`server/lib/money.ts`, Phase 6). No floating-point arithmetic on amounts.
- Every rate, policy and rule is **effective-dated** (`valid_from`, `valid_to`). Historical rows are never overwritten.
- Every payroll run and invoice stores an **input snapshot** (`inputs jsonb`) and the **rule version** it used, so it can be recomputed and audited.
- Period locks: finalised attendance/timesheet/payroll/billing periods are immutable; changes go through adjustment records.

### 3.4 Approvals and audit
- Maker-checker via a generic `approvals` table (Phase 4+): `entity_type, entity_id, action, requested_by, decided_by, status, reason`. A requester can never approve their own request.
- Every state change writes `activity_logs` (existing) with actor, entity and details; financial entities additionally keep their own history tables.

### 3.5 AI boundaries
The existing adapter (`services/llm.ts`) is the only AI entry point. AI output is data: validated by zod, stored with provenance, never applied to payroll, rates, invoices, bank details or employment status without a human action. Document text is wrapped as untrusted content in prompts (existing pattern in screening and talent extraction).

### 3.6 Background work
All heavy or periodic work goes through the existing queue (`enqueue`, idempotency keys, retries, dead letters) and the worker's maintenance ticks. Month-end closing (Phase 7) is a scheduled queue job per period with an idempotency key `close:<entity>:<period>`.

## 4. Module boundaries (code layout)

```
server/services/
  rbac.ts                 roles, permissions, scopes (extended in place)
  org.ts                  legal entities, user scopes                      (Phase 1)
  features.ts             feature flags                                    (Phase 1)
  hr/overview.ts          HR workspace metrics                             (Phase 1)
  attribution/            candidate ownership, placement credit            (Phase 2)
  clients/                clients, contacts, contracts, rate cards, POs     (Phase 3)
  workforce/              employees, onboarding, projects, assignments     (Phase 4)
  time/                   attendance, leave, holidays, timesheets          (Phase 5)
  payroll/                compensation, rules, runs, payslips              (Phase 6)
  billing/                billing events, invoices, payments, month-end    (Phase 7)
  incentives/             recruiter performance, incentive rules/awards    (Phase 8)
server/routes/admin/      one router file per domain, mounted in index.ts
src/admin/pages/<domain>/ one folder per domain, pages are h2-level sections inside AdminLayout
src/portal/               employee self-service (Phase 5), src/client/ client portal (Phase 9)
```

## 5. What this architecture deliberately does not do
- No microservices, no second database, no separate ERP install. Open-source HR/ERP projects are consulted for patterns only (see `BUSINESS_RULES.md` references).
- No statutory tax/deduction formulas are invented. Payroll rules are owner-supplied, versioned configuration; finalisation is blocked where a jurisdiction's rules are missing.
- PDF invoices are documents, not statutory e-invoicing. Country e-invoicing is an integration point, not a claim.
