-- Recruitment automation: roles, richer jobs, pipeline stages, AI screening, decisions, queue,
-- calendar connections, notification templates/deliveries. Additive only — no data is dropped.

-- ---------- roles (single super_admin remains; additional roles for team members) ----------
ALTER TABLE admin_users DROP CONSTRAINT IF EXISTS admin_users_role_check;
ALTER TABLE admin_users ADD CONSTRAINT admin_users_role_check CHECK (role IN ('super_admin','admin','recruiter','interviewer','viewer'));
ALTER TABLE admin_users
  ADD COLUMN IF NOT EXISTS timezone text NOT NULL DEFAULT 'Asia/Kolkata',
  ADD COLUMN IF NOT EXISTS invited_by uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS must_change_password boolean NOT NULL DEFAULT false;

-- ---------- jobs: structured requirements for matching ----------
ALTER TABLE jobs
  ADD COLUMN IF NOT EXISTS department text,
  ADD COLUMN IF NOT EXISTS responsibilities text,
  ADD COLUMN IF NOT EXISTS required_skills text[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS preferred_skills text[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS min_experience_years numeric(4,1),
  ADD COLUMN IF NOT EXISTS vacancies integer NOT NULL DEFAULT 1 CHECK (vacancies >= 1),
  ADD COLUMN IF NOT EXISTS assigned_recruiter_id uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS scoring_weights jsonb,
  ADD COLUMN IF NOT EXISTS requirements_json jsonb,
  ADD COLUMN IF NOT EXISTS ai_screening_enabled boolean NOT NULL DEFAULT true;
CREATE INDEX IF NOT EXISTS idx_jobs_recruiter ON jobs(assigned_recruiter_id);

-- ---------- pipeline stages ----------
ALTER TYPE application_status ADD VALUE IF NOT EXISTS 'screening' AFTER 'new';
ALTER TYPE application_status ADD VALUE IF NOT EXISTS 'interviewed' AFTER 'interviewing';
ALTER TYPE application_status ADD VALUE IF NOT EXISTS 'on_hold' AFTER 'withdrawn';

ALTER TABLE applications
  ADD COLUMN IF NOT EXISTS assigned_recruiter_id uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high')),
  ADD COLUMN IF NOT EXISTS follow_up_at timestamptz,
  ADD COLUMN IF NOT EXISTS ai_status text NOT NULL DEFAULT 'pending' CHECK (ai_status IN ('pending','queued','processing','completed','failed','skipped')),
  ADD COLUMN IF NOT EXISTS ai_score numeric(5,2),
  ADD COLUMN IF NOT EXISTS ai_evaluation_id uuid,
  ADD COLUMN IF NOT EXISTS screening_decision text CHECK (screening_decision IN ('approved','hold','rejected')),
  ADD COLUMN IF NOT EXISTS screened_by uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS screened_at timestamptz;
CREATE INDEX IF NOT EXISTS idx_applications_recruiter ON applications(assigned_recruiter_id);
CREATE INDEX IF NOT EXISTS idx_applications_ai_status ON applications(ai_status);
CREATE INDEX IF NOT EXISTS idx_applications_ai_score ON applications(ai_score DESC NULLS LAST);

-- ---------- resume parsing + AI evaluation (original file untouched; results stored separately) ----------
CREATE TABLE IF NOT EXISTS resume_extractions (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  resume_id      uuid NOT NULL UNIQUE REFERENCES resumes(id) ON DELETE CASCADE,
  extractor      text NOT NULL,                 -- pdf-parse | mammoth | none
  raw_text       text NOT NULL DEFAULT '',
  structured     jsonb,                         -- name, contacts, skills[], experience[], education[], certifications[], projects[], tools[]
  structured_by  text,                          -- anthropic | heuristic
  status         text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','completed','failed')),
  error          text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER trg_resume_extractions_updated BEFORE UPDATE ON resume_extractions FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE IF NOT EXISTS ai_evaluations (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id  uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  resume_id       uuid REFERENCES resumes(id) ON DELETE SET NULL,
  job_id          uuid NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  provider        text NOT NULL,                -- anthropic | deterministic
  model           text,
  evaluation_version text NOT NULL,
  weights         jsonb NOT NULL,
  overall_score   numeric(5,2) NOT NULL,
  result          jsonb NOT NULL,               -- structured evaluation (see services/screening.ts)
  input_tokens    integer,
  output_tokens   integer,
  requested_by    uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ai_evaluations_application ON ai_evaluations(application_id, created_at DESC);
ALTER TABLE applications DROP CONSTRAINT IF EXISTS applications_ai_evaluation_fk;
ALTER TABLE applications ADD CONSTRAINT applications_ai_evaluation_fk FOREIGN KEY (ai_evaluation_id) REFERENCES ai_evaluations(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS screening_decisions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id  uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  decision        text NOT NULL CHECK (decision IN ('approved','hold','rejected')),
  reviewer_id     uuid NOT NULL REFERENCES admin_users(id) ON DELETE RESTRICT,
  reason          text,
  previous_status application_status,
  new_status      application_status NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_screening_decisions_app ON screening_decisions(application_id, created_at DESC);

-- ---------- background jobs (PostgreSQL-backed queue; SKIP LOCKED worker) ----------
CREATE TABLE IF NOT EXISTS background_jobs (
  id               bigserial PRIMARY KEY,
  type             text NOT NULL,
  payload          jsonb NOT NULL DEFAULT '{}',
  idempotency_key  text UNIQUE,
  status           text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','succeeded','failed','dead','cancelled')),
  attempts         integer NOT NULL DEFAULT 0,
  max_attempts     integer NOT NULL DEFAULT 5,
  run_at           timestamptz NOT NULL DEFAULT now(),
  locked_at        timestamptz,
  locked_by        text,
  last_error       text,
  result           jsonb,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_background_jobs_ready ON background_jobs(status, run_at) WHERE status IN ('queued','failed');
CREATE INDEX IF NOT EXISTS idx_background_jobs_type ON background_jobs(type, created_at DESC);
CREATE TRIGGER trg_background_jobs_updated BEFORE UPDATE ON background_jobs FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------- calendar connections (tokens encrypted at rest) ----------
CREATE TABLE IF NOT EXISTS calendar_connections (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_user_id     uuid NOT NULL UNIQUE REFERENCES admin_users(id) ON DELETE CASCADE,
  provider          text NOT NULL DEFAULT 'google',
  account_email     text,
  access_token_enc  text NOT NULL,
  refresh_token_enc text,
  token_expiry      timestamptz,
  scopes            text[] NOT NULL DEFAULT '{}',
  calendar_id       text NOT NULL DEFAULT 'primary',
  timezone          text NOT NULL DEFAULT 'Asia/Kolkata',
  working_hours     jsonb NOT NULL DEFAULT '{"days":[1,2,3,4,5],"start":"09:30","end":"18:00"}',
  status            text NOT NULL DEFAULT 'connected' CHECK (status IN ('connected','expired','revoked','error')),
  last_error        text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER trg_calendar_connections_updated BEFORE UPDATE ON calendar_connections FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE IF NOT EXISTS oauth_states (
  state         text PRIMARY KEY,
  admin_user_id uuid NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE,
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- ---------- interviews: rounds, interviewer, calendar sync ----------
ALTER TABLE interviews
  ADD COLUMN IF NOT EXISTS interviewer_id uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS round text NOT NULL DEFAULT 'initial_screening' CHECK (round IN ('initial_screening','technical','managerial','hr','final')),
  ADD COLUMN IF NOT EXISTS round_number integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS timezone text NOT NULL DEFAULT 'Asia/Kolkata',
  ADD COLUMN IF NOT EXISTS google_event_id text,
  ADD COLUMN IF NOT EXISTS meet_url text,
  ADD COLUMN IF NOT EXISTS calendar_status text NOT NULL DEFAULT 'none' CHECK (calendar_status IN ('none','pending','synced','failed','cancelled')),
  ADD COLUMN IF NOT EXISTS calendar_error text,
  ADD COLUMN IF NOT EXISTS sync_version integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS recommendation text;
CREATE INDEX IF NOT EXISTS idx_interviews_interviewer ON interviews(interviewer_id, scheduled_at);

-- ---------- notification templates + deliveries ----------
CREATE TABLE IF NOT EXISTS notification_templates (
  key         text PRIMARY KEY,
  name        text NOT NULL,
  subject     text NOT NULL,
  body_text   text NOT NULL,
  enabled     boolean NOT NULL DEFAULT true,
  updated_by  uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS notification_deliveries (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  template_key         text REFERENCES notification_templates(key) ON DELETE SET NULL,
  channel              text NOT NULL DEFAULT 'email',
  recipient            text NOT NULL,
  subject              text NOT NULL,
  body_text            text NOT NULL,
  status               text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sent','delivered','failed','skipped')),
  provider             text,
  provider_message_id  text,
  error                text,
  related_type         text,
  related_id           uuid,
  idempotency_key      text UNIQUE,
  attempts             integer NOT NULL DEFAULT 0,
  created_at           timestamptz NOT NULL DEFAULT now(),
  sent_at              timestamptz
);
CREATE INDEX IF NOT EXISTS idx_notification_deliveries_related ON notification_deliveries(related_type, related_id);
CREATE INDEX IF NOT EXISTS idx_notification_deliveries_time ON notification_deliveries(created_at DESC);

INSERT INTO notification_templates (key, name, subject, body_text) VALUES
('application_received', 'Candidate: application received', 'We received your application for {{job_title}}',
 'Dear {{candidate_name}},

Thank you for applying for the {{job_title}} role ({{job_location}}). Your application has been received and will be reviewed by our team.

Reference: {{application_id}}

Kind regards,
{{company_name}}'),
('candidate_shortlisted', 'Candidate: shortlisted', 'Update on your application for {{job_title}}',
 'Dear {{candidate_name}},

Good news — your application for {{job_title}} has been shortlisted. A consultant will contact you shortly about next steps.

Kind regards,
{{company_name}}'),
('candidate_rejected', 'Candidate: not progressing', 'Update on your application for {{job_title}}',
 'Dear {{candidate_name}},

Thank you for your interest in the {{job_title}} role. After careful review we will not be progressing your application on this occasion. We will keep your details on file for future opportunities.

Kind regards,
{{company_name}}'),
('candidate_on_hold', 'Candidate: on hold', 'Update on your application for {{job_title}}',
 'Dear {{candidate_name}},

Your application for {{job_title}} is currently on hold while the hiring team finalises its plans. We will be in touch as soon as there is an update.

Kind regards,
{{company_name}}'),
('interview_invitation', 'Candidate: interview invitation', 'Interview invitation — {{job_title}}',
 'Dear {{candidate_name}},

We would like to invite you to an interview for the {{job_title}} role.

Date and time: {{interview_datetime}} ({{timezone}})
Format: {{interview_mode}}
{{meet_line}}
Interviewer: {{interviewer_name}}

Instructions: {{instructions}}

If you need to reschedule or cancel, reply to this email as early as possible.

Kind regards,
{{company_name}}'),
('interview_rescheduled', 'Candidate: interview rescheduled', 'Your interview for {{job_title}} has been rescheduled',
 'Dear {{candidate_name}},

Your interview for {{job_title}} has moved to {{interview_datetime}} ({{timezone}}).
{{meet_line}}

Kind regards,
{{company_name}}'),
('interview_cancelled', 'Candidate: interview cancelled', 'Your interview for {{job_title}} has been cancelled',
 'Dear {{candidate_name}},

Your interview for {{job_title}} scheduled for {{interview_datetime}} has been cancelled. We will contact you about alternative arrangements.

Kind regards,
{{company_name}}'),
('interview_reminder', 'Candidate: interview reminder', 'Reminder: your interview for {{job_title}} is {{when_relative}}',
 'Dear {{candidate_name}},

This is a reminder that your interview for {{job_title}} is {{when_relative}}: {{interview_datetime}} ({{timezone}}).
{{meet_line}}

Kind regards,
{{company_name}}'),
('team_interview_scheduled', 'Team: interview scheduled', 'Interview scheduled: {{candidate_name}} — {{job_title}}',
 'Hi {{recipient_name}},

An interview has been scheduled.

Candidate: {{candidate_name}}
Role: {{job_title}}
When: {{interview_datetime}} ({{timezone}})
{{meet_line}}
Screening summary: {{screening_summary}}

Open in the admin portal: {{admin_link}}'),
('team_review_requested', 'Team: review requested', 'New application ready for review: {{candidate_name}} — {{job_title}}',
 'Hi {{recipient_name}},

{{candidate_name}} has applied for {{job_title}} and the resume screening is complete (match score {{ai_score}}).

Review it here: {{admin_link}}')
ON CONFLICT (key) DO NOTHING;
