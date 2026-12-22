# DYAU Website — Complete Technical Audit

**Date:** 30 November 2026 · **Repository:** `Shivammishra0001/GCC-dyau` (branch `main`, commit `ac7e099`) · **Live:** https://gcc-9muow.ondigitalocean.app

**How to read this document.** Every statement is tagged:
- **[VERIFIED]** — observed directly in the repository, build output, git history or the live site.
- **[INFERRED]** — a reasonable conclusion from the evidence, not directly stated anywhere.
- **[RECOMMENDED]** — a suggestion; it is not implemented today.

No application code, configuration or production service was modified during this audit. The only file added is this report.

---

## 1. Executive Summary

**What this application is.** [VERIFIED] A marketing and lead-capture website for Dyau, a recruitment and talent-solutions consultancy. It is a **static, single-page React application** with 13 content routes plus a 404 page. It has **no backend of its own, no database, no user accounts and no server-side code**. All content is stored as TypeScript data files inside the front-end and compiled into static HTML, CSS and JavaScript at build time.

**In plain language.** The site is a brochure that the browser assembles. It is hosted as a bundle of files on DigitalOcean's content delivery network. When a visitor fills in a form, the site has nowhere to send it yet: the three forms (enquiry, employer brief, newsletter) are wired to environment variables that are currently empty, so the user is shown an honest "online submission is not connected yet" message rather than a false success.

**Overall assessment.**

| Area | Status |
|---|---|
| Front-end build quality | Good. Type-checks clean, lints clean, zero known dependency vulnerabilities, production bundle 86 kB gzip for the shell. |
| Architecture fit for purpose | Appropriate. A static SPA is the right shape for a brochure site with no logged-in users. |
| Functional completeness | Partial. Pages and navigation are complete; **forms, job board, contact details and legal text have no live data or endpoints**. |
| Security surface | Small by design (no server, no secrets in code). Missing hardening headers on the host. |
| Testing | **None.** No unit, integration or end-to-end test suite exists in the repository; QA was manual/scripted outside the repo. |
| CI/CD | Host-side only: DigitalOcean rebuilds on every push to `main`. No GitHub Actions, no quality gate before deploy. |
| Content risk | Two stale strings from an earlier, competitor-derived phase remain in `index.html` and the hero headline (see §15). |

**Top five actions** (details in §17): connect a form backend; add a CI quality gate; add security headers at the host; fix the stale HTML meta and hero headline; supply the business facts listed in `docs/BUSINESS_INFORMATION_REQUIRED.md`.

---

## 2. Application Overview

[VERIFIED]
- **Purpose:** present Dyau's services (five "Talent Solutions"), sector expertise (six sectors), company story and a route for employers and candidates to make contact.
- **Routes:** `/`, `/about-us`, `/talent-solutions`, `/talent-solutions/:slug` (5), `/our-expertise`, `/our-expertise/:slug` (6), `/find-a-job`, `/find-a-job/:id`, `/hire-talent`, `/contact-us`, `/insights`, `/privacy-policy`, `*` (404). Defined in `src/app/router.tsx`.
- **Users:** anonymous visitors only. No authentication of any kind exists.
- **Size:** 68 source files, 3,886 lines of TypeScript/TSX/CSS under `src/`; 143 tracked files in git; 5.3 MB of optimised WebP imagery under `public/assets`.

---

## 3. Development Methodology

### 3.1 What the evidence shows

| Question | Finding | Evidence |
|---|---|---|
| Process model (Agile/Scrum/Waterfall) | **[INFERRED] Iterative, single-developer, AI-assisted.** No sprint artefacts, issues, PRs or board exist. All 8 commits are by one author ("SHIVAM") between 12 and 17 Nov 2026, each co-authored with an AI assistant, in small increments after a large initial "V2 rebuild" commit. | `git log`; `Co-Authored-By` trailers on every commit |
| Architecture style | **[VERIFIED] Monolithic front-end SPA** (one deployable unit). Not microservices, not serverless functions, not event-driven. | `src/app/router.tsx`, single Vite build |
| Component-based development | **[VERIFIED] Yes.** React function components organised into `ui/`, `forms/`, `layout/`, `navigation/`, `motion/`, `brand/`, with page-level composition in `pages/` and section composition in `sections/`. | `src/components/**`, `src/sections/**` |
| Content/presentation separation | **[VERIFIED] Yes.** All copy lives in `src/content/*.ts`; components import it. A developer can change text without touching layout. | `src/content/`, README "Common edits" |
| API-first | **[VERIFIED] No.** There is no API contract. Two service modules (`forms.ts`, `jobs.ts`) define the *shape* of a future integration via environment variables. | `src/services/` |
| Database-first | **[VERIFIED] No.** There is no database. | — |
| Domain-driven design | **[VERIFIED] Light.** Domain types (`TalentSolution`, `ExpertiseArea`, `Job`) exist in `src/types/content.ts` and drive content files, but there is no domain layer with behaviour. | `src/types/content.ts` |
| Test-driven development | **[VERIFIED] No.** Zero test files. | `find` for `*.test.*`, `*.spec.*` returns nothing |
| CI/CD | **[VERIFIED] Continuous deployment only**, performed by DigitalOcean App Platform on push to `main`. **No continuous integration** (no `.github/workflows`, no pre-deploy checks). | README §Deployment; no `.github/` directory |
| Documentation-driven | **[VERIFIED] Strong.** Eight docs in `docs/`, two agent-instruction documents at root, a README with runbook. | `docs/`, `CLAUDE.md`, `DYAU_WEBSITE_AGENT_INSTRUCTIONS_V2.md` |

