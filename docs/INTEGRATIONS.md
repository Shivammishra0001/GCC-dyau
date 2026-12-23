# Integrations — dashboard-managed settings

Admin → **Integrations** lets super administrators and administrators configure every external service without touching the server environment: AI models (Ollama / Anthropic / OpenAI-compatible), email delivery (Resend), Google Calendar & Meet OAuth client, resume storage (local / PostgreSQL / S3-compatible), the licensed candidate feed and the partner-programme credentials used by Scraping. Design record: `docs/adr/ADR-002-admin-managed-integration-settings.md`.

## How it works
| Concern | Implementation |
|---|---|
| Catalogue | `server/services/integrations/registry.ts` — every field maps 1:1 onto a key of `server/config.ts`, so the dashboard and the environment share one validation schema (`configKeys` test guarantees it) |
| Precedence | **dashboard > environment > default**. The effective source of each value is shown as a tag on the field (`dashboard` / `environment` / `default`). Clearing a dashboard value falls back to the environment; it cannot blank an environment value (choose "Off"/"None" instead) |
| Storage | `integration_settings` (migration `0006`): every value encrypted with AES-256-GCM, key derived from `TOKEN_ENCRYPTION_KEY` (fallback `SESSION_SECRET`). Rows that no longer decrypt (key rotated) are ignored with a server log line, never applied |
| Secrets | write-only. `GET` returns `set: true/false` and the source, never the value. An empty secret field on save keeps the stored secret; **Clear** removes the dashboard value |
| Live apply | `SettingsManager.apply` validates the merged set with `loadConfig` (same zod schema, same cross-field rules such as s3 requiring bucket + keys) and writes it into the shared `ctx.config` in place → routes, the queue worker, Scraping connectors and the Google OAuth client use the new values immediately. The storage client is rebuilt when a storage key changes |
| Other processes | `integration_settings_meta.version` is bumped on every write; each API / worker process polls it every 30 s (`SettingsManager.watch`) and reloads. Nothing needs a restart except the worker's lock window derived from `AI_TIMEOUT_MS` |
| Lock | `INTEGRATION_SETTINGS=env` makes the environment authoritative: stored values are ignored, the page is read-only and writes answer 409 |
| Checks ("sync") | each integration has a real connection check (`integration_status` keeps the last result): Ollama `/api/tags` with per-role model presence (chat / embedding / light, with the exact `ollama pull` command when missing); Anthropic `/v1/models`; OpenAI-compatible `/models`; Resend `/domains` (key + sender-domain verification); Google token endpoint (`invalid_client` vs `invalid_grant`, no user login needed) + number of connected interviewer calendars; storage write-probe / blob table / `HeadBucket`; sourcing providers reuse the Scraping connector checks. "Connected" is never shown without a successful call |
| Actions | **Save & sync** (validate → persist → apply → check), **Test connection**, **Reset to environment**, **Sync all**, **Send test email to me** (a real message through the provider to the signed-in admin; failure is reported with the provider's answer) |
| Audit | `activity_logs`: `integrations.settings_updated` / `settings_reset` (key names only, never values), `integrations.checked`, `integrations.synced`, `integrations.test_email`; each card shows who changed it last and when |
| RBAC | read status: every role (`applications.view`); change / test / sync / reset: `integrations.manage` (super_admin, admin). Per-user Google calendar connection keeps its existing `interviews.feedback` rule |

## API
See `docs/API_DOCUMENTATION.md` → "Integrations".

## Operations
- Production: set a dedicated 32-byte `TOKEN_ENCRYPTION_KEY` before entering secrets in the dashboard; rotating it (or `SESSION_SECRET` when no dedicated key exists) invalidates stored settings — re-enter them.
- Back up `integration_settings` with the database; it holds encrypted credentials.
- To freeze a deployment to infrastructure-managed configuration, set `INTEGRATION_SETTINGS=env`.
- Dev: `pnpm test` covers precedence, validation, encryption, lock mode, version reload and every check with fake providers; `pnpm test:e2e` configures a local fake licensed feed from the API and verifies that Scraping sees it without a restart.


## Google Drive (Talent Data Bank storage, 23 Dec 2026)
Card **Google Drive** on the Integrations page (fields `GOOGLE_DRIVE_FOLDER_ID`, `GOOGLE_SHARED_DRIVE_ID`; reuses `GOOGLE_CLIENT_ID/SECRET`). Status is `not_configured` until the OAuth client exists, `authorization_required` until an administrator connects, `connected` only after a live `about` round-trip. Actions: connect (minimum scope `drive.file` + `userinfo.email`; optional extended `drive` for imports from arbitrary folders), check now, retry uploads, reconcile, reconnect, disconnect (revokes the token). Redirect URI: `<PUBLIC_ORIGIN>/api/admin/integrations/drive/callback` — add it to the Google OAuth client and enable the **Google Drive API** in the same project. Not verified against Google in this environment (no client available); the REST layer is unit-tested against a fake Drive server.
