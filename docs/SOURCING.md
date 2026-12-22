# Scraping module — candidate sourcing

Admin → **Scraping** finds candidates for a published job from *authorized* sources, evaluates them against the JD with the existing screening rubric, and hands the recruiter a reviewable shortlist. Design decision record: `docs/adr/ADR-001-candidate-sourcing-connectors.md`.

## What runs where
| Step | Component |
|---|---|
| Criteria from the JD (titles, mandatory, preferred, synonyms, certifications, location, experience) | `services/sourcing/criteria.ts` — job record first; `qwen3:8b` may add synonyms/titles found *in the JD text*; anything proposed as mandatory that the JD does not state is demoted to preferred and reported; the admin edits before starting |
| Sources | `services/sourcing/connectors.ts` — `CandidateSource` interface (`checkConnection`, `searchCandidates`, `getProfile`) |
| Background run (`sourcing_run` queue job) | `services/sourcing/engine.ts` — QUEUED → SEARCHING → NORMALIZING → MATCHING → READY_FOR_REVIEW / PARTIALLY_COMPLETED / FAILED / CANCELLED; COMPLETED when a recruiter marks the run reviewed |
| Retrieval | bge-m3 embeddings (`services/embeddings.ts`) rank the candidate database; keyword hits are the fallback |
| Evaluation | the existing `deterministicEvaluation` + `llmEvaluation` (same rubric, same `EVALUATION_VERSION`); semantic cosine stored separately; never blended, never a decision |
| Review / shortlist | `sourcing_matches` states DISCOVERED → REVIEWED → SHORTLISTED → CONTACT_APPROVED → CONTACTED → INTERESTED / NOT_INTERESTED → ARCHIVED; APPLIED only when the person applies through the real application flow (`syncAppliedMatches`) |
| Schedules | `sourcing_schedules` (manual / daily / weekly / on_new) ticked every 15 min by the worker (`sourcing_scheduler`); this is scheduled polling, the UI says so and shows the real last run |
| Audit | every action in `sourcing_reviews` and `activity_logs`; run progress and per-source errors on `sourcing_runs.progress` |

## Sources
| id | Name | Status today | How it becomes usable |
|---|---|---|---|
| `talent_db` | Talent candidate database | **connected** when at least one candidate has a parsed CV | — |
| `talent_pool` | Talent consented talent pool (people who used "Register your interest") | connected when such candidates exist | — |
| `licensed_feed` | any provider with licensed API access | `authorization_required` until configured | `SOURCING_FEED_URL`, `SOURCING_FEED_TOKEN`, optional `SOURCING_FEED_NAME`; provider must implement the contract below |
| `linkedin` | LinkedIn Talent Solutions | `authorization_required` (partner programme) | approved Talent Solutions / Recruiter System Connect integration, then `LINKEDIN_TALENT_CLIENT_ID/SECRET` **and** the partner API contract (an adapter has to be written against it — credentials alone show `not_supported`) |
| `indeed` | Indeed | `not_supported` | no candidate-search API exists; scraping the site is forbidden |
| `naukri` | Naukri Resdex / RMS | `authorization_required` | Resdex licence, `NAUKRI_API_KEY` and the API contract |

Statuses are live checks (cached 10 minutes, "Re-check" forces a new one). The UI never shows "connected" without a successful call. Credentials live only in the server environment. Administrators can disable a source; disabled sources are skipped with a reason recorded on the run.

### Licensed feed contract
A provider you have a licence with can be connected without code if it exposes:
- `GET {SOURCING_FEED_URL}/health` → 200 when the token is valid (401/403 → authorization required).
- `POST {SOURCING_FEED_URL}/search` body `{ titles[], mandatory[], preferred[], synonyms[], certifications[], locations: {country,state,city}, experience: {min,max}, limit, cursor, since }` → `{ profiles: [{ id, url (https), name, headline, location, experience_years, skills[], education[], certifications[], summary, updated_at, email? }], next_cursor, total }`. `429` with `Retry-After` is honoured (bounded retries); `5xx`/timeouts are retried up to three times; `401/403` stop the source without retry.
- `GET {SOURCING_FEED_URL}/profiles/{id}` (optional) for `getProfile`.
Only the fields above are stored; `email` is hashed for duplicate detection and discarded. Profiles from external sources are deleted after `SOURCING_RETENTION_DAYS` (default 90) unless shortlisted.

## Deduplication
Hard identifiers only: same internal candidate, same source id, or same hashed email → duplicate (first result kept, the duplicate is hidden from results but preserved with its source reference). A name that also appears from another source with the same headline or three shared skills is flagged **needs identity review**; contact cannot be approved until a recruiter confirms it is the same person. Names alone never merge anything.

## Privacy and control
- Evaluations use the same prompts as resume screening: documents are untrusted data, protected characteristics are masked, no photos are used, scores are advisory.
- No automatic outreach: "Approve contact" and "Mark contacted" are recorded decisions; messages are sent by people (or through Communications once the person is a candidate).
- `sourcing.view` (all roles) · `sourcing.manage` (super_admin, admin, recruiter: start runs, review, shortlist) · `sourcing.configure` (super_admin, admin: sources, schedules).
- Data minimisation: external profiles keep only the normalised professional fields plus provenance (`source_id`, `external_id`, `profile_url`, `retrieved_at`, `source_updated_at`, `usage_restrictions`).
- Deletion: deleting a candidate cascades to their sourced profile; expired external profiles are removed by the scheduler tick; `pnpm db:purge-test` removes test fixtures.

## API
See `docs/API_DOCUMENTATION.md` → "Scraping".