### 3.2 How the application reached its current state

[VERIFIED from git history and documents]
1. **12 Nov 2026 — `120d9b3` "first commit"** and **`70cde9e` "V2 rebuild"**: the repository was initialised already containing the V2 site. The `DYAU_WEBSITE_AGENT_INSTRUCTIONS_V2.md` brief states that an earlier V1 built from competitor (Aventus) PDFs was discarded; `docs/CONTENT_SOURCE_MAP.md` records what was removed. The V1 code is **not** in git history.
2. **12 Nov — `705a73c`, `0eb650a`**: Node engine pinned (`>=22.12`) and DigitalOcean App Platform deployment documented.
3. **12–17 Nov — four commits**: hero section readability iterations (overlay, highlight bands added then removed, dusk fade) and a hero-copy change.

[INFERRED] The project followed an **audit → content inventory → design system → build → QA → deploy** sequence prescribed by the two instruction documents, with the human owner steering visual decisions through screenshots.

### 3.3 Practices recommended but not present
[RECOMMENDED] Pull-request workflow with branch protection; automated tests; CI quality gate (type-check, lint, build, link check) before deploy; conventional commit scopes; CHANGELOG.

---

## 4. Technology Stack

All versions are from `package.json` and `pnpm-lock.yaml` [VERIFIED]. "Essential" means the site cannot function without it in its current form.

| Technology | Version | What it does | Why it is used | Where | Talks to | Essential? |
|---|---|---|---|---|---|---|
| **TypeScript** | 7.0.2 | Typed JavaScript; compile-time checks | Catches content/shape mistakes; strict unused-code checks on | every `src/**` file; `tsconfig.app.json` | Vite (via oxc transform) | Essential (could be downgraded to JS with effort) |
| **React** | 19.3.1 | UI rendering library | Component model; React 19 hoists `<title>`/`<meta>` to `<head>` (used by `Seo.tsx`) | `src/main.tsx` and all components | react-dom, react-router, motion | Essential |
| **react-dom** | 19.3.1 | Mounts React into the browser DOM; `preload()` API for the hero image | — | `src/main.tsx`, `HeroSection.tsx` | React | Essential |
| **react-router** | 8.5.1 | Client-side routing (data router API, lazy routes, scroll restoration) | Multi-page feel without a server | `src/app/router.tsx`, `SiteLayout.tsx`, links everywhere | React | Essential |
| **Motion for React** (`motion`) | 14.11.1 | Animation: scroll-linked transforms, in-view reveals, reduced-motion handling | Brief mandates it; hero parallax, pinned horizontal gallery | `src/components/motion/*`, hero, sections | React | Replaceable (CSS/GSAP) but deeply used |
| **GSAP** + `@gsap/react` | 3.15.1 / 2.1.2 | Timeline animation library | **Installed but never imported** [VERIFIED: zero `gsap` imports in `src/`] | — | — | Not used; removable |
| **lucide-react** | 1.70.0 | SVG icon set | Consistent icons (arrows, menu, mail, map pin) | 13 files | React | Replaceable |
| **Tailwind CSS** + `@tailwindcss/vite` | 4.3.5 | Utility-first CSS, compiled by Vite | Rapid, consistent styling; tokens via `@theme` | `src/styles/global.css`; class names in all components | Vite | Essential to current styling |
| **@fontsource/instrument-serif**, **@fontsource-variable/manrope** | 5.3.0 | Self-hosted web fonts | No third-party font requests; display + body typefaces | `src/styles/global.css` imports | Vite asset pipeline | Replaceable |
| **Vite** | 8.3.7 (lock) | Dev server and production bundler (Rolldown) | Fast builds; code-splitting; manual chunks for motion/router | `vite.config.ts` | React plugin, Tailwind plugin | Essential |
| **@vitejs/plugin-react** | 6.1.2 | JSX transform + fast refresh | — | `vite.config.ts` | Vite | Essential |
| **oxlint** | 1.93.0 (lock) | Linter | Rules of hooks, fast-refresh hygiene | `.oxlintrc.json`, `pnpm lint` | — | Replaceable (ESLint) |
| **pnpm** | 12.8.1 (local) | Package manager | Single lockfile (`pnpm-lock.yaml` v9); `--frozen-lockfile` on the host | root | — | Essential to reproducible builds |
| **Node.js** | 24.15 local; host `>=22.12` | Build runtime | — | `package.json#engines` | — | Essential (build only) |
| **DigitalOcean App Platform (Static Site)** | — | Hosting + CD; serves `dist/` behind Cloudflare | Zero-ops hosting, auto-deploy from GitHub | README; live headers show `x-do-app-origin`, `server: cloudflare` | GitHub (source), Cloudflare (edge) | Replaceable by any static host |
| **OpenStreetMap embed** | — | Office map iframe | No API key needed | `src/features/contact/OfficeMap.tsx` | — | Currently inert (no coordinates set) |

