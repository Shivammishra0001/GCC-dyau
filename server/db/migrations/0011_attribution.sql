-- Workforce 360 Phase 2: candidate ownership (first touch), recruiter referral links, placements with sourcing/closing credit,
-- AI candidate summaries and interview question sets. Additive only.

ALTER TABLE candidates
  ADD COLUMN IF NOT EXISTS sourced_by          uuid REFERENCES admin_users(id) ON DELETE SET NULL,  -- original sourcing recruiter (R2.1); never overwritten by routine updates
  ADD COLUMN IF NOT EXISTS sourced_at          timestamptz,
  ADD COLUMN IF NOT EXISTS acquisition_channel text,                                               -- website | job_application | referral | recruiter_upload | import | enquiry | sourcing:<id> | legacy
  ADD COLUMN IF NOT EXISTS referral_link_id    uuid,
  ADD COLUMN IF NOT EXISTS ai_summary          jsonb;
-- existing records: channel derived from the legacy source column, first touch = creation time, no recruiter credit
UPDATE candidates SET
  acquisition_channel = CASE source WHEN 'website' THEN 'job_application' WHEN 'talent_portal' THEN 'website' WHEN NULL THEN 'legacy' ELSE source END,
  sourced_at = created_at
WHERE acquisition_channel IS NULL;
CREATE INDEX IF NOT EXISTS idx_candidates_sourced_by ON candidates (sourced_by) WHERE sourced_by IS NOT NULL;

CREATE TABLE IF NOT EXISTS referral_links (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token        text NOT NULL UNIQUE,
  recruiter_id uuid NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE,
  label        text NOT NULL,
  is_active    boolean NOT NULL DEFAULT true,
  uses         integer NOT NULL DEFAULT 0,
  expires_at   timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE candidates ADD CONSTRAINT candidates_referral_link_fk FOREIGN KEY (referral_link_id) REFERENCES referral_links(id) ON DELETE SET NULL;

-- every change of ownership-related fields, including the automatic first touch
CREATE TABLE IF NOT EXISTS attribution_history (
  id           bigserial PRIMARY KEY,
  candidate_id uuid NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
  field        text NOT NULL,                     -- sourced_by | assigned_recruiter_id | acquisition_channel
  kind         text NOT NULL CHECK (kind IN ('system','correction','reassignment','merge')),
  from_value   text,
  to_value     text,
  reason       text,
  changed_by   uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_attribution_history_candidate ON attribution_history (candidate_id, created_at);

CREATE SEQUENCE IF NOT EXISTS placement_reference_seq START 1;
CREATE TABLE IF NOT EXISTS placements (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference             text NOT NULL UNIQUE DEFAULT 'GCC-PLC-' || lpad(nextval('placement_reference_seq')::text, 6, '0'),
  candidate_id          uuid NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
  application_id        uuid REFERENCES applications(id) ON DELETE SET NULL,
  job_id                uuid REFERENCES jobs(id) ON DELETE SET NULL,
  engagement_type       text NOT NULL DEFAULT 'permanent' CHECK (engagement_type IN ('permanent','contract_staffing','staff_augmentation','hourly','daily','fixed_monthly','managed_services','milestone')),
  status                text NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed','started','guarantee','completed','cancelled')),
  placed_at             timestamptz NOT NULL DEFAULT now(),
  start_date            date,
  end_date              date,
  sourcing_recruiter_id uuid REFERENCES admin_users(id) ON DELETE SET NULL,   -- frozen copy of candidates.sourced_by at placement time
  closing_recruiter_id  uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  credit_split          jsonb NOT NULL DEFAULT '{"sourcing": 50, "closing": 50}',
  is_rehire             boolean NOT NULL DEFAULT false,
  notes                 text,
  created_by            uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now()
);
-- one live placement per application (a cancelled one may be replaced)
CREATE UNIQUE INDEX IF NOT EXISTS idx_placements_application_live ON placements (application_id) WHERE application_id IS NOT NULL AND status <> 'cancelled';
CREATE INDEX IF NOT EXISTS idx_placements_candidate ON placements (candidate_id);
CREATE INDEX IF NOT EXISTS idx_placements_recruiters ON placements (sourcing_recruiter_id, closing_recruiter_id);

CREATE TABLE IF NOT EXISTS interview_question_sets (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  model          text NOT NULL,
  questions      jsonb NOT NULL,
  generated_by   uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_interview_question_sets_app ON interview_question_sets (application_id, created_at DESC);
