import type { NextFunction, Request, Response } from 'express'
import type { Queryable } from '../db/pool.js'
import { forbidden, unauthorized } from '../lib/errors.js'

/**
 * Roles. The five original roles keep their meaning; the Workforce 360 roles are additive.
 * `employee` and `client` are portal roles: they hold no admin permission at all (see portalOnly).
 */
export const roles = [
  'super_admin', 'admin', 'recruiter', 'interviewer', 'viewer',
  'hr_manager', 'operations_manager', 'project_manager', 'finance_manager', 'finance_executive', 'employee', 'client',
] as const
export type Role = (typeof roles)[number]
export const portalRoles: readonly Role[] = ['employee', 'client']

const ADMINS = ['super_admin', 'admin'] as const
const HR = [...ADMINS, 'hr_manager'] as const
const RECRUITING = [...HR, 'recruiter'] as const
const INTERNAL = [...RECRUITING, 'interviewer', 'viewer', 'operations_manager', 'project_manager', 'finance_manager', 'finance_executive'] as const

/**
 * Server-side permission matrix. The browser never sends a role; the held roles are read from the
 * database on every request (attachRole middleware) and a permission is granted when ANY held role carries it.
 */
export const permissions = {
  'jobs.manage': [...RECRUITING],
  'jobs.delete': [...HR],
  'applications.view': [...INTERNAL],
  'applications.review': [...RECRUITING],
  'applications.decide': [...RECRUITING],
  'applications.assign': [...RECRUITING],
  'resumes.view': [...RECRUITING, 'interviewer'],
  'screening.rerun': [...RECRUITING],
  'interviews.schedule': [...RECRUITING],
  'interviews.feedback': [...RECRUITING, 'interviewer'],
  'interviews.notes': [...RECRUITING, 'interviewer'],
  'communications.view': [...RECRUITING],
  'communications.templates': [...HR],
  'content.manage': [...ADMINS],
  'analytics.view': [...RECRUITING, 'viewer', 'operations_manager', 'finance_manager'],
  'activity.view': [...HR],
  'team.manage': [...HR],                                   // HR managers manage staff accounts within the role ceiling (assignableRoles)
  'integrations.manage': [...ADMINS],
  'automation.manage': [...ADMINS],
  'settings.manage': ['super_admin'],
  'sourcing.view': [...INTERNAL],
  'sourcing.manage': [...RECRUITING],
  'sourcing.configure': [...ADMINS],
  'talent.view': [...INTERNAL],                            // Talent Data Bank: read profiles, inbox, search
  'talent.manage': [...RECRUITING],                        // edit profiles, notes, tags, pools, status, shortlist, link to job, reprocess, imports
  'talent.configure': [...ADMINS],                         // storage connection, reconciliation, merges
  'talent.delete': [...ADMINS],                            // authorised deletion of a candidate across DB, storage and indexes
  // ---- Workforce 360 ----
  'hr.view': [...RECRUITING, 'operations_manager'],        // HR workspace overview
  'org.view': [...INTERNAL],                               // legal entities (read)
  'org.manage': [...HR],                                   // legal entities (write), user entity scopes
  'features.manage': [...ADMINS],                          // module switches
  'attribution.view': [...INTERNAL],                       // who sourced a candidate, referral links, placements (read)
  'attribution.correct': [...HR],                          // audited ownership corrections
  'placements.manage': [...RECRUITING],                    // record and edit placements and credit splits
  'clients.view': [...INTERNAL],                           // client master, contacts, contracts, POs (read; commercial figures hidden from non-finance roles in the UI)
  'clients.manage': [...ADMINS, 'hr_manager', 'operations_manager', 'finance_manager'],
  'contracts.manage': [...ADMINS, 'operations_manager', 'finance_manager'],   // contracts, rate cards, purchase orders
  'projects.view': [...INTERNAL],
  'projects.manage': [...ADMINS, 'hr_manager', 'operations_manager', 'project_manager'],
} as const satisfies Record<string, readonly Role[]>
export type Permission = keyof typeof permissions

const asList = (r: Role | readonly Role[] | undefined): readonly Role[] => (r === undefined ? [] : Array.isArray(r) ? (r as readonly Role[]) : [r as Role])

/** True when any of the held roles carries the permission. Accepts a single role for existing callers. */
export const can = (held: Role | readonly Role[] | undefined, p: Permission) => asList(held).some((r) => (permissions[p] as readonly string[]).includes(r))