**Explicitly absent** [VERIFIED]: backend framework, database, ORM, migrations, authentication, authorization, sessions, JWT, GraphQL, WebSockets, state-management library (only React context + URL state), component library (shadcn etc.), task queue, cache layer, object storage, AI/LLM integration, analytics, error monitoring, logging service, test framework, Docker, Kubernetes, Nginx, GitHub Actions.

---

## 5. System Architecture

### 5.1 High-level

```mermaid
flowchart LR
  subgraph Dev["Developer machine"]
    SRC["src/ (TS, TSX, CSS)\ncontent/*.ts data"]
    VITE["pnpm build\n(tsc -b + Vite/Rolldown)"]
    SRC --> VITE --> DIST["dist/ static files"]
  end
  GH["GitHub\nShivammishra0001/GCC-dyau\nbranch main"]
  SRC -- "git push" --> GH
  GH -- "webhook: auto-deploy" --> DO["DigitalOcean App Platform\nstatic site, region BLR\nbuild: pnpm install --frozen-lockfile && pnpm build"]
  DO --> CDN["Cloudflare edge cache\ncatch-all -> index.html"]
  CDN --> B["Visitor browser\nReact SPA"]
  B -. "POST FormData (not configured)" .-> FORMS["Form endpoint\nVITE_FORMS_ENDPOINT — EMPTY"]
  B -. "POST JSON (not configured)" .-> NEWS["Newsletter endpoint\nVITE_NEWSLETTER_ENDPOINT — EMPTY"]
  B -. "GET JSON (not configured)" .-> JOBS["Jobs feed\nVITE_JOBS_ENDPOINT — EMPTY"]
  B -. "iframe (inert: no coords)" .-> OSM["openstreetmap.org"]
```

[VERIFIED] Solid arrows exist today. Dotted arrows are coded but **disabled** because their environment variables are empty.

### 5.2 Layers as they actually exist

| Layer in the brief | Reality in this codebase |
|---|---|
| User interface | React components under `src/components`, `src/sections`, `src/features` |
| Front-end application | `src/main.tsx` → `App.tsx` (MotionConfig + RouterProvider) → `router.tsx` → `SiteLayout` → page |
| API gateway / middleware | **None** |
| Backend services | **None** |
| Business logic | Client-side only: form validation (`src/lib/validation.ts`), job filtering (`features/jobs/JobSearch.tsx`) |
| Database | **None**; content is TypeScript constants in `src/content/` |
| External integrations | Three env-driven HTTP calls (`src/services/*.ts`), all currently off; OpenStreetMap iframe |
| AI/LLM services | **None** at runtime (AI was used during development only) |
| Background workers | **None** |
| Infrastructure | DigitalOcean App Platform static hosting + Cloudflare |

### 5.3 Request lifecycle (page view)

```mermaid
sequenceDiagram
  participant U as Visitor
  participant CF as Cloudflare/DO static
  participant R as react-router
  participant P as Page component
  U->>CF: GET /talent-solutions/executive-search
  CF-->>U: 200 index.html (catch-all; x-do-static-catchall-document)
  U->>CF: GET /assets/index-*.js, router-*.js, motion-*.js, index-*.css
  CF-->>U: static assets (cache-control: public, max-age=10, s-maxage=86400)
  U->>R: createBrowserRouter matches "talent-solutions/:slug"
  R->>CF: GET TalentSolutionDetailPage-*.js (lazy chunk)
  R->>P: render with useParams().slug
  P->>P: getTalentSolution(slug) from content/talent-solutions.ts
  P-->>U: HTML painted; <Seo> hoists title/meta/canonical into <head>
```

### 5.4 Form submission lifecycle (as coded)

```mermaid
sequenceDiagram
  participant U as Visitor
  participant F as EnquiryForm / HireTalentForm
  participant V as lib/validation.ts
  participant S as services/forms.ts
  participant E as VITE_FORMS_ENDPOINT
  U->>F: submit
  F->>V: validate fields (required, email, phone, CV type/size)
  alt invalid
    V-->>F: messages; focus first aria-invalid field
  else valid
    F->>S: submitForm(kind, FormData)
    alt endpoint unset (today)
      S-->>F: {ok:false, code:'not-configured'}
      F-->>U: "Online submission is not connected yet" (+ mailto only if site.contact.email set — currently empty)
    else endpoint set
      S->>E: POST multipart/form-data (+ form=kind, audience, context)
      E-->>S: 2xx / non-2xx / network error
      S-->>F: {ok:true} | {code:'server'} | {code:'network'}
    end
  end
```

### 5.5 Authentication workflow
[VERIFIED] **Not applicable.** No login, session or token exists anywhere in the code.

### 5.6 Error handling and logging
[VERIFIED]
- Network/HTTP errors in services are caught and converted to typed results; the UI renders them in an `aria-live` region (`FormStatus.tsx`).
- Unknown routes and unknown slugs render `NotFoundPage` (404 UI; HTTP status is still 200 because the host serves `index.html` for every path).
- **No error boundary** around the route tree: a render-time exception would blank the page.
- **No logging or monitoring service**; errors are visible only in the visitor's browser console.

---

## 6. Source Code Structure

[VERIFIED]

