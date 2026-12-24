import bcrypt from 'bcryptjs'
import { createHash } from 'node:crypto'
import type { Queryable } from '../db/pool.js'
import { unauthorized } from '../lib/errors.js'
import { randomToken } from '../lib/ids.js'

const BCRYPT_COST = 12
const MAX_FAILED = 5
const WINDOW_MIN = 15

export const hashPassword = (pw: string) => bcrypt.hash(pw, BCRYPT_COST)
export const verifyPassword = (pw: string, hash: string) => bcrypt.compare(pw, hash)

export type AdminUser = { id: string; email: string; name: string; role: string; roles: string[]; is_active: boolean; last_login_at: string | null; created_at: string }

export async function findAdminByEmail(db: Queryable, email: string) {
  const r = await db.query('SELECT * FROM admin_users WHERE email = $1', [email])
  return r.rows[0] as (AdminUser & { password_hash: string }) | undefined
}

export async function getAdmin(db: Queryable, id: string) {
  const r = await db.query(
    `SELECT u.id, u.email, u.name, u.role, u.is_active, u.last_login_at, u.created_at,
       (SELECT array_agg(x.role ORDER BY x.role) FROM (SELECT u.role UNION SELECT ur.role FROM user_roles ur WHERE ur.user_id = u.id) x) AS roles
     FROM admin_users u WHERE u.id = $1`, [id])
  return r.rows[0] as AdminUser | undefined
}

/** Returns true when the account/IP has too many recent failures (defence in depth beside the express-rate-limit layer). */
export async function isLockedOut(db: Queryable, email: string) {
  const r = await db.query<{ count: string }>(
    `SELECT count(*) FROM login_attempts WHERE email = $1 AND success = false AND created_at > now() - ($2 || ' minutes')::interval`,
    [email, String(WINDOW_MIN)],
  )
  return Number(r.rows[0].count) >= MAX_FAILED
}

export async function recordAttempt(db: Queryable, email: string, ip: string | null, success: boolean) {
  await db.query('INSERT INTO login_attempts (email, ip, success) VALUES ($1,$2,$3)', [email, ip, success])
}

export async function authenticate(db: Queryable, email: string, password: string, ip: string | null): Promise<AdminUser> {
  if (await isLockedOut(db, email)) throw unauthorized('Too many failed attempts. Try again in 15 minutes.')
  const user = await findAdminByEmail(db, email)
  // constant-time-ish: always run a compare even when the user is missing
  const ok = user ? await verifyPassword(password, user.password_hash) : await bcrypt.compare(password, '$2a$12$CwTycUXWue0Thq9StjUM0uJ8Wt0k3zKJ1l0mZ3Z4Q2tq8s4bq2q4u')
  await recordAttempt(db, email, ip, Boolean(ok && user?.is_active))
  if (!user || !ok || !user.is_active) throw unauthorized('Incorrect email or password.')
  await db.query('UPDATE admin_users SET last_login_at = now() WHERE id = $1', [user.id])
  return (await getAdmin(db, user.id))!
}

export async function upsertAdmin(db: Queryable, email: string, passwordHash: string, name = 'Administrator') {
  const r = await db.query(
    `INSERT INTO admin_users (email, password_hash, name) VALUES ($1,$2,$3)
     ON CONFLICT (email) DO UPDATE SET password_hash = EXCLUDED.password_hash, name = EXCLUDED.name, is_active = true
     RETURNING id, email, name`,
    [email, passwordHash, name],
  )
  return r.rows[0] as { id: string; email: string; name: string }
}

export async function changePassword(db: Queryable, id: string, newPassword: string) {
  await db.query('UPDATE admin_users SET password_hash = $2 WHERE id = $1', [id, await hashPassword(newPassword)])
}

const hashToken = (t: string) => createHash('sha256').update(t).digest('hex')

export async function createResetToken(db: Queryable, adminId: string) {
  const token = randomToken(32)
  await db.query('INSERT INTO password_reset_tokens (admin_user_id, token_hash, expires_at) VALUES ($1,$2, now() + interval \'30 minutes\')', [adminId, hashToken(token)])
  return token
}

export async function consumeResetToken(db: Queryable, token: string, newPassword: string) {
  const r = await db.query<{ id: string; admin_user_id: string }>(
    'SELECT id, admin_user_id FROM password_reset_tokens WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now()',
    [hashToken(token)],
  )
  const row = r.rows[0]
  if (!row) throw unauthorized('This reset link is invalid or has expired.')
  await changePassword(db, row.admin_user_id, newPassword)
  await db.query('UPDATE password_reset_tokens SET used_at = now() WHERE id = $1', [row.id])
  await db.query('DELETE FROM admin_sessions WHERE sess->>\'adminId\' = $1', [row.admin_user_id])
  return row.admin_user_id
}
