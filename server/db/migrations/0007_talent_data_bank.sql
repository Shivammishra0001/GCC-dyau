-- Talent Data Bank: one master record per candidate, resume versions, durable submissions with
-- independent stage statuses, normalised relations, duplicates/merges, Google Drive connection,
-- imports and reconciliation. Additive only; existing rows are back-filled.

ALTER TYPE resume_storage ADD VALUE IF NOT EXISTS 'google_drive';

-- ---------------------------------------------------------------- candidates (master record)
CREATE SEQUENCE IF NOT EXISTS candidate_reference_seq START 1;
ALTER TABLE candidates
  ADD COLUMN IF NOT EXISTS reference              text UNIQUE,
  ADD COLUMN IF NOT EXISTS current_designation    text,
  ADD COLUMN IF NOT EXISTS current_company        text,
  ADD COLUMN IF NOT EXISTS total_experience_years numeric(4,1) CHECK (total_experience_years IS NULL OR total_experience_years BETWEEN 0 AND 70),
  ADD COLUMN IF NOT EXISTS country                text,
  ADD COLUMN IF NOT EXISTS city                   text,
  ADD COLUMN IF NOT EXISTS preferred_location     text,
  ADD COLUMN IF NOT EXISTS notice_period          text,
  ADD COLUMN IF NOT EXISTS phone_normalized       text,
  ADD COLUMN IF NOT EXISTS professional_summary   text,
  ADD COLUMN IF NOT EXISTS industries             text[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS languages              text[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS candidate_status       text NOT NULL DEFAULT 'new'
    CHECK (candidate_status IN ('new','under_review','contacted','shortlisted','submitted_to_client','interview_scheduled','interview_completed','offer','hired','rejected','on_hold','archived')),
  ADD COLUMN IF NOT EXISTS status_changed_at      timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS assigned_recruiter_id  uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS verified_fields        jsonb NOT NULL DEFAULT '{}',   -- { field: { by, at } } — never overwritten by reprocessing
  ADD COLUMN IF NOT EXISTS field_confidence       jsonb NOT NULL DEFAULT '{}',   -- { field: 'high' | 'medium' | 'low' }
  ADD COLUMN IF NOT EXISTS consent                jsonb NOT NULL DEFAULT '{}',   -- { privacy, futureRoles, at, ip, version }
  ADD COLUMN IF NOT EXISTS retention_until        timestamptz,
  ADD COLUMN IF NOT EXISTS archived_at            timestamptz,
  ADD COLUMN IF NOT EXISTS merged_into            uuid REFERENCES candidates(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS processing_status      text NOT NULL DEFAULT 'none' CHECK (processing_status IN ('none','queued','processing','completed','needs_review','failed')),
  ADD COLUMN IF NOT EXISTS last_processed_at      timestamptz,
  ADD COLUMN IF NOT EXISTS search_tsv             tsvector;

CREATE OR REPLACE FUNCTION candidates_before_write() RETURNS trigger AS $$
BEGIN
  IF NEW.reference IS NULL THEN
    NEW.reference := 'GCC-CAN-' || lpad(nextval('candidate_reference_seq')::text, 6, '0');
  END IF;
  NEW.phone_normalized := NULLIF(regexp_replace(coalesce(NEW.phone, ''), '[^0-9+]', '', 'g'), '');
  NEW.search_tsv :=
    setweight(to_tsvector('simple',  coalesce(NEW.full_name, '')), 'A') ||
    setweight(to_tsvector('english', coalesce(NEW.headline, '') || ' ' || coalesce(NEW.current_designation, '') || ' ' || coalesce(NEW.current_company, '')), 'B') ||
    setweight(to_tsvector('simple',  array_to_string(NEW.skills, ' ') || ' ' || array_to_string(NEW.industries, ' ')), 'B') ||
    setweight(to_tsvector('english', coalesce(NEW.professional_summary, '') || ' ' || coalesce(NEW.experience, '')), 'C') ||
    setweight(to_tsvector('simple',  coalesce(NEW.location, '') || ' ' || coalesce(NEW.city, '') || ' ' || coalesce(NEW.country, '') || ' ' || coalesce(NEW.preferred_location, '')), 'C');
  RETURN NEW;
END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS trg_candidates_before_write ON candidates;
CREATE TRIGGER trg_candidates_before_write BEFORE INSERT OR UPDATE ON candidates FOR EACH ROW EXECUTE FUNCTION candidates_before_write();
UPDATE candidates SET full_name = full_name;  -- back-fill reference, phone_normalized and search_tsv

CREATE INDEX IF NOT EXISTS idx_candidates_tsv        ON candidates USING gin (search_tsv);
CREATE INDEX IF NOT EXISTS idx_candidates_skills     ON candidates USING gin (skills);
CREATE INDEX IF NOT EXISTS idx_candidates_status     ON candidates (candidate_status);
CREATE INDEX IF NOT EXISTS idx_candidates_phone      ON candidates (phone_normalized);
CREATE INDEX IF NOT EXISTS idx_candidates_experience ON candidates (total_experience_years);
CREATE INDEX IF NOT EXISTS idx_candidates_recruiter  ON candidates (assigned_recruiter_id);
CREATE INDEX IF NOT EXISTS idx_candidates_country    ON candidates (lower(country), lower(city));
CREATE INDEX IF NOT EXISTS idx_candidates_created    ON candidates (created_at DESC);

-- ---------------------------------------------------------------- resumes: versions + external storage
ALTER TABLE resumes
  ADD COLUMN IF NOT EXISTS version            integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS is_current         boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS generated_filename text,
  ADD COLUMN IF NOT EXISTS external_file_id   text,
  ADD COLUMN IF NOT EXISTS external_parent_id text,
  ADD COLUMN IF NOT EXISTS storage_status     text NOT NULL DEFAULT 'stored'
    CHECK (storage_status IN ('staged','uploading','stored','upload_failed','missing','deleted')),
  ADD COLUMN IF NOT EXISTS staging_provider   resume_storage,
  ADD COLUMN IF NOT EXISTS staging_key        text,
  ADD COLUMN IF NOT EXISTS stored_at          timestamptz,
  ADD COLUMN IF NOT EXISTS last_verified_at   timestamptz,
  ADD COLUMN IF NOT EXISTS storage_error      text,
  ADD COLUMN IF NOT EXISTS page_count         integer,
  ADD COLUMN IF NOT EXISTS text_status        text NOT NULL DEFAULT 'pending'
    CHECK (text_status IN ('pending','completed','needs_ocr','ocr_completed','failed','password_protected','unsupported'));
WITH v AS (SELECT id, row_number() OVER (PARTITION BY candidate_id ORDER BY uploaded_at, id) AS rn, count(*) OVER (PARTITION BY candidate_id) AS n FROM resumes)
UPDATE resumes r SET version = v.rn, is_current = (v.rn = v.n), stored_at = coalesce(r.stored_at, r.uploaded_at) FROM v WHERE v.id = r.id;
UPDATE resumes r SET text_status = 'completed' FROM resume_extractions e WHERE e.resume_id = r.id AND e.status = 'completed' AND e.raw_text <> '';
CREATE UNIQUE INDEX IF NOT EXISTS idx_resumes_current  ON resumes (candidate_id) WHERE is_current;
CREATE INDEX IF NOT EXISTS idx_resumes_sha             ON resumes (sha256);
CREATE INDEX IF NOT EXISTS idx_resumes_external        ON resumes (external_file_id);
CREATE INDEX IF NOT EXISTS idx_resumes_storage_status  ON resumes (storage_status) WHERE storage_status <> 'stored';

ALTER TABLE resume_extractions
  ADD COLUMN IF NOT EXISTS confidence         jsonb,
  ADD COLUMN IF NOT EXISTS evidence           jsonb,
  ADD COLUMN IF NOT EXISTS normalized         jsonb,
  ADD COLUMN IF NOT EXISTS model              text,
  ADD COLUMN IF NOT EXISTS extraction_version text,
  ADD COLUMN IF NOT EXISTS ocr_used           boolean NOT NULL DEFAULT false;

-- ---------------------------------------------------------------- submissions (durable acceptance + stage statuses)
CREATE TABLE IF NOT EXISTS candidate_submissions (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference         text UNIQUE NOT NULL,
  kind              text NOT NULL CHECK (kind IN ('application','resume','interest','update','import')),
  candidate_id      uuid NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
  resume_id         uuid REFERENCES resumes(id) ON DELETE SET NULL,
  job_id            uuid REFERENCES jobs(id) ON DELETE SET NULL,
  application_id    uuid REFERENCES applications(id) ON DELETE SET NULL,
  import_item_id    uuid,
  source            text NOT NULL DEFAULT 'website',
  answers           jsonb NOT NULL DEFAULT '{}',         -- form answers as given (designation, experience, skills, preferred location, notice period)
  consent           jsonb NOT NULL DEFAULT '{}',
  idempotency_key   text UNIQUE,
  scan_status       text NOT NULL DEFAULT 'pending' CHECK (scan_status IN ('pending','clean','infected','skipped','failed')),
  storage_status    text NOT NULL DEFAULT 'staged'  CHECK (storage_status IN ('staged','uploading','stored','upload_failed','missing','deleted')),
  extraction_status text NOT NULL DEFAULT 'pending' CHECK (extraction_status IN ('pending','running','completed','needs_ocr','failed','unsupported')),
  ai_status         text NOT NULL DEFAULT 'pending' CHECK (ai_status IN ('pending','running','completed','heuristic','failed','skipped')),
  index_status      text NOT NULL DEFAULT 'pending' CHECK (index_status IN ('pending','completed','failed','skipped')),
  status            text NOT NULL DEFAULT 'accepted' CHECK (status IN ('accepted','processing','processed','needs_review','failed','archived')),
  error             text,
  ip                text,
  user_agent        text,
  processed_at      timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_submissions_created   ON candidate_submissions (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_submissions_candidate ON candidate_submissions (candidate_id);
CREATE INDEX IF NOT EXISTS idx_submissions_status    ON candidate_submissions (status);
CREATE INDEX IF NOT EXISTS idx_submissions_job       ON candidate_submissions (job_id);
DROP TRIGGER IF EXISTS trg_submissions_updated ON candidate_submissions;
CREATE TRIGGER trg_submissions_updated BEFORE UPDATE ON candidate_submissions FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE IF NOT EXISTS processing_events (
  id            bigserial PRIMARY KEY,
  submission_id uuid REFERENCES candidate_submissions(id) ON DELETE CASCADE,
  resume_id     uuid REFERENCES resumes(id) ON DELETE CASCADE,
  candidate_id  uuid REFERENCES candidates(id) ON DELETE CASCADE,
  stage         text NOT NULL,          -- scan | storage | text | ai | normalise | profile | index | complete
  status        text NOT NULL,          -- started | completed | failed | skipped
  detail        text,
  model         text,
  version       text,
  duration_ms   integer,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_processing_events_submission ON processing_events (submission_id, id);
CREATE INDEX IF NOT EXISTS idx_processing_events_candidate  ON processing_events (candidate_id, id DESC);

-- ---------------------------------------------------------------- normalised relations
CREATE TABLE IF NOT EXISTS candidate_skills (
  candidate_id uuid NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
  skill        text NOT NULL,                                    -- normalised, lower-case canonical
  original     text,
  kind         text NOT NULL DEFAULT 'technical' CHECK (kind IN ('technical','functional','tool','language')),
  source       text NOT NULL DEFAULT 'extracted' CHECK (source IN ('extracted','manual','form')),
  confidence   text,
  PRIMARY KEY (candidate_id, skill)
);
CREATE INDEX IF NOT EXISTS idx_candidate_skills_skill ON candidate_skills (skill);

CREATE TABLE IF NOT EXISTS candidate_experience (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  candidate_id       uuid NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
  position           integer NOT NULL DEFAULT 0,
  title              text,
  title_normalized   text,
  company            text,
  company_normalized text,
  location           text,
  industry           text,
  start_date         date,
  end_date           date,
  is_current         boolean NOT NULL DEFAULT false,
  summary            text,
  evidence           text,
  source             text NOT NULL DEFAULT 'extracted' CHECK (source IN ('extracted','manual'))
);
CREATE INDEX IF NOT EXISTS idx_candidate_experience_candidate ON candidate_experience (candidate_id, position);
CREATE INDEX IF NOT EXISTS idx_candidate_experience_company   ON candidate_experience (company_normalized);
CREATE INDEX IF NOT EXISTS idx_candidate_experience_title     ON candidate_experience (title_normalized);

CREATE TABLE IF NOT EXISTS candidate_education (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  candidate_id uuid NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
  position     integer NOT NULL DEFAULT 0,
  institution  text,
  degree       text,
  field        text,
  year_start   integer,
  year_end     integer,
  source       text NOT NULL DEFAULT 'extracted' CHECK (source IN ('extracted','manual'))
);
CREATE INDEX IF NOT EXISTS idx_candidate_education_candidate ON candidate_education (candidate_id, position);

CREATE TABLE IF NOT EXISTS candidate_certifications (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  candidate_id uuid NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
  name         text NOT NULL,
  issuer       text,
  year         integer,
  source       text NOT NULL DEFAULT 'extracted' CHECK (source IN ('extracted','manual'))
);
CREATE INDEX IF NOT EXISTS idx_candidate_certifications_candidate ON candidate_certifications (candidate_id);

CREATE TABLE IF NOT EXISTS candidate_notes (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  candidate_id uuid NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
  author_id    uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  body         text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_candidate_notes_candidate ON candidate_notes (candidate_id, created_at DESC);

CREATE TABLE IF NOT EXISTS candidate_tags (
  candidate_id uuid NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
  tag          text NOT NULL,
  added_by     uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (candidate_id, tag)
);
CREATE INDEX IF NOT EXISTS idx_candidate_tags_tag ON candidate_tags (tag);

CREATE TABLE IF NOT EXISTS talent_pools (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text UNIQUE NOT NULL,
  description text,
  created_by  uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS talent_pool_members (
  pool_id      uuid NOT NULL REFERENCES talent_pools(id) ON DELETE CASCADE,
  candidate_id uuid NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
  added_by     uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (pool_id, candidate_id)
);
CREATE INDEX IF NOT EXISTS idx_pool_members_candidate ON talent_pool_members (candidate_id);

CREATE TABLE IF NOT EXISTS candidate_status_history (
  id           bigserial PRIMARY KEY,
  candidate_id uuid NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
  from_status  text,
  to_status    text NOT NULL,
  changed_by   uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  note         text,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_candidate_status_history ON candidate_status_history (candidate_id, id DESC);

CREATE TABLE IF NOT EXISTS candidate_field_history (
  id           bigserial PRIMARY KEY,
  candidate_id uuid NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
  field        text NOT NULL,
  old_value    jsonb,
  new_value    jsonb,
  changed_by   uuid REFERENCES admin_users(id) ON DELETE SET NULL,   -- NULL = automated processing
  reason       text,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_candidate_field_history ON candidate_field_history (candidate_id, id DESC);

-- ---------------------------------------------------------------- duplicates and merges
CREATE TABLE IF NOT EXISTS candidate_duplicates (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  candidate_id uuid NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
  duplicate_id uuid NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
  reasons      text[] NOT NULL,                       -- checksum | email | phone | linkedin
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','merged','dismissed')),
  resolved_by  uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  resolved_at  timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (candidate_id <> duplicate_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_candidate_duplicates_pair ON candidate_duplicates (LEAST(candidate_id, duplicate_id), GREATEST(candidate_id, duplicate_id));
CREATE INDEX IF NOT EXISTS idx_candidate_duplicates_status ON candidate_duplicates (status);

CREATE TABLE IF NOT EXISTS candidate_merges (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  primary_id uuid NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
  merged_id  uuid NOT NULL,                            -- the removed record (kept as a snapshot)
  snapshot   jsonb NOT NULL,                           -- full copy of the merged candidate and its relations for undo
  merged_by  uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  undone_at  timestamptz,
  undone_by  uuid REFERENCES admin_users(id) ON DELETE SET NULL
);

-- ---------------------------------------------------------------- storage connections (organisation-level), sync, imports
CREATE TABLE IF NOT EXISTS storage_connections (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider          text UNIQUE NOT NULL CHECK (provider IN ('google_drive')),
  status            text NOT NULL DEFAULT 'disconnected' CHECK (status IN ('connected','disconnected','error','revoked')),
  account_email     text,
  access_token_enc  text,
  refresh_token_enc text,
  token_expiry      timestamptz,
  scopes            text[] NOT NULL DEFAULT '{}',
  root_folder_id    text,
  folders           jsonb NOT NULL DEFAULT '{}',       -- { resumes, imports, archive, "resumes/2026/12": id }
  shared_drive_id   text,
  settings          jsonb NOT NULL DEFAULT '{}',
  usage             jsonb,                             -- { limit, usage, usageInDrive, at }
  last_upload_at    timestamptz,
  last_health_at    timestamptz,
  last_error        text,
  last_error_at     timestamptz,
  connected_by      uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
DROP TRIGGER IF EXISTS trg_storage_connections_updated ON storage_connections;
CREATE TRIGGER trg_storage_connections_updated BEFORE UPDATE ON storage_connections FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE IF NOT EXISTS storage_sync_runs (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider     text NOT NULL,
  status       text NOT NULL DEFAULT 'running' CHECK (status IN ('running','completed','failed')),
  checked      integer NOT NULL DEFAULT 0,
  missing      integer NOT NULL DEFAULT 0,
  orphans      integer NOT NULL DEFAULT 0,
  repaired     integer NOT NULL DEFAULT 0,
  details      jsonb NOT NULL DEFAULT '{}',
  triggered_by uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  started_at   timestamptz NOT NULL DEFAULT now(),
  finished_at  timestamptz
);

CREATE TABLE IF NOT EXISTS import_batches (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind        text NOT NULL CHECK (kind IN ('local_files','drive_folder','csv')),
  name        text NOT NULL,
  status      text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','completed','cancelled','failed')),
  total       integer NOT NULL DEFAULT 0,
  processed   integer NOT NULL DEFAULT 0,
  succeeded   integer NOT NULL DEFAULT 0,
  duplicates  integer NOT NULL DEFAULT 0,
  failed      integer NOT NULL DEFAULT 0,
  options     jsonb NOT NULL DEFAULT '{}',
  created_by  uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
DROP TRIGGER IF EXISTS trg_import_batches_updated ON import_batches;
CREATE TRIGGER trg_import_batches_updated BEFORE UPDATE ON import_batches FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE IF NOT EXISTS import_items (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id         uuid NOT NULL REFERENCES import_batches(id) ON DELETE CASCADE,
  filename         text NOT NULL,
  external_file_id text,
  metadata         jsonb NOT NULL DEFAULT '{}',        -- CSV-supplied name/email/phone etc.
  staging_key      text,                               -- staged bytes for local-file imports
  size_bytes       integer,
  status           text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','processing','succeeded','duplicate','failed','cancelled')),
  error            text,
  candidate_id     uuid REFERENCES candidates(id) ON DELETE SET NULL,
  resume_id        uuid REFERENCES resumes(id) ON DELETE SET NULL,
  submission_id    uuid REFERENCES candidate_submissions(id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_import_items_batch ON import_items (batch_id, status);
DROP TRIGGER IF EXISTS trg_import_items_updated ON import_items;
CREATE TRIGGER trg_import_items_updated BEFORE UPDATE ON import_items FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- staging blobs for import items (local-file imports before a candidate exists)
CREATE TABLE IF NOT EXISTS import_blobs (
  item_id uuid PRIMARY KEY REFERENCES import_items(id) ON DELETE CASCADE,
  data    bytea NOT NULL
);