```
GCC/
├── index.html                    HTML shell (favicon links, default <title>/<meta>)
├── package.json / pnpm-lock.yaml Scripts + dependencies; engines.node >=22.12
├── vite.config.ts                React + Tailwind plugins; manual chunks: motion, router
├── tsconfig*.json                TS project refs; strict unused checks; bundler resolution
├── .oxlintrc.json                Lint rules
├── .env.example                  VITE_FORMS_ENDPOINT, VITE_NEWSLETTER_ENDPOINT, VITE_JOBS_ENDPOINT
├── CLAUDE.md, DYAU_WEBSITE_AGENT_INSTRUCTIONS_V2.md   Project briefs (V2 overrides V1)
├── README.md                     Setup, structure, common edits, deployment
├── docs/                         8 project docs + this audit
├── public/
│   ├── _redirects                Netlify-style SPA rule (not used by DigitalOcean; harmless)
│   ├── robots.txt                Allow all; points to a sitemap that does not exist
│   ├── dyau-icon-{32,64,180}.png Favicons
│   ├── touch CLAUDE.md           ⚠ stray file from V1 setup, publicly served
│   └── assets/brand, images/**   Logo PNGs (5 sizes), WebP photography, SVG skyline
├── reference/originals/          Owner-supplied hero photo + logo source (tracked)
└── src/
    ├── main.tsx                  Entry: StrictMode → App; imports global.css
    ├── app/App.tsx               MotionConfig(reducedMotion="user") + RouterProvider
    ├── app/router.tsx            Route table; lazy page chunks; HydrateFallback
    ├── types/content.ts          ImageAsset, NavLinkItem, Cta, TalentSolution, ExpertiseArea, Job, InsightTheme, ValuePoint
    ├── content/                  ALL copy — site, navigation, homepage, talent-solutions, expertise, pages, jobs
    ├── components/
    │   ├── brand/Logo.tsx        <img> mark with srcSet; tone prop; links home
    │   ├── ui/                   Button, Picture, SectionHeading, Seo, ArrowCircle, SocialIcons
    │   ├── forms/                Field (Input/Textarea/Select/FieldError), FileField, FormStatus
    │   ├── layout/               SiteLayout, Footer, PageHero, PageChrome (context)
    │   ├── navigation/Header.tsx Desktop dropdowns, mobile sheet, overlay/solid modes
    │   └── motion/               motion-config (shared variants), Reveal/Stagger, ParallaxImage
    ├── sections/home/            Hero, Introduction, Credibility, TalentSolutions, Expertise, Insights
    ├── sections/shared/          EnquirySection, HowWeWorkBand, GlobalCtaSection
    ├── features/contact/         EnquiryForm, HireTalentForm, NewsletterForm, ContactDetails, OfficeMap
    ├── features/jobs/JobSearch.tsx URL-synced filters, pagination, empty state
    ├── services/forms.ts, jobs.ts  Env-driven fetch wrappers with honest fallbacks
    ├── hooks/                    useFormSubmit, useMediaQuery, useScrollLock
    ├── lib/                      cn (class join), validation
    └── styles/                   tokens.css (CSS vars), global.css (@theme, base, utilities), motion.css
```

---

## 7. Module-by-Module Explanation

| Module | Purpose | Depends on | Inputs → Outputs | Notes |
|---|---|---|---|---|
| `app/router.tsx` | Declares every route; code-splits inner pages | react-router, SiteLayout, pages | URL → page component | Homepage in main bundle; others lazy. `HydrateFallback` returns null. |
| `components/layout/SiteLayout.tsx` | Shell: skip link, pending bar, Header, `<main>`, Footer, scroll restoration, hash scroll, route focus | PageChrome, Header, Footer | `<Outlet/>` | Moves focus to `#main` after navigation (a11y). |
| `components/layout/PageChrome.tsx` | React context flags: `overlayHeader`, `hideFooterCard` | React | hooks `useOverlayHeader`, `useHideFooterCard` | Pages with photo heroes switch the header to transparent mode. |
| `components/navigation/Header.tsx` (276 lines, largest) | Fixed header; hover/keyboard dropdowns; mobile accordion menu; scroll-solid behaviour | navigation content, Logo, Button, SocialLinks, useScrollLock | — | Menu closes on route change by comparing `location.key` (no effect-driven setState). |
| `components/layout/Footer.tsx` | Compact charcoal footer; conditional contact/social blocks; newsletter | navigation/site content, NewsletterForm | — | Decorative SVG skyline; height ≈335 px desktop. |
| `components/ui/Seo.tsx` | Per-page title, description, canonical, Open Graph | site content | props → `<head>` tags (React 19 hoisting) | Canonical uses `site.url` placeholder `https://www.dyau.com` (not the live origin). |
| `components/motion/*` | Shared easing/durations/variants; `Reveal`/`Stagger` (once-only in-view); `ParallaxImage` (scroll-linked transform) | motion/react | — | All respect `useReducedMotion`. |
| `sections/home/HeroSection.tsx` | Full-viewport hero; preloads LCP image; scroll-linked image scale/translate; three gradient overlays | motion, content/homepage, PageChrome | — | Most-edited file (4 of 8 commits). |
| `sections/home/TalentSolutionsSection.tsx` | Desktop: sticky section where vertical scroll drives horizontal card translation; mobile/reduced-motion: native snap carousel | motion useScroll/useSpring/useTransform, useMediaQuery | — | Measures track width on resize; prev/next buttons scroll the window to the matching position. |
| `features/contact/EnquiryForm.tsx` | Tabbed (candidate/employer) enquiry with CV upload | Field, FileField, FormStatus, useFormSubmit, validation | FormData → services/forms | Labels visually hidden but present for AT; `role=tablist` with arrow-key switching. |
| `features/contact/HireTalentForm.tsx` | Employer brief (name, company, email, phone, location, roles, details) | same | FormData → services/forms | Consent sentence links to privacy policy. |
| `features/contact/NewsletterForm.tsx` | Email capture; compact mode for footer | subscribeNewsletter | `{email}` JSON | — |
| `features/contact/ContactDetails.tsx`, `OfficeMap.tsx` | Render contact facts / OSM iframe only when `site.contact` is populated | content/site | — | Currently render "being finalised" note / nothing. |
| `features/jobs/JobSearch.tsx` | Loads jobs via service; filters by location/category/keyword from URL search params; paginates 12/page; empty state | services/jobs, Field, Button | URL → list | Jobs array is empty today → empty state with registration CTA. |
| `services/forms.ts` | `submitForm`, `subscribeNewsletter`, `mailtoFallback`; endpoint from env | fetch | FormData/JSON → `SubmitResult` | Sets `form=<kind>` field; no retry, no timeout, no CSRF token (none needed without cookies). |
| `services/jobs.ts` | `loadJobs()`: GET `VITE_JOBS_ENDPOINT` JSON array else static list | fetch | → `Job[]` | No schema validation of the remote payload beyond `Array.isArray`. |
| `lib/validation.ts` | Email/phone regex, required check, CV extension + 5 MB limit | — | string/File → error message or null | Client-side only; a backend must re-validate. |
| `content/*.ts` | Typed copy and asset references | types/content | — | `site.ts` contact/social fields deliberately empty; `jobs.ts` empty array. |
| `styles/tokens.css`, `global.css`, `motion.css` | Brand tokens, Tailwind theme, base typography, utility classes, CSS-only hover/blob animations with reduced-motion overrides | Tailwind v4 | — | Fonts imported here. |

