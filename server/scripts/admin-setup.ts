/**
 * Secure initial administrator provisioning.
 *   pnpm admin:setup                       uses ADMIN_EMAIL + ADMIN_PASSWORD (or ADMIN_PASSWORD_HASH) from the environment
 *   pnpm admin:setup --email x --password y   explicit flags (password is not echoed)
 * Re-running updates the password for the same email. No public registration route exists.
 */
import { loadConfig } from '../config.js'
import { createPool } from '../db/pool.js'
import { runMigrations } from '../db/migrate.js'
import { hashPassword, upsertAdmin } from '../services/auth.js'
import { logActivity } from '../services/activity.js'

const args = process.argv.slice(2)
const flag = (n: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined }
const email = (flag('email') ?? process.env.ADMIN_EMAIL ?? '').trim().toLowerCase()
const password = flag('password') ?? process.env.ADMIN_PASSWORD
const presetHash = process.env.ADMIN_PASSWORD_HASH
const name = flag('name') ?? process.env.ADMIN_NAME ?? 'Administrator'

if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { console.error('ADMIN_EMAIL (or --email) is required'); process.exit(1) }
if (!password && !presetHash) { console.error('ADMIN_PASSWORD, ADMIN_PASSWORD_HASH or --password is required'); process.exit(1) }
if (password && password.length < 8) { console.error('Password must be at least 8 characters'); process.exit(1) }
if (password && password.length < 12) console.warn('warning: passwords under 12 characters are weak; rotate before go-live')

const db = createPool(loadConfig())
await runMigrations(db)
const hash = presetHash ?? (await hashPassword(password!))
const admin = await upsertAdmin(db, email, hash, name)
await logActivity(db, { actorType: 'system', action: 'admin.provisioned', entityType: 'admin_user', entityId: admin.id, details: { email: admin.email } })
console.log(`administrator ready: ${admin.email} (${admin.id})`)
await db.end()
