# Backend Architecture

The site is now a **modular monolith**: one Node.js process (Express 5, TypeScript) serves the API under `/api` and, in production, the built React SPA. PostgreSQL is the only datastore. There are no background workers; everything that must be reliable happens inside request-scoped transactions.

```mermaid
flowchart LR
  B[Browser SPA<br/>public site + /admin portal] -- same origin --> E[Express app<br/>server/app.ts]
  E --> H[helmet CSP/HSTS · rate limits · JSON/multipart parsing]
  H --> P[/api public routes<br/>jobs · apply · enquiries · newsletter · events · content/]
  H --> S[express-session<br/>PostgreSQL store] --> C[csrfGuard] --> A[/api/admin routes<br/>auth · dashboard · jobs · candidates · applications · resumes · interviews · enquiries · content · analytics · activity/]
  P & A --> SV[services/*.ts<br/>business logic + SQL]
  SV --> DB[(PostgreSQL)]
  SV --> ST[storage/index.ts<br/>local | db | s3]
  SV --> EM[notifications.ts<br/>email: none | resend]
  E --> X[express.static dist/ + SPA fallback<br/>production only]
```

## Layout
```
server/
  index.ts            entry: load config → pool → migrations → app.listen
  app.ts              Express factory (also used by tests): security headers, parsers, sessions, routes, static
  config.ts           zod-validated environment (fails fast on bad config)
  context.ts          { config, db, storage } passed to route modules
  db/pool.ts          pg Pool + withTransaction()
  db/migrate.ts       forward-only SQL migration runner
  db/migrations/      0001_init.sql …
  lib/                errors (HttpError), http (wrap, validate, errorHandler), ids (tokens, slugify)
  middleware/         auth (requireAdmin, csrfGuard), rateLimit
  services/           auth · jobs · applications (incl. candidates) · resumes · interviews · enquiries · content · analytics · activity · notifications
  storage/index.ts    ResumeStorage interface + Local/Db/S3 providers
  routes/public.ts    unauthenticated endpoints
  routes/admin/       auth.ts (login/logout/me/password), index.ts (everything else, behind requireAdmin)
  scripts/            migrate.ts · admin-setup.ts · e2e.ts
  *.test.ts           vitest unit + supertest integration tests
```

## Request pipeline
1. `helmet` sets CSP (`default-src 'self'`, OSM iframe allowed), HSTS (prod), `nosniff`, referrer policy, `frame-ancestors 'none'`.
2. `/api` global limiter (600/min/IP); JSON and urlencoded bodies capped at 200 kB; multipart handled per-route by multer in memory (max `RESUME_MAX_MB`).
3. `/api/admin`: session middleware (cookie `dy_admin`, HttpOnly/Secure/SameSite=Lax, path-scoped), then `csrfGuard` (custom header + origin check), `Cache-Control: no-store`.
4. Route handlers are wrapped by `wrap()` so thrown `HttpError`s become JSON `{ error, details }` with the right status; unknown errors log server-side and return a generic 500.
5. Input is validated with zod (`validate(schema, 'body'|'query'|'params')`) before any service runs.

## Services and transactions
| Service | Responsibilities | Transactional? |
|---|---|---|
| `applications.submitApplication` | verify job is published & open → upsert candidate → insert application (unique per job) → store resume → history → activity → notification | **yes** (`withTransaction`) |
| `applications.updateApplicationStatus` | lock row, update, history, activity | yes |
| `enquiries.submitContact / submitEmployer` | insert, optional resume, activity, notification | yes |
| `jobs.*` | CRUD, slugging, status machine (draft→published→paused/closed→archived) | single statements |
| `resumes.storeResume` | sniff type, reserve row, write via provider, finalise key/hash | runs inside caller's transaction |
| `content.*` | settings JSON (`website_content`) and publishable collections | single statements |
| `analytics.recordEvent / analyticsSummary` | insert events; aggregate with SQL (no estimates) | n/a |
| `activity.logActivity` | append-only audit log | within caller's tx |
| `workflow.*` | pipeline transition rules, automation settings, intake hook, resume processing + evaluation, decisions, interview scheduling / reschedule / cancel, calendar sync, reminders | decisions and manual moves: yes; worker steps: idempotent single statements |
| `queue.*` | PostgreSQL-backed job queue + in-process `Worker` (`server/worker.ts` registers handlers) | claim is one `UPDATE … SKIP LOCKED` |
| `extraction.*`, `screening.*` | resume text/structure, deterministic + model evaluation, weights | single statements |
| `email.*` | template rendering, delivery log, Resend sending | single statements |
| `google.*` | OAuth, free/busy, slot suggestion, event upsert/delete | n/a |
| `rbac.*`, `team.*`, `reports.*` | permission matrix + middleware, member management, SQL reports / Kanban query | single statements |

## Frontend integration
- `src/lib/api.ts` – fetch wrapper (credentials, CSRF header, typed errors).
- `src/services/forms.ts`, `jobs.ts`, `analytics.ts`, `siteSettings.ts` – public site calls.
- `src/admin/` – portal (`AdminApp.tsx` routes, `auth.tsx` session context, `api.ts` typed client, pages/components). Code-split into its own chunk; mounted at `/admin/*` in `src/app/router.tsx`.
- Vite dev server proxies `/api` → `localhost:8787`; in production both are served by the Node process on one origin.

## Error handling & logging
Validation → 400 with field list · auth → 401 · CSRF/origin → 403 · missing → 404 · duplicate application / illegal status transition → 409 · oversize upload → 413 · everything else → 500 (logged with stack to stdout). Activity log records every admin mutation and resume access; `notifications` feeds the bell in the admin header.

## Recruitment automation (30 Nov 2026)
Queue/worker, RBAC (5 roles), resume parsing, explainable screening, decision gate, Google Calendar/Meet and templated email automation were added without changing the public frontend. Migration `0002_recruitment_automation.sql` extends the existing tables (no parallel schema). Full description: `docs/RECRUITMENT_AUTOMATION.md`.

## Not included (by design or pending)
No cache layer, no MFA, no malware scanner, no HTML email templates, no provider delivery webhooks. See `docs/DEPLOYMENT.md` for the hosting change this backend requires.