---

## 8. Database Architecture

[VERIFIED] **There is no database.** The equivalent of a data model is the set of TypeScript types in `src/types/content.ts` and the constant arrays in `src/content/`. Changing data requires a code change and a redeploy.

Entity relationship of the *content model* (not a database):

```mermaid
erDiagram
  SITE ||--o{ NAV_LINK : "navigation.ts"
  SITE {
    string name
    string url
    string email "EMPTY"
    string phone "EMPTY"
    string[] addressLines "EMPTY"
    string linkedin "EMPTY"
  }
  TALENT_SOLUTION {
    string slug PK
    string title
    string summary
    string intro
    string[] bestFor
    step[] howWeWork
    ImageAsset image
    string status "pending-validation"
  }
  EXPERTISE_AREA {
    string slug PK
    string title
    string[] roles
    ImageAsset image
    string status "pending-validation"
  }
  JOB {
    string id PK
    string title
    string location
    string country
    string posted
    string category "optional"
    string description "optional"
  }
  INSIGHT_THEME {
    string slug PK
    string title
    string summary
  }
  NAV_LINK }o--|| TALENT_SOLUTION : "links to /talent-solutions/:slug"
  NAV_LINK }o--|| EXPERTISE_AREA : "links to /our-expertise/:slug"
```

Data flow: content file → imported by page/section at build time → rendered. No validation, migration, transaction, backup or recovery concept applies. **Backup is the git repository itself** [VERIFIED]: everything needed to rebuild the site is committed (except `node_modules`, restored from the lockfile).

[RECOMMENDED] If non-developers must edit content, introduce a headless CMS or a JSON/Markdown content folder consumed at build time; a database is still not required for a brochure site.

---

## 9. API Integrations

[VERIFIED] No API is *active*. Three are *prepared*:

| Name | Provider | Purpose | Endpoint | Method | Auth | Request | Response expected | Errors | Retry / timeout |
|---|---|---|---|---|---|---|---|---|---|
| Forms | **Unassigned** (`VITE_FORMS_ENDPOINT`) | Receive enquiry / employer brief / job application | env var | POST `multipart/form-data` | none coded | fields of the form + `form` (kind), `audience`, `context`; optional `cv` file | any 2xx = success | non-2xx → "server" message; exception → "network" message | none / browser default |
| Newsletter | **Unassigned** (`VITE_NEWSLETTER_ENDPOINT`) | Subscribe email | env var | POST `application/json` `{ "email": "…" }` | none coded | — | any 2xx | as above | none |
| Jobs feed | **Unassigned** (`VITE_JOBS_ENDPOINT`) | Live roles | env var | GET | none coded | — | JSON array of `Job` | any failure → silently falls back to static (empty) list | none |
| OpenStreetMap embed | openstreetmap.org | Office map | `openstreetmap.org/export/embed.html?bbox=…&marker=…` | iframe GET | none | lat/lon from `site.contact.map` | HTML | n/a | n/a |

Secrets: **none exist in the repository** [VERIFIED: `.env*` gitignored, `.env.example` contains empty values, `grep` for keys/tokens finds nothing]. Note that any `VITE_*` variable is **embedded in the public bundle** by design, so these endpoints must never require a secret key on the client.

[RECOMMENDED] Add request timeouts (`AbortController`), a single retry for network errors, honeypot/turnstile anti-spam on the form endpoint, and runtime validation of the jobs payload (e.g. zod).

