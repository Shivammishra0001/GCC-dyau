-- Candidate sourcing ("Scraping" module): authorized source connectors, background sourcing runs, normalised profiles
-- with provenance, explainable matches, recruiter reviews and schedules. Additive only. Candidates and jobs are the
-- existing tables; a sourced profile links to a candidate row only when it IS that candidate (internal sources).

CREATE TABLE IF NOT EXISTS sourcing_sources (
  id               text PRIMARY KEY,                       -- talent_db | talent_pool | licensed_feed | linkedin | indeed | naukri
  enabled          boolean NOT NULL DEFAULT true,
  settings         jsonb NOT NULL DEFAULT '{}',            -- non-secret settings only; credentials live in the environment
  last_checked_at  timestamptz,
  last_status      text,
  last_detail      text,
  last_sync_at     timestamptz,                            -- last successful search against the source
  updated_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sourcing_schedules (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id        uuid NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  frequency     text NOT NULL CHECK (frequency IN ('manual','daily','weekly','on_new')),
  sources       text[] NOT NULL DEFAULT '{}',
  criteria      jsonb NOT NULL,
  max_results   integer NOT NULL DEFAULT 50 CHECK (max_results BETWEEN 1 AND 500),
  enabled       boolean NOT NULL DEFAULT true,
  last_run_at   timestamptz,
  next_run_at   timestamptz,
  created_by    uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_sourcing_schedules_due ON sourcing_schedules(enabled, next_run_at);
CREATE TRIGGER trg_sourcing_schedules_updated BEFORE UPDATE ON sourcing_schedules FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE IF NOT EXISTS sourcing_runs (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id          uuid NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  schedule_id     uuid REFERENCES sourcing_schedules(id) ON DELETE SET NULL,
  status          text NOT NULL DEFAULT 'queued'
                  CHECK (status IN ('queued','searching','normalizing','matching','ready_for_review','completed','partially_completed','failed','cancelled')),
  sources         text[] NOT NULL,
  criteria        jsonb NOT NULL,                          -- SearchCriteria as approved by the admin
  max_results     integer NOT NULL DEFAULT 50,
  progress        jsonb NOT NULL DEFAULT '{}',             -- per source: { status, found, error, partial, started_at, finished_at }
  discovered      integer NOT NULL DEFAULT 0,
  evaluated       integer NOT NULL DEFAULT 0,
  new_matches     integer NOT NULL DEFAULT 0,
  error           text,
  requested_by    uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  started_at      timestamptz,
  finished_at     timestamptz,
  cancel_requested_at timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_sourcing_runs_job ON sourcing_runs(job_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sourcing_runs_status ON sourcing_runs(status, created_at DESC);
CREATE TRIGGER trg_sourcing_runs_updated BEFORE UPDATE ON sourcing_runs FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE IF NOT EXISTS sourced_profiles (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_id            text NOT NULL REFERENCES sourcing_sources(id),
  external_id          text NOT NULL,                      -- the source's own identifier
  candidate_id         uuid REFERENCES candidates(id) ON DELETE CASCADE, -- set only for internal sources (it IS this candidate)
  resume_id            uuid REFERENCES resumes(id) ON DELETE SET NULL,
  profile_url          text,                               -- as supplied by the source; never guessed
  name                 text NOT NULL,
  headline             text,
  location             text,
  experience_years     numeric(4,1),
  skills               text[] NOT NULL DEFAULT '{}',
  education            text[] NOT NULL DEFAULT '{}',
  certifications       text[] NOT NULL DEFAULT '{}',
  professional_summary text,
  profile_text         text,                               -- normalised text used for matching (no contact details)
  email_hash           text,                               -- sha256 of a lower-cased email when the source supplies one; used only for dedup
  content_sha          text NOT NULL,
  source_updated_at    timestamptz,
  retrieved_at         timestamptz NOT NULL DEFAULT now(),
  retention_until      timestamptz,                        -- external data is deleted after this (see SOURCING_RETENTION_DAYS)
  usage_restrictions   text,                               -- from the connector's data-use terms, shown to recruiters
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (source_id, external_id)
);
CREATE INDEX IF NOT EXISTS idx_sourced_profiles_candidate ON sourced_profiles(candidate_id);
CREATE INDEX IF NOT EXISTS idx_sourced_profiles_email_hash ON sourced_profiles(email_hash);
CREATE INDEX IF NOT EXISTS idx_sourced_profiles_retention ON sourced_profiles(retention_until) WHERE retention_until IS NOT NULL;
CREATE TRIGGER trg_sourced_profiles_updated BEFORE UPDATE ON sourced_profiles FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE IF NOT EXISTS sourcing_matches (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id                 uuid NOT NULL REFERENCES sourcing_runs(id) ON DELETE CASCADE,
  job_id                 uuid NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  profile_id             uuid NOT NULL REFERENCES sourced_profiles(id) ON DELETE CASCADE,
  status                 text NOT NULL DEFAULT 'discovered'
                         CHECK (status IN ('discovered','reviewed','shortlisted','contact_approved','contacted','interested','applied','not_interested','archived')),
  is_new                 boolean NOT NULL DEFAULT true,     -- first time this profile matched this job
  duplicate_of           uuid REFERENCES sourcing_matches(id) ON DELETE SET NULL,
  needs_identity_review  boolean NOT NULL DEFAULT false,
  identity_note          text,
  semantic               jsonb,                            -- { model, cosine, score, version }
  evaluation             jsonb,                            -- same shape as ai_evaluations.result (explainable, rubric-scored)
  provider               text,                             -- anthropic | ollama | openai_compatible | deterministic
  model                  text,
  evaluation_version     text,
  overall_score          numeric(5,2),
  evaluation_error       text,
  assigned_recruiter_id  uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  reviewed_by            uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  reviewed_at            timestamptz,
  shortlisted_at         timestamptz,
  note                   text,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  UNIQUE (run_id, profile_id)
);
CREATE INDEX IF NOT EXISTS idx_sourcing_matches_job_status ON sourcing_matches(job_id, status);
CREATE INDEX IF NOT EXISTS idx_sourcing_matches_profile ON sourcing_matches(profile_id);
CREATE INDEX IF NOT EXISTS idx_sourcing_matches_run ON sourcing_matches(run_id, overall_score DESC);
CREATE TRIGGER trg_sourcing_matches_updated BEFORE UPDATE ON sourcing_matches FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE IF NOT EXISTS sourcing_reviews (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id     uuid NOT NULL REFERENCES sourcing_matches(id) ON DELETE CASCADE,
  reviewer_id  uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  action       text NOT NULL,                              -- reviewed | shortlisted | contact_approved | contacted | interested | not_interested | archived | note | assigned | identity_confirmed
  from_status  text,
  to_status    text,
  note         text,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_sourcing_reviews_match ON sourcing_reviews(match_id, created_at DESC);

INSERT INTO sourcing_sources (id) VALUES ('talent_db'), ('talent_pool'), ('licensed_feed'), ('linkedin'), ('indeed'), ('naukri') ON CONFLICT (id) DO NOTHING;
