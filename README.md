# DYAU — Recruitment & Talent Solutions website

Premium React site for **Dyau (DY)**, a recruitment and talent-solutions consultancy founded in India and serving organisations worldwide, with a **PostgreSQL-backed admin portal** (`/admin`) for jobs, candidates, applications and resumes, interviews, enquiries, website content and first-party analytics. Built to the V2 brief (`DYAU_WEBSITE_AGENT_INSTRUCTIONS_V2.md`): original copy, licensed imagery, no competitor content, no invented facts.

## Stack
**Frontend:** React 19 · TypeScript 7 · Vite 8 · Tailwind CSS v4 · Motion for React v14 · lucide-react · react-router v8 · self-hosted Instrument Serif + Manrope.
**Backend:** Node 22+ · Express 5 · PostgreSQL 14+ (`pg`, SQL migrations) · express-session + connect-pg-simple · bcryptjs · zod · multer · helmet · express-rate-limit · optional S3/Spaces resume storage. **pnpm** is the only package manager.

## Commands
```bash
pnpm install          # Node 22+ / pnpm 12
pnpm db:migrate       # apply SQL migrations (also runs on API start)
pnpm admin:setup      # create/rotate the administrator from ADMIN_EMAIL / ADMIN_PASSWORD
pnpm dev              # Vite (5173, proxies /api) + API (8787) together
pnpm build            # tsc -b && vite build && server build → dist/ + server-dist/
pnpm start            # production: node server-dist/index.js (serves API + dist/)
pnpm test             # vitest: unit + supertest integration (needs DATABASE_URL)
pnpm test:e2e         # scripted end-to-end workflow against a running API (incl. screening, approval gate, scheduling, RBAC); cleans up after itself
pnpm db:purge-test    # remove test-suite records (--all: every operational record; keeps admins, settings, templates)
pnpm lint             # oxlint
```

## Talent Data Bank (23 Dec 2026)
Candidate-facing **Submit Your CV** portal (`/submit-resume`), durable submissions with per-stage statuses, Google Drive storage provider with admin connect/health/reconcile, local-AI structured extraction (Ollama) with provenance and evidence, central candidate database (versions, skills, experience, education, certifications, notes, tags, pools, duplicates with merge/undo, lifecycle, consent/retention), admin module (overview + live inbox, server-side and natural-language search, profile, match-to-job with explainable dimensions, bulk import from files/CSV/Drive, audited deletion). Full reference: `docs/TALENT_DATA_BANK.md`.

## Environment (`.env`, see `.env.example`)
`DATABASE_URL`, `SESSION_SECRET`, `PUBLIC_ORIGIN`, `RESUME_STORAGE_PROVIDER` (`local`|`db`|`s3`|`google_drive`), `JD_MAX_MB` (uploaded job descriptions, default 10), optional email provider, `ADMIN_EMAIL`/`ADMIN_PASSWORD` for provisioning, and the optional automation keys `ANTHROPIC_API_KEY` or `AI_BASE_URL`/`AI_MODEL` (Ollama, Hugging Face — see `docs/AI_MODELS.md`), `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET`, `TOKEN_ENCRYPTION_KEY`, `QUEUE_WORKER`. Nothing secret is prefixed `VITE_`; the SPA talks to its own `/api`. All integration variables can also be managed from Admin → Integrations (encrypted in the database, applied without a restart, `INTEGRATION_SETTINGS=env` to lock — `docs/INTEGRATIONS.md`). See `docs/DEPLOYMENT.md` and `docs/RECRUITMENT_AUTOMATION.md`.

## Structure
```
src/app            router.tsx, App.tsx
src/components     ui/ forms/ navigation/ layout/ motion/ brand/
src/sections       home/ (one file per homepage section) · shared/ (bands reused by inner pages)
src/features       jobs/ · contact/ (forms, contact details, map)
src/pages          one component per route (composition only)
src/content        ALL copy and labels — edit text here, never in components
src/services       forms.ts, jobs.ts, analytics.ts, siteSettings.ts (calls to /api)
src/admin          admin portal: AdminApp (routes), auth (session), api (typed client), pages/, components/
src/hooks lib styles types
server/            Express API: config, db (pool, migrations), middleware, services, routes, storage, scripts, tests
public/assets      hero/ sections/ services/ expertise/ pages/ graphics/
docs/              SITEMAP · CONTENT_SOURCE_MAP (originality) · BUSINESS_INFORMATION_REQUIRED · DESIGN_SYSTEM · MOTION_GUIDE · ASSET_INVENTORY · QA_REPORT · TALENT_DATA_BANK
reference/         source PDFs and extracted text (structure reference only; not shipped)
```

## Common edits
- **Confirm or rename a service / sector:** `src/content/talent-solutions.ts`, `src/content/expertise.ts`, then the labels in `src/content/navigation.ts`.
- **Add contact details / socials:** fill `src/content/site.ts`; footer, contact and hire pages render them automatically.
- **Swap the hero image:** `hero.image` in `src/content/homepage.ts`.
- **Replace a photo:** drop a WebP with the same name into `public/assets/images/...` (see `docs/ASSET_INVENTORY.md`).
- **Replace the logo:** swap the SVG inside `LogoMark` in `src/components/brand/Logo.tsx`.
- **Publish roles, manage candidates, edit contact details, testimonials, case studies, articles:** sign in at `/admin` (link in the footer). See `docs/ADMIN_SETUP.md`.

## Deployment
The current DigitalOcean App Platform component (app `gcc`, region BLR, https://gcc-9muow.ondigitalocean.app) is a **static site and must be converted to a Web Service with a PostgreSQL database** for the admin portal to work. Step-by-step instructions, environment variables and the go-live checklist are in `docs/DEPLOYMENT.md`. Related: `docs/DATABASE_SETUP.md`, `docs/ADMIN_SETUP.md`, `docs/RESUME_STORAGE.md`, `docs/BACKEND_ARCHITECTURE.md`, `docs/API_DOCUMENTATION.md`.
# GCC-dyau
