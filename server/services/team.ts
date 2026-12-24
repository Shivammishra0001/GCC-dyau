import { z } from 'zod'
import type { Queryable } from '../db/pool.js'
import { conflict, forbidden, notFound } from '../lib/errors.js'
import { randomToken } from '../lib/ids.js'
import { logActivity } from './activity.js'
import { hashPassword } from './auth.js'
import { assignableRoles, roles, type Role } from './rbac.js'

export const memberInput = z.object({
  email: z.string().trim().email().max(200),
  name: z.string().trim().min(2).max(120),
  role: z.enum(roles).refine((r) => r !== 'super_admin', 'Only one super administrator exists; provision it with pnpm admin:setup'),
  /** Additional roles held by the same account (BUSINESS_RULES R1.1). The primary role is always included. */
  roles: z.array(z.enum(roles)).max(roles.length).default([]),
  timezone: z.string().trim().max(60).default('Asia/Kolkata'),
})
export const memberPatch = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  role: z.enum(roles).optional(),
  roles: z.array(z.enum(roles)).max(roles.length).optional(),
  is_active: z.boolean().optional(),
  timezone: z.string().max(60).optional(),
})

const memberCols = `u.id, u.email, u.name, u.role, u.is_active, u.timezone, u.last_login_at, u.created_at,
    (SELECT array_agg(x.role ORDER BY x.role) FROM (SELECT u.role UNION SELECT ur.role FROM user_roles ur WHERE ur.user_id = u.id) x) AS roles,
    (SELECT coalesce(array_agg(s.legal_entity_id::text ORDER BY s.legal_entity_id), '{}') FROM user_entity_scopes s WHERE s.user_id = u.id) AS entity_scopes`

export async function listMembers(db: Queryable) {
  const r = await db.query(`SELECT ${memberCols},
    (SELECT count(*) FROM applications a WHERE a.assigned_recruiter_id = u.id AND a.status NOT IN ('hired','rejected','withdrawn'))::int AS open_assignments,
    (SELECT count(*) FROM interviews i WHERE i.interviewer_id = u.id AND i.status = 'scheduled' AND i.scheduled_at > now())::int AS upcoming_interviews,
    (SELECT status FROM calendar_connections c WHERE c.admin_user_id = u.id) AS calendar_status
    FROM admin_users u ORDER BY u.created_at`)
  return r.rows
}

async function getMember(db: Queryable, id: string) {
  const r = await db.query<{ id: string; role: Role; roles: Role[] }>(`SELECT ${memberCols} FROM admin_users u WHERE u.id = $1`, [id])
  if (!r.rows[0]) throw notFound('Member not found')
  return r.rows[0]
}

/** Role ceiling (R1.3): every role being granted, and every role the target already holds, must be assignable by the actor. */
function assertWithinCeiling(actor: readonly Role[], wanted: readonly Role[], what: string) {
  const allowed = assignableRoles(actor)
  const outside = wanted.filter((r) => !allowed.includes(r))
  if (outside.length) throw forbidden(`You cannot ${what} the role${outside.length > 1 ? 's' : ''} ${outside.join(', ')}.`)
}

async function replaceRoles(db: Queryable, userId: string, primary: Role, extra: readonly Role[], adminId: string) {
  const all = Array.from(new Set([primary, ...extra]))
  await db.query('DELETE FROM user_roles WHERE user_id = $1 AND role <> ALL($2::text[])', [userId, all])
  for (const role of all) await db.query('INSERT INTO user_roles (user_id, role, granted_by) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [userId, role, adminId])
  return all
}

/** Creates a member with a random temporary password; returns it once so the admin can share it securely. */
export async function createMember(db: Queryable, input: z.infer<typeof memberInput>, adminId: string, actor: readonly Role[]) {
  assertWithinCeiling(actor, [input.role, ...input.roles], 'grant')
  const exists = await db.query('SELECT 1 FROM admin_users WHERE email = $1', [input.email])
  if (exists.rows.length) throw conflict('A team member with that email already exists.')
  const tempPassword = randomToken(12)
  const r = await db.query<{ id: string }>('INSERT INTO admin_users (email, password_hash, name, role, timezone, invited_by, must_change_password) VALUES ($1,$2,$3,$4,$5,$6,true) RETURNING id', [input.email, await hashPassword(tempPassword), input.name, input.role, input.timezone, adminId])
  const all = await replaceRoles(db, r.rows[0].id, input.role, input.roles, adminId)
  await logActivity(db, { actorType: 'admin', actorId: adminId, action: 'team.member_created', entityType: 'admin_user', entityId: r.rows[0].id, details: { email: input.email, role: input.role, roles: all } })
  return { id: r.rows[0].id, tempPassword }
}

export async function updateMember(db: Queryable, id: string, patch: z.infer<typeof memberPatch>, adminId: string, actor: readonly Role[]) {
  const target = await getMember(db, id)
  if (target.role === 'super_admin' && (patch.role && patch.role !== 'super_admin' || patch.is_active === false)) throw conflict('The super administrator cannot be demoted or deactivated here.')
  if (patch.role === 'super_admin' || patch.roles?.includes('super_admin')) throw conflict('Use pnpm admin:setup to change the super administrator.')
  if (target.role !== 'super_admin') assertWithinCeiling(actor, target.roles, 'manage a member holding')
  if (patch.role || patch.roles) assertWithinCeiling(actor, [...(patch.role ? [patch.role] : []), ...(patch.roles ?? [])], 'grant')
  const r = await db.query('UPDATE admin_users SET name = COALESCE($2, name), role = COALESCE($3, role), is_active = COALESCE($4, is_active), timezone = COALESCE($5, timezone), updated_at = now() WHERE id = $1 RETURNING role', [id, patch.name ?? null, patch.role ?? null, patch.is_active ?? null, patch.timezone ?? null])
  if (patch.role || patch.roles) {
    const primary = r.rows[0].role as Role
    const extra = patch.roles ?? target.roles.filter((x) => x !== target.role)
    await replaceRoles(db, id, primary, extra, adminId)
  }
  if (patch.is_active === false) await db.query(`DELETE FROM admin_sessions WHERE sess->>'adminId' = $1`, [id])
  await logActivity(db, { actorType: 'admin', actorId: adminId, action: 'team.member_updated', entityType: 'admin_user', entityId: id, details: patch })
  return getMember(db, id)
}

export async function resetMemberPassword(db: Queryable, id: string, adminId: string, actor: readonly Role[]) {
  const target = await getMember(db, id)
  if (target.role === 'super_admin') throw notFound('Member not found')
  assertWithinCeiling(actor, target.roles, 'reset the password of a member holding')
  const tempPassword = randomToken(12)
  await db.query('UPDATE admin_users SET password_hash = $2, must_change_password = true WHERE id = $1', [id, await hashPassword(tempPassword)])
  await db.query(`DELETE FROM admin_sessions WHERE sess->>'adminId' = $1`, [id])
  await logActivity(db, { actorType: 'admin', actorId: adminId, action: 'team.password_reset', entityType: 'admin_user', entityId: id })
  return { tempPassword }
}