/** An account that holds portal roles only has no business in the admin shell. */
export const portalOnly = (held: readonly Role[]) => held.length > 0 && held.every((r) => portalRoles.includes(r))

/** The workspace a user lands on after sign-in. Portal routes arrive in later phases; the API already names them. */
export function workspaceFor(held: readonly Role[]): string {
  if (held.some((r) => ADMINS.includes(r as (typeof ADMINS)[number]))) return '/admin/dashboard'
  if (held.includes('hr_manager')) return '/admin/hr'
  if (held.includes('finance_manager') || held.includes('finance_executive')) return '/admin/finance'
  if (held.includes('recruiter') || held.includes('operations_manager') || held.includes('project_manager')) return '/admin/hr'
  if (held.includes('employee')) return '/portal'
  if (held.includes('client')) return '/client'
  return '/admin/dashboard'
}

/**
 * Role ceiling for team management (BUSINESS_RULES R1.3): nobody grants a role above their own level.
 * super_admin is never assignable here (pnpm admin:setup owns it).
 */
export function assignableRoles(actor: readonly Role[]): Role[] {
  if (actor.includes('super_admin') || actor.includes('admin')) return roles.filter((r) => r !== 'super_admin')
  if (actor.includes('hr_manager')) return ['recruiter', 'interviewer', 'viewer', 'employee']
  return []
}

/** Every role the user holds: the primary admin_users.role plus user_roles rows. */
export async function effectiveRoles(db: Queryable, userId: string): Promise<Role[]> {
  const r = await db.query<{ role: Role }>(
    `SELECT role FROM admin_users WHERE id = $1 UNION SELECT role FROM user_roles WHERE user_id = $1`, [userId])
  return r.rows.map((x) => x.role)
}

declare module 'express-session' {
  interface SessionData {
    role?: Role
    roles?: Role[]
    /** Legal entity ids the user is restricted to; empty = unrestricted. Loaded with the roles on every request. */
    entityScope?: string[]
  }
}

/** Loads the current roles from the database (not from the cookie) so a demoted user loses access immediately. */
export function attachRole(db: Queryable) {
  return async (req: Request, _res: Response, next: NextFunction) => {
    if (!req.session?.adminId) return next()
    try {
      const r = await db.query<{ role: Role; is_active: boolean; roles: Role[] | null; scope: string[] | null }>(
        `SELECT u.role, u.is_active,
           (SELECT array_agg(ur.role) FROM user_roles ur WHERE ur.user_id = u.id) AS roles,
           (SELECT array_agg(s.legal_entity_id::text) FROM user_entity_scopes s WHERE s.user_id = u.id) AS scope
         FROM admin_users u WHERE u.id = $1`, [req.session.adminId])
      if (!r.rows[0] || !r.rows[0].is_active) {
        req.session.destroy(() => {})
        return next(unauthorized('Session expired'))
      }
      req.session.role = r.rows[0].role
      req.session.roles = Array.from(new Set([r.rows[0].role, ...(r.rows[0].roles ?? [])]))
      req.session.entityScope = r.rows[0].scope ?? []
      next()
    } catch (e) {
      next(e)
    }
  }
}

/** Roles held by the current request's user (falls back to the primary role for sessions created before this change). */
export const heldRoles = (req: { session?: { role?: Role; roles?: Role[] } }): Role[] => req.session?.roles ?? (req.session?.role ? [req.session.role] : [])

export function requirePermission(p: Permission) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.session?.adminId) return next(unauthorized())
    const held = heldRoles(req)
    if (!can(held, p)) return next(forbidden(`Your role (${held.join(', ') || 'none'}) cannot ${p.replace('.', ' ')}.`))
    next()
  }
}

/** Interviewers see only applications they are assigned to interview; anyone who also holds a recruiting role sees all. */
export async function assertCanViewApplication(db: Queryable, held: Role | readonly Role[] | undefined, adminId: string, applicationId: string) {
  const list = asList(held)
  if (!list.includes('interviewer') || can(list, 'applications.review')) return
  const r = await db.query('SELECT 1 FROM interviews WHERE application_id = $1 AND interviewer_id = $2', [applicationId, adminId])
  if (!r.rows.length) throw forbidden('You are not assigned to this application.')
}
