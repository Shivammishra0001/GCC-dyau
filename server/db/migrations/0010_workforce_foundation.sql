-- Workforce 360 foundation (Phase 1): additional roles per user, GCC legal entities and user scopes, feature flags.
-- Additive only. admin_users.role stays the primary role; user_roles holds every held role (primary included).

ALTER TABLE admin_users DROP CONSTRAINT IF EXISTS admin_users_role_check;
ALTER TABLE admin_users ADD CONSTRAINT admin_users_role_check CHECK (role IN (
  'super_admin','admin','recruiter','interviewer','viewer',
  'hr_manager','operations_manager','project_manager','finance_manager','finance_executive','employee','client'));

CREATE TABLE IF NOT EXISTS user_roles (
  user_id     uuid NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE,
  role        text NOT NULL CHECK (role IN (
    'super_admin','admin','recruiter','interviewer','viewer',
    'hr_manager','operations_manager','project_manager','finance_manager','finance_executive','employee','client')),
  granted_by  uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  granted_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, role)
);
INSERT INTO user_roles (user_id, role) SELECT id, role FROM admin_users ON CONFLICT DO NOTHING;

-- GCC's own contracting / employing entities (e.g. Dyau India Pvt Ltd, Dyau FZ-LLC). Clients get their own table in Phase 3.
CREATE TABLE IF NOT EXISTS legal_entities (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        text NOT NULL UNIQUE,                 -- short stable code used in document numbers, e.g. DY-IN
  name        text NOT NULL,
  country     text NOT NULL,                        -- ISO 3166-1 alpha-2
  state       text,
  city        text,
  address     text,
  tax_id      text,                                 -- GSTIN / TRN / VAT number as applicable
  registration_no text,
  currency    text NOT NULL,                        -- ISO 4217 functional currency
  timezone    text NOT NULL DEFAULT 'Asia/Kolkata',
  is_active   boolean NOT NULL DEFAULT true,
  created_by  uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- A user with rows here sees only those entities' records (employees, projects, payroll, invoices). No rows = unrestricted.
CREATE TABLE IF NOT EXISTS user_entity_scopes (
  user_id         uuid NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE,
  legal_entity_id uuid NOT NULL REFERENCES legal_entities(id) ON DELETE CASCADE,
  granted_by      uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  granted_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, legal_entity_id)
);

-- Module switches. New modules ship disabled; the owner enables them from Settings → Modules.
CREATE TABLE IF NOT EXISTS feature_flags (
  key         text PRIMARY KEY,
  enabled     boolean NOT NULL DEFAULT false,
  description text NOT NULL DEFAULT '',
  updated_by  uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  updated_at  timestamptz NOT NULL DEFAULT now()
);
INSERT INTO feature_flags (key, enabled, description) VALUES
  ('hr_workspace',      true,  'HR & recruiter workspace (overview, my candidates, organisation)'),
  ('attribution',       false, 'Candidate ownership and placement credit'),
  ('clients',           false, 'Client, contract, rate card and purchase order management'),
  ('projects',          false, 'Projects and employee assignments'),
  ('onboarding',        false, 'Candidate-to-employee onboarding'),
  ('employee_portal',   false, 'Employee self-service portal'),
  ('attendance',        false, 'Attendance management'),
  ('leave',             false, 'Leave management'),
  ('timesheets',        false, 'Project timesheets and approvals'),
  ('payroll',           false, 'Payroll runs and payslips'),
  ('invoicing',         false, 'Client invoicing and month-end automation'),
  ('incentives',        false, 'Recruiter performance and incentives'),
  ('client_portal',     false, 'Client portal'),
  ('finance_workspace', false, 'Finance and accounts workspace'),
  ('analytics_ai',      false, 'Management analytics and AI assistance')
ON CONFLICT (key) DO NOTHING;
