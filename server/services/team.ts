import { z } from 'zod'
import type { Queryable } from '../db/pool.js'
import { conflict, notFound } from '../lib/errors.js'
import { randomToken } from '../lib/ids.js'
import { logActivity } from './activity.js'
import { hashPassword } from './auth.js'
import { roles } from './rbac.js'

export const memberInput = z.object({
  email: z.string().trim().email().max(200),
  name: z.string().trim().min(2).max(120),
  role: z.enum(roles).refine((r) => r !== 'super_admin', 'Only one super administrator exists; provision it with pnpm admin:setup'),
  timezone: z.string().trim().max(60).default('Asia/Kolkata'),
})

export async function listMembers(db: Queryable) {
  const r = await db.query(`SELECT u.id, u.email, u.name, u.role, u.is_active, u.timezone, u.last_login_at, u.created_at,
    (SELECT count(*) FROM applications a WHERE a.assigned_recruiter_id = u.id AND a.status NOT IN ('hired','rejected','withdrawn'))::int AS open_assignments,
    (SELECT count(*) FROM interviews i WHERE i.interviewer_id = u.id AND i.status = 'scheduled' AND i.scheduled_at > now())::int AS upcoming_interviews,
    (SELECT status FROM calendar_connections c WHERE c.admin_user_id = u.id) AS calendar_status
    FROM admin_users u ORDER BY u.created_at`)
  return r.rows
}

/** Creates a member with a random temporary password; returns it once so the admin can share it securely. */
export async function createMember(db: Queryable, input: z.infer<typeof memberInput>, adminId: string) {
  const exists = await db.query('SELECT 1 FROM admin_users WHERE email = $1', [input.email])
  if (exists.rows.length) throw conflict('A team member with that email already exists.')
  const tempPassword = randomToken(12)
  const r = await db.query<{ id: string }>('INSERT INTO admin_users (email, password_hash, name, role, timezone, invited_by, must_change_password) VALUES ($1,$2,$3,$4,$5,$6,true) RETURNING id', [input.email, await hashPassword(tempPassword), input.name, input.role, input.timezone, adminId])
  await logActivity(db, { actorType: 'admin', actorId: adminId, action: 'team.member_created', entityType: 'admin_user', entityId: r.rows[0].id, details: { email: input.email, role: input.role } })
  return { id: r.rows[0].id, tempPassword }
}

export async function updateMember(db: Queryable, id: string, patch: { name?: string; role?: string; is_active?: boolean; timezone?: string }, adminId: string) {
  const target = await db.query<{ role: string }>('SELECT role FROM admin_users WHERE id = $1', [id])
  if (!target.rows[0]) throw notFound('Member not found')
  if (target.rows[0].role === 'super_admin' && (patch.role && patch.role !== 'super_admin' || patch.is_active === false)) throw conflict('The super administrator cannot be demoted or deactivated here.')
  if (patch.role === 'super_admin') throw conflict('Use pnpm admin:setup to change the super administrator.')
  const r = await db.query('UPDATE admin_users SET name = COALESCE($2, name), role = COALESCE($3, role), is_active = COALESCE($4, is_active), timezone = COALESCE($5, timezone) WHERE id = $1 RETURNING id, email, name, role, is_active, timezone', [id, patch.name ?? null, patch.role ?? null, patch.is_active ?? null, patch.timezone ?? null])
  if (patch.is_active === false) await db.query(`DELETE FROM admin_sessions WHERE sess->>'adminId' = $1`, [id])
  await logActivity(db, { actorType: 'admin', actorId: adminId, action: 'team.member_updated', entityType: 'admin_user', entityId: id, details: patch })
  return r.rows[0]
}

export async function resetMemberPassword(db: Queryable, id: string, adminId: string) {
  const tempPassword = randomToken(12)
  const r = await db.query('UPDATE admin_users SET password_hash = $2, must_change_password = true WHERE id = $1 AND role <> \'super_admin\' RETURNING id', [id, await hashPassword(tempPassword)])
  if (!r.rows[0]) throw notFound('Member not found')
  await db.query(`DELETE FROM admin_sessions WHERE sess->>'adminId' = $1`, [id])
  await logActivity(db, { actorType: 'admin', actorId: adminId, action: 'team.password_reset', entityType: 'admin_user', entityId: id })
  return { tempPassword }
}