---

## 10. Authentication and Security

### 10.1 Audit table

| Control | Status | Evidence / note |
|---|---|---|
| Authentication, authorization, RBAC, sessions, JWT, password hashing | **Not applicable** — no accounts | [VERIFIED] no auth code |
| Input validation | Client-side only (`lib/validation.ts`); must be duplicated on whatever backend is connected | [VERIFIED] |
| SQL injection | Not applicable — no database | — |
| XSS | Low risk: React escapes output; no `dangerouslySetInnerHTML` [VERIFIED by grep]; content is static constants. Jobs feed JSON would be rendered as text (safe) but is unvalidated. | — |
| CSRF | Not applicable today (no cookies, no state-changing same-origin backend). Relevant once a form backend exists. | — |
| CORS | Not configured (no backend). A future endpoint must allow the site origin. | — |
| Secret management | Nothing secret in repo; `.env` ignored. `VITE_*` values are public by design. | [VERIFIED] |
| Rate limiting | None (static host). Form endpoint will need it. | — |
| Transport security | HTTPS enforced by DigitalOcean/Cloudflare (`HTTP/2`, `Secure` cookie flags). | [VERIFIED live headers] |
| **Security headers** | **Missing**: no `Content-Security-Policy`, `Strict-Transport-Security`, `X-Content-Type-Options`, `X-Frame-Options`/`frame-ancestors`, `Referrer-Policy`, `Permissions-Policy` observed on the live response. | [VERIFIED `curl -I`] |
| Dependency vulnerabilities | `pnpm audit --prod`: **0 known vulnerabilities** (30 Nov 2026) | [VERIFIED] |
| Supply chain | Lockfile committed; host builds with `--frozen-lockfile`. No signature/provenance checks. | [VERIFIED] |
| Data encryption at rest | Not applicable (no stored data) | — |
| Audit logging | None | — |
| Third-party scripts | None (no analytics, no tag manager, fonts self-hosted) — strong privacy posture | [VERIFIED] |
| Information exposure | `public/touch CLAUDE.md` (an internal instruction file) is **publicly served** at `/touch%20CLAUDE.md`; `reference/originals/` is tracked in git (not served). | [VERIFIED] |

### 10.2 Vulnerabilities and improvements
[RECOMMENDED]
1. Add security headers at the host (DigitalOcean static sites support custom headers) — CSP with `default-src 'self'`, `frame-src https://www.openstreetmap.org`, `img-src 'self' data:`, HSTS, `nosniff`, `frame-ancestors 'none'`, `Referrer-Policy: strict-origin-when-cross-origin`.
2. Remove `public/touch CLAUDE.md` from `public/` (it is not application content).
3. When a form backend is added: server-side validation, size limits on CV uploads, virus scanning for attachments, rate limiting, spam protection, and a privacy policy that matches actual data handling.
4. Add an error boundary so a runtime exception degrades gracefully.

---

## 11. Development Workflow

[VERIFIED from `package.json`, README, `.env.example`]

| Step | Command / action |
|---|---|
| 1. Prerequisites | Node ≥ 22.12 (24.15 used locally), pnpm 12 |
| 2. Install | `pnpm install` (reads `pnpm-lock.yaml`) |
| 3. Environment | copy `.env.example` → `.env`; set the three `VITE_*` endpoints when they exist (optional) |
| 4. Database init | **not applicable** |
| 5. Dev server | `pnpm dev` → Vite on `http://localhost:5173` with HMR |
| 6. Type-check + build | `pnpm build` = `tsc -b && vite build` → `dist/` (≈7.2 MB incl. images; JS shell 86 kB gzip) |
| 7. Lint | `pnpm lint` (oxlint) — currently 4 non-blocking warnings |
| 8. Preview build | `pnpm preview` |
| 9. Tests | **none defined** (`pnpm test` does not exist) |
| 10. Commit/push | direct to `main`; no PR template, hooks or branch protection observed |

[INFERRED] QA during development was performed with ad-hoc Playwright scripts driving the installed Chrome from outside the repository (documented in `docs/QA_REPORT.md`); those scripts are not committed, so the checks are not repeatable by another developer.

---

## 12. Deployment Architecture

[VERIFIED]
- **Host:** DigitalOcean App Platform, component type *Static Site*, app name `gcc`, region BLR (Bengaluru). Configuration lives in the DigitalOcean console; **no `app.yaml`/`.do/` spec is committed**, so the deployment definition is not version-controlled.
- **Source:** GitHub `Shivammishra0001/GCC-dyau`, branch `main`, auto-deploy on push.
- **Build command:** `pnpm install --frozen-lockfile && pnpm build`; **output dir:** `dist`; **catch-all document:** `index.html` (confirmed by `x-do-static-catchall-document: index.html` header and a 200 on a deep route).
- **Edge:** Cloudflare in front (`server: cloudflare`, `cf-cache-status`), `cache-control: public, max-age=10, s-maxage=86400`.
- **Domain / DNS / SSL:** currently the DigitalOcean default subdomain with managed TLS. Custom domain not attached; `site.url` in code still points to `https://www.dyau.com`, so canonical and Open Graph URLs are **wrong for the live origin** until a domain is attached or the value is updated.
- **Not used:** Docker, Compose, Kubernetes, Nginx, GitHub Actions, Terraform.

