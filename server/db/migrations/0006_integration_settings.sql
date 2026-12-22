-- Admin-managed integration settings (dashboard → Integrations).
-- Values are stored encrypted (AES-256-GCM, key derived from TOKEN_ENCRYPTION_KEY or SESSION_SECRET) and are
-- never returned to the browser; the API only reports whether a secret is set and where the effective value comes from.
-- Precedence: dashboard value > server environment > built-in default (unless INTEGRATION_SETTINGS=env locks the dashboard).

CREATE TABLE IF NOT EXISTS integration_settings (
  key         text PRIMARY KEY,
  value_enc   text NOT NULL,
  is_secret   boolean NOT NULL DEFAULT false,
  updated_by  uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- Single row; bumped on every write so other API/worker processes reload without a restart.
CREATE TABLE IF NOT EXISTS integration_settings_meta (
  id          smallint PRIMARY KEY CHECK (id = 1),
  version     bigint NOT NULL DEFAULT 0,
  updated_at  timestamptz NOT NULL DEFAULT now()
);
INSERT INTO integration_settings_meta (id, version) VALUES (1, 0) ON CONFLICT (id) DO NOTHING;

-- Result of the last connection check / sync per integration (what the dashboard shows as status).
CREATE TABLE IF NOT EXISTS integration_status (
  integration text PRIMARY KEY,
  status      text NOT NULL CHECK (status IN ('connected','not_configured','error','authorization_required','not_supported')),
  detail      text,
  checks      jsonb NOT NULL DEFAULT '[]',
  checked_at  timestamptz NOT NULL DEFAULT now(),
  checked_by  uuid REFERENCES admin_users(id) ON DELETE SET NULL
);
