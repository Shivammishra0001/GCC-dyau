# Database Setup (PostgreSQL)

The admin portal, job board, applications, resumes, enquiries, content, analytics and sessions all live in one PostgreSQL database. Schema is created and versioned by SQL migrations in `server/db/migrations/` and applied by `server/db/migrate.ts` (forward-only, each file once, inside a transaction, recorded in `schema_migrations`).

## Requirements
- PostgreSQL **14+** (developed and tested on 16.14). Extensions used: `pgcrypto` (UUIDs), `citext` (case-insensitive emails). Both ship with standard PostgreSQL; managed providers (DigitalOcean, Neon, Supabase, RDS) allow them.
- A role that can `CREATE EXTENSION` on first run (or pre-create the two extensions as a superuser).

## Local development (what is configured now)
```bash
# Homebrew PostgreSQL 16 is running on 127.0.0.1:5432; role "mac"; database "dyau" was created with:
psql -h 127.0.0.1 -U mac -d postgres -c "create database dyau"
# .env
DATABASE_URL=postgresql://mac@127.0.0.1:5432/dyau
DATABASE_SSL=false
pnpm db:migrate        # applies pending migrations (also runs automatically on API start)
```

## Production
1. Create a database and a dedicated role with a strong password.
2. Set `DATABASE_URL=postgresql://role:password@host:5432/dbname` and `DATABASE_SSL=true` when the provider requires TLS (DigitalOcean Managed PostgreSQL does; use the connection string from the console, `sslmode=require` is honoured).
3. Run `pnpm db:migrate` once from a trusted environment, or rely on the API's start-up migration (it is idempotent and safe to run on every boot; concurrent boots are serialised by the transaction on `schema_migrations`).

## Schema overview (migration `0001_init.sql`)
| Table | Purpose | Key constraints / indexes |
|---|---|---|
| `admin_users` | the single super-administrator (role check constraint) | unique `email` (citext) |
| `admin_sessions` | server-side sessions (connect-pg-simple) | index on `expire`, pruned every 15 min |
| `password_reset_tokens`, `login_attempts` | reset flow (hashed tokens, 30 min), lockout bookkeeping | FK → admin_users, indexes on email/time |
| `jobs` | roles; `status` enum draft/published/paused/closed/archived | unique `slug`, index `(status, published_at)` |
| `candidates` | one row per email | unique `email`, index on lower(name) |
| `applications` | candidate × job; `status` enum (new … withdrawn) | **unique `(job_id, candidate_id)`** prevents duplicates; FKs |
| `application_status_history`, `application_notes` | audit trail and internal notes | FK cascade |
| `resumes` | file metadata: original name, provider, random storage key, mime, size (≤10 MB check), sha256 | unique `storage_key`; FK candidate/application |
| `resume_blobs` | optional BYTEA storage (`RESUME_STORAGE_PROVIDER=db`) | PK = resume id |
| `interviews`, `interview_feedback` | scheduling and feedback | index on `scheduled_at` |
| `contact_enquiries`, `employer_enquiries`, `newsletter_subscribers` | public form intake | status enum, unique subscriber email |
| `website_content`, `testimonials`, `case_studies`, `articles` | admin-managed content; `publish_status` enum | unique slugs |
| `notifications`, `activity_logs`, `website_events` | admin inbox, audit log, first-party analytics (anonymous ids only) | time-ordered indexes |

Every mutable table has `created_at`/`updated_at` maintained by the `set_updated_at()` trigger. Enum changes and new tables go in a new numbered file; never edit an applied migration.

### Migration `0003_jd_extraction.sql` (1 Dec 2026)
| Change | Purpose |
|---|---|
| `employment_type` + `part_time`, `internship` | values seen in uploaded JDs |
| `job_documents` | uploaded JD: filename, mime, size, sha256, private storage key, `raw_text`, `extraction_status` (queued → extracting_text → analyzing → structuring → completed/failed), provider/model/version, validated `extraction_result` jsonb, `needs_review[]`, `ai_error`, `error`, token counts, `uploaded_by`; `job_id` → the draft generated from it. Indexes on job, sha256, status |
| `job_document_blobs` | BYTEA storage for JDs when `RESUME_STORAGE_PROVIDER=db` (mirrors `resume_blobs`) |
| `jobs` + columns | `source_document_id`, `source_document_public` (default false), `company_*`, `work_mode`, `salary_min/max/currency/period/notes`, `max_experience_years`, `education[]`, `certifications[]`, `languages[]`, `benefits[]`, `technologies[]`, `highlights[]`, `urgent`, `reviewed_by`, `reviewed_at` |

Extraction state is deliberately **not** on `jobs`: a failed or re-run extraction cannot alter a published job.

### Migration `0004_embeddings.sql` (1 Dec 2026)
`embeddings (entity_type, entity_id, model)` → `real[]` vector keyed by content hash; no pgvector dependency.

### Migration `0005_sourcing.sql` (1 Dec 2026)
| Table | Purpose |
|---|---|
| `sourcing_sources` | per-connector enabled flag, non-secret settings, last check / sync (credentials stay in the environment) |
| `sourcing_schedules` | recurring searches (manual / daily / weekly / on_new) with next/last run |
| `sourcing_runs` | one background run: status machine, selected sources, approved criteria, per-source `progress` jsonb, counters, errors, cancel request |
| `sourced_profiles` | normalised profile per (source, external id) with provenance (`profile_url`, `retrieved_at`, `source_updated_at`, `usage_restrictions`), `candidate_id` only for internal sources, hashed email for dedup, `retention_until` for external data |
| `sourcing_matches` | profile × run × job: evaluation (same shape as screening), semantic signal, review state, duplicate / identity-review flags, reviewer and recruiter |
| `sourcing_reviews` | audit trail of every recruiter action on a match |

### Migration `0006_integration_settings.sql` (2 Dec 2026)
| Table | Purpose |
|---|---|
| `integration_settings` | dashboard-managed configuration values, AES-256-GCM encrypted (`value_enc`), `is_secret`, who/when |
| `integration_settings_meta` | single-row version counter; API/worker processes poll it to reload without a restart |
| `integration_status` | last connection check per integration (status, detail, check rows, when, by whom) |

## Transactions
Public application submission, contact enquiries and status changes run inside `withTransaction()` (`server/db/pool.ts`) so a failed resume write never leaves a half-saved application.

## Backup and recovery
- **Logical backup:** `pg_dump --format=custom "$DATABASE_URL" > dyau-$(date +%F).dump`; restore with `pg_restore --clean --if-exists -d "$DATABASE_URL" file.dump`.
- With `RESUME_STORAGE_PROVIDER=db`, resumes are inside the dump. With `local` or `s3`, back up the storage directory/bucket separately (see `docs/RESUME_STORAGE.md`).
- Managed providers: enable daily automated backups and point-in-time recovery in the console.
- Test a restore into a scratch database before relying on it.

## Destructive operations
No migration drops data. Deleting a job with applications is blocked by the API (archive instead). Deleting a candidate cascades to their applications and resumes by design; the admin UI does not expose candidate deletion.