Operational procedures (as they stand):

| Procedure | How |
|---|---|
| Deploy | push to `main` |
| Rollback | `git revert` (or reset) and push; or redeploy a previous build from the DigitalOcean console |
| Restart | not applicable (static files) |
| Backup | git history; DigitalOcean keeps prior builds |
| Monitoring | **none** — no uptime check, no error reporting |
| Firewall | Cloudflare/DigitalOcean managed; nothing project-specific |

[RECOMMENDED] Commit a `.do/app.yaml` so hosting is reproducible; add uptime monitoring; add a GitHub Actions workflow that runs type-check, lint, build and a link/route smoke test before DigitalOcean deploys (DigitalOcean can be set to deploy only after checks pass).

---

## 13. Testing Strategy

### 13.1 Current state
[VERIFIED]
- Unit tests: **0**. Integration: **0**. E2E: **0**. API tests: **not applicable**. Security tests: **0**.
- Quality gates in place: TypeScript strict unused checks (`noUnusedLocals`, `noUnusedParameters`), oxlint rules-of-hooks, `pnpm audit` clean. These run only when a developer runs them locally; the host runs `tsc -b` as part of `pnpm build`, so a type error *does* block deployment.
- Manual QA record: `docs/QA_REPORT.md` (14 routes × 2–5 viewports, console/overflow/alt/links/pointer-target checks; reduced-motion pass). Not repeatable from the repo.

### 13.2 Recommended strategy
[RECOMMENDED]
| Level | Tool | What to cover first |
|---|---|---|
| Unit | Vitest | `lib/validation.ts` (all branches), `services/forms.ts` and `services/jobs.ts` with mocked `fetch` (configured / unset / 500 / network), `content` integrity (every nav link resolves to a route; every image path exists) |
| Component | Vitest + Testing Library | `EnquiryForm` tab switching and error focus, `Header` keyboard dropdown/escape, `JobSearch` filter → URL sync |
| E2E | Playwright (committed) | route smoke across 5 viewports, console-error assertion, reduced-motion, axe accessibility scan |
| Visual | Playwright screenshots | hero and footer at 390/1440 to catch regressions like the recent hero iterations |
| CI | GitHub Actions | `pnpm install --frozen-lockfile`, `tsc -b`, `oxlint`, `vitest`, `playwright test` on PR and on `main` |

---

## 14. Performance and Scalability

[VERIFIED]
- Production shell: `index` 277 kB (86 kB gzip), `motion` chunk 155 kB (52 kB gzip), `router` 98 kB (32 kB gzip), CSS 58 kB (14 kB gzip); each inner page 1–7 kB. Images are WebP with `srcSet` and lazy loading; hero image preloaded with `fetchPriority="high"`. Fonts self-hosted (woff2).
- Scroll animations are transform/opacity only; `will-change` used on hero and gallery track.
- Hosting is a CDN-fronted static bucket: **no application server to scale**. Concurrent-user capacity is bounded by Cloudflare/DigitalOcean, not by this code.

