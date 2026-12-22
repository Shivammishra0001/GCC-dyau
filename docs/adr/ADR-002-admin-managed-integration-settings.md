# ADR-002: Admin-managed integration settings

**Status:** Accepted
**Date:** 2 December 2026
**Deciders:** product owner (Dyau), lead engineer

## Context
Every integration (AI backend, email, Google OAuth client, resume storage, sourcing providers) was configured only through server environment variables, so each change needed a redeploy and someone with host access. The owner asked for an "industrial" integrations page: configure and sync everything from the admin dashboard. Constraints: secrets must never reach the browser, must be encrypted at rest, the existing `Config` object is passed by reference into every service and the background worker, the project runs on DigitalOcean App Platform with possibly several replicas, and the brief forbids faking connection success.

## Decision
Keep `server/config.ts` as the single schema and add a thin **SettingsManager** layer: dashboard values are stored encrypted in PostgreSQL, merged over the environment, validated with the same zod schema, and written into the shared `ctx.config` object in place. A version counter lets other processes reload. A registry (`integrations/registry.ts`) declares the editable fields per integration and a real connection check. `INTEGRATION_SETTINGS=env` locks a deployment to environment-only.

## Options considered

### A. Keep environment variables only (status quo)
| Dimension | Assessment |
|---|---|
| Complexity | Low |
| Cost | Every change = redeploy; needs host access |
| Scalability | Fine |
| Team familiarity | High |
**Cons:** does not meet the requirement; no connection diagnostics in the product.

### B. Database settings merged over the environment through the existing `Config` (chosen)
| Dimension | Assessment |
|---|---|
| Complexity | Medium: one service, one registry, two tables |
| Cost | No new infrastructure; AES-GCM with the existing key derivation |
| Scalability | Version polling (30 s) across replicas; no message bus needed |
| Team familiarity | High: same zod schema, same `ctx` wiring |
**Pros:** zero changes to consumers (they keep reading `config.X`); environment stays as the safe fallback and as a lock for regulated deployments; validation and cross-field rules are reused. **Cons:** in-place mutation of `ctx.config` is implicit — documented on `AppContext`; keys read once at startup (worker lock TTL, `PORT`) are flagged `restart`.

### C. External secret manager (Vault / DO secrets API) driven from the dashboard
| Dimension | Assessment |
|---|---|
| Complexity | High |
| Cost | New dependency, provider-specific APIs, IAM |
| Scalability | Excellent |
| Team familiarity | Low |
**Cons:** out of proportion for one application with a single database; can be layered later behind the same `SettingsStore` interface.

## Trade-off analysis
Precedence *dashboard > environment* (not the reverse) because an operator who opens the page expects what they typed to take effect; the `env` lock exists for the opposite policy. Encrypting every value (not only secrets) keeps one code path. Checks run on save and on demand, never on a timer, so the page never issues background calls to third parties without an administrator's action.

## Consequences
- Easier: enabling Resend, Ollama, S3 or a licensed feed takes a form and a check; Scraping sources become usable without a restart.
- Harder: configuration drift between dashboard and environment is possible — the per-field source tag and "Reset to environment" make it visible and reversible.
- Revisit: when replicas exceed a handful or sub-second propagation is needed, replace polling with `LISTEN/NOTIFY`; when secrets must leave the application database, implement `SettingsStore` against a vault.

## Action items
1. [x] Migration `0006_integration_settings.sql`, `SettingsManager`, registry with live checks
2. [x] Routes, RBAC, audit entries, Integrations page
3. [x] Unit, e2e and browser tests; docs
4. [ ] Production: set `TOKEN_ENCRYPTION_KEY` before entering secrets
