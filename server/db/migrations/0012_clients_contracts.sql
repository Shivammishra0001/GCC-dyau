-- Workforce 360 Phase 3: clients (with regional entities and contacts), contracts (MSA / SOW / amendments) with
-- effective-dated rate cards, purchase orders, project master records, commercial reminders. Additive only.
-- Money is stored as integer minor units next to an ISO-4217 currency (BUSINESS_RULES "money"); never as floats.

CREATE SEQUENCE IF NOT EXISTS client_reference_seq START 1;
CREATE TABLE IF NOT EXISTS clients (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference            text NOT NULL UNIQUE DEFAULT 'GCC-CLI-' || lpad(nextval('client_reference_seq')::text, 6, '0'),
  name                 text NOT NULL,
  corporate_group      text,
  industry             text,
  region               text,                                   -- e.g. GCC, India, Europe
  country              text,                                   -- ISO-2
  state                text,
  city                 text,
  billing_address      text,
  website              text,
  tax_id               text,
  registration_no      text,
  payment_terms_days   integer NOT NULL DEFAULT 30 CHECK (payment_terms_days BETWEEN 0 AND 365),
  currency             char(3) NOT NULL DEFAULT 'INR',
  status               text NOT NULL DEFAULT 'active' CHECK (status IN ('prospect','active','on_hold','inactive')),
  owner_id             uuid REFERENCES admin_users(id) ON DELETE SET NULL,   -- account manager
  employer_enquiry_id  uuid REFERENCES employer_enquiries(id) ON DELETE SET NULL,
  notes                text,
  created_by           uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_clients_name_lower ON clients (lower(name));
CREATE INDEX IF NOT EXISTS idx_clients_status ON clients (status);

-- a client's own legal / regional entities (the party named on a contract or invoice)
CREATE TABLE IF NOT EXISTS client_entities (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id        uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  name             text NOT NULL,
  country          text,
  state            text,
  city             text,
  address          text,
  tax_id           text,
  registration_no  text,
  currency         char(3),
  is_billing_default boolean NOT NULL DEFAULT false,
  is_active        boolean NOT NULL DEFAULT true,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_client_entities_client ON client_entities (client_id);

CREATE TABLE IF NOT EXISTS client_contacts (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id        uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  client_entity_id uuid REFERENCES client_entities(id) ON DELETE SET NULL,
  name             text NOT NULL,
  title            text,
  email            text,
  phone            text,
  roles            text[] NOT NULL DEFAULT '{}',               -- authorized | billing | hiring_manager | timesheet_approver | executive
  is_primary       boolean NOT NULL DEFAULT false,
  is_active        boolean NOT NULL DEFAULT true,
  portal_user_id   uuid REFERENCES admin_users(id) ON DELETE SET NULL,  -- linked in Phase 9 (client portal)
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_client_contacts_client ON client_contacts (client_id);

-- contracts: MSA at the top, SOWs under it, amendments under either. Terms are versioned by rows, never edited in place
-- once active (an amendment is a new row with its own effective dates).
CREATE SEQUENCE IF NOT EXISTS contract_reference_seq START 1;
CREATE TABLE IF NOT EXISTS contracts (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference             text NOT NULL UNIQUE DEFAULT 'GCC-CON-' || lpad(nextval('contract_reference_seq')::text, 6, '0'),
  client_id             uuid NOT NULL REFERENCES clients(id) ON DELETE RESTRICT,
  client_entity_id      uuid REFERENCES client_entities(id) ON DELETE SET NULL,
  legal_entity_id       uuid NOT NULL REFERENCES legal_entities(id) ON DELETE RESTRICT,   -- GCC contracting entity (scope anchor)
  parent_id             uuid REFERENCES contracts(id) ON DELETE SET NULL,
  kind                  text NOT NULL CHECK (kind IN ('msa','sow','amendment','nda','other')),
  title                 text NOT NULL,
  external_reference    text,                                   -- client's own contract / SOW number
  status                text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','active','expired','terminated','renewed')),
  engagement_type       text CHECK (engagement_type IN ('permanent','contract_staffing','staff_augmentation','hourly','daily','fixed_monthly','managed_services','milestone')),
  start_date            date,
  end_date              date,
  auto_renew            boolean NOT NULL DEFAULT false,
  renewal_notice_days   integer NOT NULL DEFAULT 60 CHECK (renewal_notice_days BETWEEN 0 AND 365),
  currency              char(3) NOT NULL,
  payment_terms_days    integer CHECK (payment_terms_days BETWEEN 0 AND 365),
  billing_cycle         text CHECK (billing_cycle IN ('weekly','fortnightly','monthly','milestone','on_placement')),
  timesheet_required    boolean NOT NULL DEFAULT true,
  leave_billable        boolean NOT NULL DEFAULT false,
  overtime_policy       text,
  placement_fee_percent numeric(5,2) CHECK (placement_fee_percent IS NULL OR placement_fee_percent BETWEEN 0 AND 100),
  placement_fee_minor   bigint CHECK (placement_fee_minor IS NULL OR placement_fee_minor >= 0),
  guarantee_days        integer CHECK (guarantee_days IS NULL OR guarantee_days BETWEEN 0 AND 730),
  commercial_terms      text,
  notes                 text,
  document_name         text,                                   -- signed copy (Drive/local) attached in a later phase
  document_storage_key  text,
  created_by            uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  CHECK (end_date IS NULL OR start_date IS NULL OR end_date >= start_date)
);
CREATE INDEX IF NOT EXISTS idx_contracts_client ON contracts (client_id, status);
CREATE INDEX IF NOT EXISTS idx_contracts_entity ON contracts (legal_entity_id);
CREATE INDEX IF NOT EXISTS idx_contracts_end ON contracts (end_date) WHERE status = 'active';

-- rate cards are effective-dated: a new card closes the previous one (effective_to) instead of changing its lines
CREATE TABLE IF NOT EXISTS rate_cards (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contract_id    uuid NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
  name           text NOT NULL,
  version        integer NOT NULL,
  effective_from date NOT NULL,
  effective_to   date,
  currency       char(3) NOT NULL,
  status         text NOT NULL DEFAULT 'active' CHECK (status IN ('draft','active','superseded')),
  notes          text,
  created_by     uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (contract_id, version),
  CHECK (effective_to IS NULL OR effective_to >= effective_from)
);
CREATE TABLE IF NOT EXISTS rate_card_lines (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rate_card_id        uuid NOT NULL REFERENCES rate_cards(id) ON DELETE CASCADE,
  role_title          text NOT NULL,
  level               text,
  location            text,
  unit                text NOT NULL CHECK (unit IN ('hour','day','month','milestone','placement')),
  bill_rate_minor     bigint NOT NULL CHECK (bill_rate_minor >= 0),
  cost_rate_minor     bigint CHECK (cost_rate_minor IS NULL OR cost_rate_minor >= 0),   -- internal pay reference; never shown to clients
  overtime_multiplier numeric(4,2) CHECK (overtime_multiplier IS NULL OR overtime_multiplier BETWEEN 1 AND 5),
  notes               text,
  position            integer NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_rate_card_lines_card ON rate_card_lines (rate_card_id, position);

CREATE TABLE IF NOT EXISTS purchase_orders (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id               uuid NOT NULL REFERENCES clients(id) ON DELETE RESTRICT,
  contract_id             uuid REFERENCES contracts(id) ON DELETE SET NULL,
  po_number               text NOT NULL,
  amount_minor            bigint NOT NULL CHECK (amount_minor >= 0),
  consumed_minor          bigint NOT NULL DEFAULT 0 CHECK (consumed_minor >= 0),   -- maintained by invoicing (Phase 7)
  currency                char(3) NOT NULL,
  start_date              date,
  end_date                date,
  status                  text NOT NULL DEFAULT 'open' CHECK (status IN ('open','exhausted','closed','cancelled')),
  alert_threshold_percent integer NOT NULL DEFAULT 80 CHECK (alert_threshold_percent BETWEEN 1 AND 100),
  notes                   text,
  created_by              uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  UNIQUE (client_id, po_number)
);
CREATE INDEX IF NOT EXISTS idx_purchase_orders_contract ON purchase_orders (contract_id);

CREATE SEQUENCE IF NOT EXISTS project_reference_seq START 1;
CREATE TABLE IF NOT EXISTS projects (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference          text NOT NULL UNIQUE DEFAULT 'GCC-PRJ-' || lpad(nextval('project_reference_seq')::text, 6, '0'),
  name               text NOT NULL,
  client_id          uuid NOT NULL REFERENCES clients(id) ON DELETE RESTRICT,
  client_entity_id   uuid REFERENCES client_entities(id) ON DELETE SET NULL,
  legal_entity_id    uuid NOT NULL REFERENCES legal_entities(id) ON DELETE RESTRICT,   -- GCC contracting / employing entity
  contract_id        uuid REFERENCES contracts(id) ON DELETE SET NULL,
  purchase_order_id  uuid REFERENCES purchase_orders(id) ON DELETE SET NULL,
  project_manager_id uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  region             text,
  country            text,
  state              text,
  city               text,
  work_location      text,
  work_mode          text CHECK (work_mode IN ('on_site','remote','hybrid')),
  engagement_type    text NOT NULL CHECK (engagement_type IN ('permanent','contract_staffing','staff_augmentation','hourly','daily','fixed_monthly','managed_services','milestone')),
  currency           char(3) NOT NULL,
  holiday_calendar   text,                                      -- calendar code; the calendar table arrives in Phase 5
  start_date         date,
  end_date           date,
  status             text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','active','on_hold','completed','cancelled')),
  notes              text,
  created_by         uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CHECK (end_date IS NULL OR start_date IS NULL OR end_date >= start_date)
);
CREATE INDEX IF NOT EXISTS idx_projects_client ON projects (client_id, status);
CREATE INDEX IF NOT EXISTS idx_projects_entity ON projects (legal_entity_id);

-- requirements (jobs) can belong to a client and a project
ALTER TABLE jobs
  ADD COLUMN IF NOT EXISTS client_id  uuid REFERENCES clients(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS project_id uuid REFERENCES projects(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_jobs_client ON jobs (client_id) WHERE client_id IS NOT NULL;

-- one reminder per entity and milestone (e.g. contract X, 60 days before end): makes the daily job idempotent
CREATE TABLE IF NOT EXISTS commercial_reminders (
  entity_type text NOT NULL,                                     -- contract | purchase_order | project
  entity_id   uuid NOT NULL,
  milestone   text NOT NULL,                                     -- expiring_60 | expiring_30 | expiring_7 | expired | po_threshold
  sent_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (entity_type, entity_id, milestone)
);
