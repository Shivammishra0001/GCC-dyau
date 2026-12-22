-- AI-powered job-description upload: uploaded JD documents, their extraction state, and the richer
-- job record the public job page displays. Additive only — no data is dropped and no existing column changes.

-- ---------- employment types seen in uploaded JDs ----------
ALTER TYPE employment_type ADD VALUE IF NOT EXISTS 'part_time';
ALTER TYPE employment_type ADD VALUE IF NOT EXISTS 'internship';

-- ---------- uploaded JD documents (extraction state lives here, never on the job) ----------
CREATE TABLE IF NOT EXISTS job_documents (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id              uuid REFERENCES jobs(id) ON DELETE SET NULL,     -- draft created from this document (or job it was uploaded for)
  original_filename   text NOT NULL,
  mime_type           text NOT NULL,
  size_bytes          integer NOT NULL,
  sha256              text NOT NULL,
  storage_provider    resume_storage NOT NULL DEFAULT 'local',
  storage_key         text NOT NULL,
  raw_text            text,
  text_extractor      text,                                            -- pdf-parse | mammoth
  extraction_status   text NOT NULL DEFAULT 'queued'
                      CHECK (extraction_status IN ('queued','extracting_text','analyzing','structuring','completed','failed')),
  extraction_provider text,                                            -- anthropic | ollama | openai_compatible | heuristic
  extraction_model    text,
  extraction_version  text,
  extraction_result   jsonb,                                           -- validated JdExtraction (see server/services/jdExtraction.ts)
  needs_review        text[] NOT NULL DEFAULT '{}',                    -- field keys the admin should check before publishing
  ai_error            text,                                            -- model failure that fell back to the rule-based extractor
  error               text,                                            -- hard failure (corrupt / scanned / empty document)
  input_tokens        integer,
  output_tokens       integer,
  uploaded_by         uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  completed_at        timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_job_documents_job ON job_documents(job_id);
CREATE INDEX IF NOT EXISTS idx_job_documents_sha ON job_documents(sha256);
CREATE INDEX IF NOT EXISTS idx_job_documents_status ON job_documents(extraction_status, created_at DESC);
CREATE TRIGGER trg_job_documents_updated BEFORE UPDATE ON job_documents FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- db-backed file storage for JD documents (mirrors resume_blobs; used when RESUME_STORAGE_PROVIDER=db)
CREATE TABLE IF NOT EXISTS job_document_blobs (
  document_id uuid PRIMARY KEY REFERENCES job_documents(id) ON DELETE CASCADE,
  data        bytea NOT NULL
);

-- ---------- jobs: company, structured salary, requirements and provenance ----------
ALTER TABLE jobs
  ADD COLUMN IF NOT EXISTS source_document_id     uuid REFERENCES job_documents(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS source_document_public boolean NOT NULL DEFAULT false,   -- original JD stays private unless an admin opts in
  ADD COLUMN IF NOT EXISTS company_name           text,
  ADD COLUMN IF NOT EXISTS company_description    text,
  ADD COLUMN IF NOT EXISTS company_website        text,
  ADD COLUMN IF NOT EXISTS company_location       text,
  ADD COLUMN IF NOT EXISTS work_mode              text CHECK (work_mode IS NULL OR work_mode IN ('on_site','remote','hybrid')),
  ADD COLUMN IF NOT EXISTS salary_min             numeric(14,2),
  ADD COLUMN IF NOT EXISTS salary_max             numeric(14,2),
  ADD COLUMN IF NOT EXISTS salary_currency        text,
  ADD COLUMN IF NOT EXISTS salary_period          text CHECK (salary_period IS NULL OR salary_period IN ('hourly','daily','weekly','monthly','yearly')),
  ADD COLUMN IF NOT EXISTS salary_notes           text,                             -- incentives / earning potential exactly as stated
  ADD COLUMN IF NOT EXISTS max_experience_years   numeric(4,1),
  ADD COLUMN IF NOT EXISTS education              text[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS certifications         text[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS languages              text[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS benefits               text[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS technologies           text[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS highlights             text[] NOT NULL DEFAULT '{}',     -- shown only when confirmed by the JD or an admin
  ADD COLUMN IF NOT EXISTS urgent                 boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS reviewed_by            uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS reviewed_at            timestamptz;
CREATE INDEX IF NOT EXISTS idx_jobs_source_document ON jobs(source_document_id);
CREATE INDEX IF NOT EXISTS idx_jobs_title_search ON jobs (lower(title), lower(coalesce(company_name, '')));
