-- DYAU admin portal — initial schema. Idempotent where practical; applied once by server/db/migrate.ts.
CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE OR REPLACE FUNCTION set_updated_at() RETURNS trigger AS $$
BEGIN NEW.updated_at = now(); RETURN NEW; END;
$$ LANGUAGE plpgsql;

-- ---------- admin ----------
CREATE TABLE admin_users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         citext UNIQUE NOT NULL,
  password_hash text NOT NULL,
  name          text NOT NULL DEFAULT 'Administrator',
  role          text NOT NULL DEFAULT 'super_admin' CHECK (role = 'super_admin'),
  is_active     boolean NOT NULL DEFAULT true,
  last_login_at timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER trg_admin_users_updated BEFORE UPDATE ON admin_users FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE password_reset_tokens (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_user_id uuid NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE,
  token_hash    text NOT NULL UNIQUE,
  expires_at    timestamptz NOT NULL,
  used_at       timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_password_reset_admin ON password_reset_tokens(admin_user_id);

-- server-side sessions (connect-pg-simple layout)
CREATE TABLE admin_sessions (
  sid    varchar NOT NULL PRIMARY KEY,
  sess   json NOT NULL,
  expire timestamp(6) NOT NULL
);
CREATE INDEX idx_admin_sessions_expire ON admin_sessions(expire);

CREATE TABLE login_attempts (
  id         bigserial PRIMARY KEY,
  email      citext NOT NULL,
  ip         inet,
  success    boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_login_attempts_email_time ON login_attempts(email, created_at DESC);

-- ---------- jobs ----------
CREATE TYPE job_status AS ENUM ('draft', 'published', 'paused', 'closed', 'archived');
CREATE TYPE employment_type AS ENUM ('permanent', 'contract', 'interim', 'executive');

CREATE TABLE jobs (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug             text UNIQUE NOT NULL,
  title            text NOT NULL,
  location         text NOT NULL,
  country          text NOT NULL,
  category         text,
  employment_type  employment_type NOT NULL DEFAULT 'permanent',
  salary_range     text,
  summary          text,
  description      text NOT NULL DEFAULT '',
  status           job_status NOT NULL DEFAULT 'draft',
  published_at     timestamptz,
  closes_at        timestamptz,
  created_by       uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_jobs_status_published ON jobs(status, published_at DESC);
CREATE INDEX idx_jobs_country ON jobs(country);
CREATE TRIGGER trg_jobs_updated BEFORE UPDATE ON jobs FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------- candidates / applications ----------
CREATE TABLE candidates (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email       citext UNIQUE NOT NULL,
  full_name   text NOT NULL,
  phone       text,
  location    text,
  headline    text,
  skills      text[] NOT NULL DEFAULT '{}',
  experience  text,
  linkedin    text,
  source      text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_candidates_name ON candidates(lower(full_name));
CREATE TRIGGER trg_candidates_updated BEFORE UPDATE ON candidates FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TYPE application_status AS ENUM ('new', 'reviewing', 'shortlisted', 'interviewing', 'offered', 'hired', 'rejected', 'withdrawn');

CREATE TABLE applications (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id         uuid NOT NULL REFERENCES jobs(id) ON DELETE RESTRICT,
  candidate_id   uuid NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
  status         application_status NOT NULL DEFAULT 'new',
  cover_message  text,
  source         text,
  submitted_at   timestamptz NOT NULL DEFAULT now(),
  status_changed_at timestamptz NOT NULL DEFAULT now(),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (job_id, candidate_id)
);
CREATE INDEX idx_applications_job ON applications(job_id);
CREATE INDEX idx_applications_candidate ON applications(candidate_id);
CREATE INDEX idx_applications_status ON applications(status, submitted_at DESC);
CREATE TRIGGER trg_applications_updated BEFORE UPDATE ON applications FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE application_status_history (
  id             bigserial PRIMARY KEY,
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  from_status    application_status,
  to_status      application_status NOT NULL,
  changed_by     uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  note           text,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_app_status_hist ON application_status_history(application_id, created_at DESC);

CREATE TABLE application_notes (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  author_id      uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  body           text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_application_notes_app ON application_notes(application_id, created_at DESC);

-- ---------- resumes ----------
CREATE TYPE resume_storage AS ENUM ('local', 'db', 's3');
CREATE TABLE resumes (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  candidate_id      uuid NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
  application_id    uuid REFERENCES applications(id) ON DELETE SET NULL,
  original_filename text NOT NULL,
  storage_provider  resume_storage NOT NULL,
  storage_key       text NOT NULL UNIQUE,
  mime_type         text NOT NULL,
  size_bytes        integer NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 10485760),
  sha256            char(64) NOT NULL,
  scan_status       text NOT NULL DEFAULT 'not_scanned',
  uploaded_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_resumes_candidate ON resumes(candidate_id);
CREATE INDEX idx_resumes_application ON resumes(application_id);

-- optional BYTEA storage (RESUME_STORAGE_PROVIDER=db)
CREATE TABLE resume_blobs (
  resume_id uuid PRIMARY KEY REFERENCES resumes(id) ON DELETE CASCADE,
  data      bytea NOT NULL
);

-- ---------- interviews ----------
CREATE TYPE interview_status AS ENUM ('scheduled', 'completed', 'cancelled', 'no_show');
CREATE TABLE interviews (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  scheduled_at   timestamptz NOT NULL,
  duration_min   integer NOT NULL DEFAULT 45 CHECK (duration_min BETWEEN 5 AND 480),
  mode           text NOT NULL DEFAULT 'video',
  location       text,
  interviewer    text,
  status         interview_status NOT NULL DEFAULT 'scheduled',
  notes          text,
  created_by     uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_interviews_time ON interviews(scheduled_at);
CREATE INDEX idx_interviews_application ON interviews(application_id);
CREATE TRIGGER trg_interviews_updated BEFORE UPDATE ON interviews FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE interview_feedback (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  interview_id uuid NOT NULL REFERENCES interviews(id) ON DELETE CASCADE,
  author_id    uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  rating       smallint CHECK (rating BETWEEN 1 AND 5),
  recommendation text,
  body         text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_interview_feedback ON interview_feedback(interview_id);

-- ---------- enquiries ----------
CREATE TYPE enquiry_status AS ENUM ('new', 'in_progress', 'closed');
CREATE TABLE contact_enquiries (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  audience   text NOT NULL CHECK (audience IN ('candidate', 'employer')),
  full_name  text NOT NULL,
  email      citext NOT NULL,
  message    text NOT NULL,
  context    text,
  resume_id  uuid REFERENCES resumes(id) ON DELETE SET NULL,
  status     enquiry_status NOT NULL DEFAULT 'new',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_contact_enquiries_status ON contact_enquiries(status, created_at DESC);
CREATE TRIGGER trg_contact_enquiries_updated BEFORE UPDATE ON contact_enquiries FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE employer_enquiries (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name       text NOT NULL,
  company    text NOT NULL,
  email      citext NOT NULL,
  phone      text,
  location   text,
  roles      text NOT NULL,
  details    text,
  status     enquiry_status NOT NULL DEFAULT 'new',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_employer_enquiries_status ON employer_enquiries(status, created_at DESC);
CREATE TRIGGER trg_employer_enquiries_updated BEFORE UPDATE ON employer_enquiries FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE newsletter_subscribers (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email      citext UNIQUE NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  unsubscribed_at timestamptz
);

-- ---------- website content ----------
CREATE TABLE website_content (
  key        text PRIMARY KEY,
  value      jsonb NOT NULL,
  updated_by uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TYPE publish_status AS ENUM ('draft', 'published', 'archived');

CREATE TABLE testimonials (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  quote       text NOT NULL,
  author      text NOT NULL,
  role        text,
  company     text,
  status      publish_status NOT NULL DEFAULT 'draft',
  sort_order  integer NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER trg_testimonials_updated BEFORE UPDATE ON testimonials FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE case_studies (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug        text UNIQUE NOT NULL,
  title       text NOT NULL,
  summary     text NOT NULL,
  body        text NOT NULL DEFAULT '',
  sector      text,
  status      publish_status NOT NULL DEFAULT 'draft',
  published_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER trg_case_studies_updated BEFORE UPDATE ON case_studies FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE articles (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug        text UNIQUE NOT NULL,
  title       text NOT NULL,
  summary     text NOT NULL,
  body        text NOT NULL DEFAULT '',
  author      text,
  status      publish_status NOT NULL DEFAULT 'draft',
  published_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_articles_published ON articles(status, published_at DESC);
CREATE TRIGGER trg_articles_updated BEFORE UPDATE ON articles FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------- notifications / activity / analytics ----------
CREATE TABLE notifications (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  type       text NOT NULL,
  title      text NOT NULL,
  body       text,
  link       text,
  read_at    timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_notifications_unread ON notifications(read_at, created_at DESC);

CREATE TABLE activity_logs (
  id          bigserial PRIMARY KEY,
  actor_type  text NOT NULL CHECK (actor_type IN ('admin', 'candidate', 'system', 'visitor')),
  actor_id    uuid,
  action      text NOT NULL,
  entity_type text,
  entity_id   uuid,
  details     jsonb,
  ip          inet,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_activity_logs_time ON activity_logs(created_at DESC);
CREATE INDEX idx_activity_logs_entity ON activity_logs(entity_type, entity_id);

-- privacy-conscious analytics: anonymous visitor id only, no PII
CREATE TABLE website_events (
  id          bigserial PRIMARY KEY,
  event       text NOT NULL,
  path        text NOT NULL,
  referrer_host text,
  visitor_id  char(32),
  session_id  char(32),
  device      text CHECK (device IN ('desktop', 'mobile', 'tablet', 'bot', 'unknown')),
  country     char(2),
  job_id      uuid,
  meta        jsonb,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_website_events_time ON website_events(created_at DESC);
CREATE INDEX idx_website_events_event_time ON website_events(event, created_at DESC);
CREATE INDEX idx_website_events_visitor ON website_events(visitor_id, created_at);