**No performance benchmark has been measured** (no Lighthouse run is recorded). [RECOMMENDED] Run Lighthouse/WebPageTest on the live URL; likely findings: the motion chunk is the largest JS cost (consider loading `TalentSolutionsSection`'s pinned logic only on desktop), and `max-age=10` browser caching for hashed assets is unnecessarily short (DigitalOcean default; can be raised for `/assets/*`).

| Scale | Static site | What changes |
|---|---|---|
| 100 users | Nothing | — |
| 1,000 users | Nothing | — |
| 10,000 users | Nothing for the site. The **form endpoint** (once added) needs rate limiting and queueing for spikes. | Choose a managed form/CRM endpoint or a small serverless function with a queue |
| 100,000 users | Still nothing for static delivery. Job feed should be cached at the edge or pre-rendered at build time. Consider SSG/pre-rendering of routes for SEO at this scale. | Add build-time pre-render (e.g. vite-plugin-ssr or static export) if organic search matters |

**Bottlenecks / single points of failure:** the one GitHub branch that auto-deploys (a bad push goes live immediately with no gate); the unversioned DigitalOcean app spec; the absence of monitoring means an outage is detected by visitors first.

---

## 15. Current Implementation Status

| Module / feature | Status | Evidence |
|---|---|---|
| Routing, layout, header, footer, mobile menu | **Complete, production-ready** | code + QA report |
| Homepage (8 sections) with motion | **Complete** | `sections/home/*` |
| Talent Solutions (5) and Expertise (6) pages | **Complete as UI; content marked `pending-validation`** by the business | `status` fields in content |
| About, Insights, Privacy | **Complete UI; Insights lists themes only, Privacy is an interim statement** | content/pages.ts |
| Contact details, social links, office map | **Placeholder-by-design (hidden until `site.ts` is filled)** | `site.ts` empty strings |
| Enquiry / Hire Talent / Newsletter forms | **UI and validation complete; submission NOT connected** | `.env.example` empty; live "not connected" state |
| Job board | **Functional UI; NO data** (empty array, no feed) | `content/jobs.ts` |
| Testimonials, case studies, team, articles, careers | **Not built** (intentionally, per V2 "no empty routes") | `docs/SITEMAP.md` |
| Logo | Raster PNG mark in use; no vector | `public/assets/brand` |
| SEO | Per-page meta present; **canonical/OG point to `www.dyau.com` (not live); `index.html` fallback description still describes a "Dubai recruitment agency… Middle East" (V1 wording); `robots.txt` references a sitemap that does not exist (the URL returns the SPA shell with HTTP 200)** | `index.html`, `public/robots.txt`, live probe |
| Hero headline | Reads "GCC Recruitment Specialists," with a trailing comma — inconsistent with the V2 "India-origin, worldwide" positioning | `content/homepage.ts` line 6 |
| GSAP | Installed, unused | `package.json` |

---

## 16. Technical Debt and Risks

| # | Item | Severity | Why it matters |
|---|---|---|---|
| 1 | Forms not connected; no email/phone on site | **High (business)** | The site cannot capture a lead today. |
| 2 | No automated tests, no CI gate; direct pushes auto-deploy | High | Any mistake ships to production instantly. |
| 3 | Stale V1 wording in `index.html` meta and hero headline ("GCC", "Dubai… Middle East") | High (brand/legal) | Contradicts the V2 originality brief and the site's own positioning; shows in search snippets and link previews. |
| 4 | `site.url` placeholder → wrong canonical/OG URLs; phantom sitemap in robots.txt | Medium (SEO) | Search engines are told the canonical site is a domain that does not serve this content. |
| 5 | Missing security headers | Medium | Low exploitability for a static site, but a standard hardening expectation. |
| 6 | Deployment spec not in git | Medium | Hosting cannot be rebuilt or reviewed from the repo. |
| 7 | No monitoring | Medium | Outages invisible. |
| 8 | `public/touch CLAUDE.md` served publicly | Low | Leaks internal process notes. |
| 9 | Unused GSAP dependency; `_redirects` is Netlify-specific | Low | Cruft. |
| 10 | Unsplash licence per-photo re-check noted but not done | Low | Record in `docs/ASSET_INVENTORY.md`. |
| 11 | No error boundary | Low | A render exception blanks the page. |

---

## 17. Recommended Improvements (prioritised)

1. **Connect lead capture** (1–2 days): choose a form backend (serverless function + email/CRM, or a managed form service); set `VITE_FORMS_ENDPOINT`/`VITE_NEWSLETTER_ENDPOINT` in DigitalOcean; add server-side validation, spam protection, attachment limits. Fill `src/content/site.ts` contact fields.
2. **Fix content/SEO debt** (½ day): update `index.html` title/description to the V2 positioning; correct the hero headline; set `site.url` to the live origin (or attach the custom domain first); either generate `sitemap.xml` at build time or remove the reference from `robots.txt`.
3. **Add CI** (½ day): GitHub Actions running install, `tsc -b`, `oxlint`, build; protect `main`; configure DigitalOcean to deploy after checks.
4. **Add tests** (2–3 days): Vitest for validation/services/content integrity; committed Playwright smoke + axe scan.
5. **Harden hosting** (½ day): security headers, longer cache for `/assets/*`, commit `.do/app.yaml`, add uptime monitoring and a client error reporter (e.g. Sentry) if desired.
6. **Clean up** (hours): remove `gsap`/`@gsap/react`, `public/_redirects`, `public/touch CLAUDE.md`; add an error boundary; obtain a vector logo.

---

## 18. Future Development Roadmap

[RECOMMENDED]

| Phase | Scope | Preconditions |
|---|---|---|
| **A — Go-live readiness** | Items 1–3 and 5 above; custom domain; business confirms services/sectors (`docs/BUSINESS_INFORMATION_REQUIRED.md`) | Business facts, domain, form backend decision |
| **B — Content growth** | Testimonials, case studies, team, articles as new content files + sections + routes; optional headless CMS so non-developers can publish | Authentic content with consent |
| **C — Jobs** | Connect ATS feed to `VITE_JOBS_ENDPOINT` (or a small proxy that normalises the ATS API and caches it); job application form posts to ATS | ATS choice and API access |
| **D — Measurement** | Privacy-respecting analytics, conversion tracking on forms, Lighthouse budget in CI | Privacy policy updated |
| **E — SEO scale** | Build-time pre-rendering of all routes, generated sitemap, structured data (Organization, JobPosting) | Phase A complete |

---

### Appendix A — Verification commands used
```
git log --format='%h %ad %an %s' --date=short
find src -type f | sort ; wc -l
grep -rn "import.meta.env" src ; grep -rn "fetch(" src
pnpm exec tsc -b ; pnpm exec oxlint src ; pnpm build ; pnpm audit --prod
curl -sI https://gcc-9muow.ondigitalocean.app/
curl -s -o /dev/null -w "%{http_code}" https://gcc-9muow.ondigitalocean.app/talent-solutions/executive-search
```

### Appendix B — Glossary for non-technical readers
- **SPA (single-page application):** one HTML file; the browser swaps content when you click links, so pages feel instant.
- **Static site:** no server computes pages per visitor; files are prepared once at build time and copied to a CDN.
- **CDN (content delivery network):** copies of the site stored near visitors worldwide for speed and resilience.
- **Environment variable:** a setting supplied at build time (e.g. "where to send form submissions") rather than written in code.
- **CI/CD:** automated checks (CI) and automated publishing (CD) whenever code changes. This project has CD but not CI.
