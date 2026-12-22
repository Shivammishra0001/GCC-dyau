# ADR-001: Candidate sourcing ("Scraping") as an authorized-connector layer over the existing queue, bge-m3 retrieval and Qwen3 evaluation

**Status:** Accepted
**Date:** 2026-12-01
**Deciders:** DYAU product owner (approves provider contracts); engineering

## Context
Recruiters want the admin dashboard to find candidates for an already-published job (e.g. *Oracle Fusion Finance Consultant*) without hand-searching. The platform already has: a PostgreSQL job queue with a single worker (`services/queue.ts`), bge-m3 embeddings and candidate ranking (`services/embeddings.ts`, `services/semantic.ts`), the Qwen3 evidence-based candidate-to-JD evaluation with a documented rubric (`services/screening.ts`), RBAC, audit logging and an admin UI kit. Constraints: LinkedIn, Indeed and Naukri prohibit unauthorized automated scraping and only expose candidate search through partner/licensed APIs that this project does not hold credentials for; candidate data must stay minimal, provenance-tracked and deletable; nothing may be rebuilt or duplicated; the Oracle job and the fixed Find a Job behaviour must not change.

## Decision
Add a **Scraping** module built as a thin connector layer:
- `CandidateSource` interface (`checkConnection`, `searchCandidates`, `getProfile`) with a registry. Two **working internal sources** (Talent candidate database; Talent consented talent pool = people who registered interest), one **generic licensed-feed connector** with a documented JSON contract for any provider that grants API access, and **honest stubs** for LinkedIn / Indeed / Naukri that report `authorization_required` / `not_supported` with the exact configuration needed. No source ever reports "connected" without a successful live check.
- A **sourcing run** is a queue job (`sourcing_run`) with the states QUEUED → SEARCHING → NORMALIZING → MATCHING → READY_FOR_REVIEW | PARTIALLY_COMPLETED | FAILED | CANCELLED (COMPLETED when a recruiter closes the review). Per-source progress and errors are stored on the run so one failing source never erases another's results; profiles and matches are written as they arrive (partial results survive a crash or cancellation).
- **Retrieval + evaluation reuse**: bge-m3 ranks profiles (existing `rankCandidates` / `embedTexts`), then the existing `deterministicEvaluation` + `llmEvaluation` produce the explainable assessment with the existing rubric and `EVALUATION_VERSION`; the semantic cosine is stored as a separate signal. No second scoring system.
- **Dedup** by hard identifiers only (same internal candidate, same source external id, same hashed email); name-only coincidences are flagged `needs_identity_review`, never merged.
- **Recruiter in control**: matches move through DISCOVERED → REVIEWED → SHORTLISTED → CONTACT_APPROVED → CONTACTED → INTERESTED / NOT_INTERESTED → ARCHIVED; APPLIED is only set when the person actually applies through the existing application flow. Every action records reviewer, time and note (`sourcing_reviews` + `activity_logs`).
- **Schedules** (`sourcing_schedules`: manual / daily / weekly / "when the source reports new profiles") are ticked by the existing worker; the UI shows the real last run time and calls it polling, not real-time.

## Options Considered

### Option A: Connector layer on the existing queue and AI services (chosen)
| Dimension | Assessment |
|---|---|
| Complexity | Medium — one migration, one service package, one admin page |
| Cost | None beyond local Ollama time |
| Scalability | Adequate: runs are bounded (`max_results`), sources paginate, matching is sequential per run |
| Team familiarity | High — same patterns as JD upload and screening |

**Pros:** zero duplication; partial results and cancellation come from the queue; every external provider is an isolated adapter; honest statuses are enforced at the interface.
**Cons:** sequential matching is slow on CPU-only Ollama (minutes for tens of profiles); external sources need provider contracts before they do anything.

### Option B: Separate scraping service (headless browser / third-party scraping API)
| Dimension | Assessment |
|---|---|
| Complexity | High — browser infra, anti-bot handling, a second process |
| Cost | Scraping APIs are metered; legal exposure |
| Scalability | Fragile — breaks with site changes, bans |
| Team familiarity | Low |

**Pros:** more raw volume. **Cons:** violates the platforms' terms, requires CAPTCHA/proxy evasion that the brief forbids, and harvests personal data without a lawful basis. Rejected.

### Option C: Buy a sourcing platform and embed it
**Pros:** vendor handles authorization. **Cons:** monthly cost, data lives outside the platform, no reuse of the existing evaluation rubric, and the shortlist would not flow into the existing pipeline. Deferred; the licensed-feed connector is the integration point if a vendor is chosen later.

## Trade-off Analysis
Option A trades raw reach (only sources we are allowed to query) for correctness, legality and reuse. Because the connector interface is small and every status is live-checked, adding a real provider later is an adapter plus credentials, not a redesign. The sequential matching cost is accepted: runs are asynchronous, progress is visible, and a GPU host removes the bottleneck.

## Consequences
- Easier: sourcing from our own database today; adding a licensed provider later; auditing who shortlisted whom and why.
- Harder: nothing external works until a provider grants API access — the UI must (and does) say so.
- Revisit: pgvector if the candidate corpus grows beyond tens of thousands; parallel matching once Ollama runs on a GPU; retention policy values per provider agreement.

## Action Items
1. [x] Migration `0005_sourcing.sql` (runs, sources, profiles, matches, reviews, schedules)
2. [x] `server/services/sourcing/*` (types, connectors, criteria, engine, reviews, schedules)
3. [x] `/api/admin/scraping/*` routes with `sourcing.*` permissions
4. [x] Admin **Scraping** page (Overview, New Search, Results, Shortlist, History, Sources, Automation)
5. [x] Tests: unit (criteria, connectors, dedup), e2e (run → results → shortlist → history → cancel → RBAC), browser
6. [ ] Obtain provider agreements (LinkedIn Talent Solutions, Naukri RMS, or a licensed feed) and configure credentials server-side
