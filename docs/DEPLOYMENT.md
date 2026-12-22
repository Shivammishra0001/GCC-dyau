# Deployment

## What changed
Until 30 Nov 2026 the site was a **static** DigitalOcean App Platform component. The admin portal needs a Node server and PostgreSQL, so the production shape is now:

```
GitHub main ──auto-deploy──▶ DigitalOcean App Platform
                               ├─ Web Service "web": node server-dist/index.js  (serves /api + dist/)
                               └─ Managed PostgreSQL (or external)  ◀── DATABASE_URL
                             Spaces bucket (private) ◀── RESUME_STORAGE_PROVIDER=s3   (or =db)
```
Any Node 22+ host works the same way (Render, Railway, Fly, a VM behind Nginx).

## Build and run
```bash
pnpm install --frozen-lockfile
pnpm build            # tsc -b && vite build && tsc -p tsconfig.server.json  → dist/ and server-dist/
pnpm admin:setup      # once, with ADMIN_EMAIL/ADMIN_PASSWORD set
pnpm start            # NODE_ENV=production node server-dist/index.js   (runs migrations, listens on $PORT)
```

## DigitalOcean App Platform (recommended)
1. **Database:** create a Managed PostgreSQL (dev tier is fine to start). Copy the connection string → `DATABASE_URL`; set `DATABASE_SSL=true`.
2. **Resumes:** either create a private Space and set the `s3` variables, or set `RESUME_STORAGE_PROVIDER=db` (simplest; files live in PostgreSQL). Do **not** use `local` on App Platform — the disk is ephemeral.
3. **Convert the component** from Static Site to **Web Service** (or add a new Web Service and delete the static one):
   - Build command: `pnpm install --frozen-lockfile && pnpm build`
   - Run command: `pnpm start`
   - HTTP port: `8080` (set `PORT=8080`)
   - Health check: `/api/health`
4. **Environment variables** (mark secrets as encrypted): `NODE_ENV=production`, `PORT=8080`, `TRUST_PROXY=true`, `PUBLIC_ORIGIN=https://<your-domain>`, `DATABASE_URL`, `DATABASE_SSL=true`, `SESSION_SECRET` (48+ random chars), `SESSION_TTL_HOURS=12`, `RESUME_STORAGE_PROVIDER` + provider keys, `RESUME_MAX_MB=5`, `JD_MAX_MB=10`, `EMAIL_PROVIDER` (+ `EMAIL_PROVIDER_API_KEY`, `EMAIL_FROM`). Provide `ADMIN_EMAIL`/`ADMIN_PASSWORD` only for the first deploy, run `pnpm admin:setup` from the console, then remove them.
5. Deploy. The server applies migrations on boot. Visit `/admin/login`.
6. **Domain & TLS:** Settings → Domains → add `www.dyau.ai`, point DNS CNAME at the App Platform target; TLS is automatic. Set `PUBLIC_ORIGIN` to the final origin (needed for CSRF origin checks and reset links) and enter the same URL in Admin → Content → Site settings → Production site URL.

## Self-hosted VM (alternative)
Node 22+, PostgreSQL 14+, a process manager (`pm2 start server-dist/index.js --name dyau`), Nginx reverse proxy with `proxy_set_header X-Forwarded-Proto $scheme` and `TRUST_PROXY=true`, TLS via Let's Encrypt, firewall allowing 80/443 only (PostgreSQL bound to localhost). `local` resume storage is acceptable here with a backed-up disk.

## Integration settings from the dashboard
Admin → Integrations configures AI, email, Google OAuth, storage and sourcing providers at runtime (dashboard > environment, encrypted in `integration_settings`, applied without a restart, replicas reload within 30 s). Set a dedicated `TOKEN_ENCRYPTION_KEY` before entering secrets there; set `INTEGRATION_SETTINGS=env` to lock a deployment to environment-only configuration. Details: `docs/INTEGRATIONS.md`.

## Recruitment automation settings
- The background worker runs inside the API process (`QUEUE_WORKER=true`). With several web replicas set it to `true` on exactly one (or run a dedicated instance with the same build and `QUEUE_WORKER=true`); the queue is safe with multiple workers, this only avoids duplicate polling.
- Model-based screening and JD extraction: `ANTHROPIC_API_KEY`, **or** `AI_BASE_URL` + `AI_MODEL` (+ `AI_API_KEY`) for Ollama / Hugging Face / any OpenAI-compatible server (`docs/AI_MODELS.md`). Without either the deterministic matcher is used and labelled as such.
- Google Calendar/Meet: create an OAuth 2.0 web client with the Calendar API enabled, authorised redirect URI `https://<origin>/api/admin/integrations/google/callback`, then set `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` and a 32-byte `TOKEN_ENCRYPTION_KEY`. Each interviewer connects from Admin → Integrations.
- `EMAIL_PROVIDER=resend` + `RESEND_API_KEY` + `EMAIL_FROM` for candidate/team emails; otherwise every message is logged as *skipped* under Communications.
- Reminder jobs are time-based; the API process must be running for them to fire (no external cron needed).

## Operations
| Task | How |
|---|---|
| Restart | redeploy (App Platform) / `pm2 restart dyau` |
| Rollback | redeploy the previous build in the App Platform console, or `git revert` + push. Migrations are additive; no down-migrations exist, so rolling back code is safe |
| Backups | DB: provider automated backups + `pg_dump` (see `docs/DATABASE_SETUP.md`); resumes: bucket versioning or included in DB dump when provider=`db` |
| Monitoring | add an uptime check on `/api/health`; App Platform alerts on failed deploys; consider Sentry for the API (not wired) |
| Logs | App Platform runtime logs (stdout). Email delivery in `none` mode prints reset links there |
| Secrets rotation | change `SESSION_SECRET` (logs everyone out) and DB/Spaces keys in the console; rotate the admin password from Settings |

## Security checklist before go-live
- [ ] Strong admin password (12+), `ADMIN_PASSWORD` removed from env after setup
- [ ] `PUBLIC_ORIGIN` set to the real origin; `TRUST_PROXY=true` behind the platform proxy
- [ ] `RESUME_STORAGE_PROVIDER` is `s3` (private bucket) or `db`, never `local`
- [ ] `DATABASE_SSL=true` for managed PostgreSQL
- [ ] Email provider configured so password reset and candidate emails work without console access
- [ ] `TOKEN_ENCRYPTION_KEY` set (encrypts Google tokens and dashboard-managed integration secrets); `QUEUE_WORKER` enabled on one instance
- [ ] Decide `INTEGRATION_SETTINGS` (`db` = administrators manage integrations in the dashboard, `env` = environment only)
- [ ] Privacy policy text published (Admin → Content, or `src/content/pages.ts`) matching real data handling
- [ ] Remove `public/touch CLAUDE.md` (internal notes file currently served publicly)
