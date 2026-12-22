# Admin Portal Setup

## Provisioning the administrator (no public registration exists)
```bash
# 1. put the values in .env (never commit it)
ADMIN_EMAIL=you@yourdomain
ADMIN_PASSWORD=<at least 8 chars; 12+ strongly recommended>
# 2. create or update the account (hashes with bcrypt cost 12, runs migrations first)
pnpm admin:setup
# or without touching .env:
pnpm admin:setup --email you@yourdomain --password '…' --name 'Your Name'
# or supply a pre-computed bcrypt hash instead of a password:
ADMIN_PASSWORD_HASH='$2a$12$…' pnpm admin:setup
```
Re-running with the same email rotates the password. Remove `ADMIN_PASSWORD` from the environment after provisioning in production. The current local administrator is `contact@dyau.ai` (provisioned 30 Nov 2026 from `.env`); its password is the value of `ADMIN_PASSWORD` in the gitignored `.env` (the owner chose to keep a short memorable password on 22 Dec 2026). Set a strong one on launch, then remove the variable from the production environment.

## Signing in
- Link: **Admin Login** in the website footer (and at the bottom of the mobile menu) → `/admin/login`.
- Direct URL: `https://<site>/admin/login`. Admin pages are `noindex`.
- Forgot password: `/admin/forgot-password` emails a 30-minute single-use link when `EMAIL_PROVIDER=resend` is configured; with `EMAIL_PROVIDER=none` the link is printed to the server log instead (use it from the console, or run `pnpm admin:setup` to reset).

## How authentication works
| Control | Implementation |
|---|---|
| Password hashing | bcrypt, cost 12 (`server/services/auth.ts`) |
| Sessions | server-side in PostgreSQL (`admin_sessions`), `express-session` + `connect-pg-simple`; cookie `dy_admin` is HttpOnly, SameSite=Lax, Secure in production, path `/api/admin`, 12 h rolling expiry (`SESSION_TTL_HOURS`) |
| Session fixation | session id regenerated on login |
| Login rate limiting | 10 attempts / 15 min per IP (`express-rate-limit`) **and** lockout after 5 failed attempts per email in 15 min (`login_attempts`) |
| CSRF | every state-changing `/api/admin` request must carry `X-Requested-With: fetch` and an Origin/Referer matching the site (`csrfGuard`); cookies are SameSite=Lax |
| Logout | destroys the server session and clears the cookie |
| Browser state | nothing auth-related is stored in localStorage; the SPA asks `/api/admin/auth/me` on load |
| Password reset | random 32-byte token, stored hashed, 30-minute expiry, single use, all sessions invalidated on reset |
| MFA | not implemented (optional in the brief); add TOTP in `server/routes/admin/auth.ts` if required |

## Roles
`super_admin` (provisioned with `pnpm admin:setup`, exactly one), `admin`, `recruiter`, `interviewer`, `viewer`. Admins create the others under Admin → Team Members; a one-time password is shown once and must be changed at first sign-in. Permissions are enforced server-side (`server/services/rbac.ts`); see `docs/RECRUITMENT_AUTOMATION.md`.

## Portal map
**Recruitment Operations** — `/admin/dashboard` overview · `/admin/pipeline` Kanban · `/admin/jobs` (+ `/new`, `/:id` with screening requirements) · `/admin/applications` (tabs: applications, contact enquiries, hiring briefs, subscribers; `/:id` detail with AI screening, decision, resume preview/download, notes, interviews) · `/admin/candidates` (+ `/:id`) · `/admin/interviews` week calendar (complete / no-show / cancel / reschedule, feedback) · `/admin/communications` (delivery log, templates).
**AI & Automation** — `/admin/screening` · `/admin/automation` (switches, weights, reminders, job monitor).
**Management** — `/admin/team` · `/admin/reports` · `/admin/activities` · `/admin/content` · `/admin/integrations` · `/admin/settings`.
