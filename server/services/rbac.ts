import type { NextFunction, Request, Response } from 'express'
import type { Queryable } from '../db/pool.js'
import { forbidden, unauthorized } from '../lib/errors.js'

export const roles = ['super_admin', 'admin', 'recruiter', 'interviewer', 'viewer'] as const
export type Role = (typeof roles)[number]

/**
 * Server-side permission matrix. The browser never sends a role; it is read from the
 * session's admin_users row on every request (attachRole middleware).
 */
export const permissions = {
  'jobs.manage': ['super_admin', 'admin', 'recruiter'],
  'jobs.delete': ['super_admin', 'admin'],
  'applications.view': ['super_admin', 'admin', 'recruiter', 'interviewer', 'viewer'],
  'applications.review': ['super_admin', 'admin', 'recruiter'],
  'applications.decide': ['super_admin', 'admin', 'recruiter'],
  'applications.assign': ['super_admin', 'admin', 'recruiter'],
  'resumes.view': ['super_admin', 'admin', 'recruiter', 'interviewer'],
  'screening.rerun': ['super_admin', 'admin', 'recruiter'],
  'interviews.schedule': ['super_admin', 'admin', 'recruiter'],
  'interviews.feedback': ['super_admin', 'admin', 'recruiter', 'interviewer'],
  'interviews.notes': ['super_admin', 'admin', 'recruiter', 'interviewer'],
  'communications.view': ['super_admin', 'admin', 'recruiter'],
  'communications.templates': ['super_admin', 'admin'],
  'content.manage': ['super_admin', 'admin'],
  'analytics.view': ['super_admin', 'admin', 'recruiter', 'viewer'],
  'activity.view': ['super_admin', 'admin'],
  'team.manage': ['super_admin', 'admin'],
  'integrations.manage': ['super_admin', 'admin'],
  'automation.manage': ['super_admin', 'admin'],
  'settings.manage': ['super_admin'],
  'sourcing.view': ['super_admin', 'admin', 'recruiter', 'interviewer', 'viewer'],
  'sourcing.manage': ['super_admin', 'admin', 'recruiter'],
  'sourcing.configure': ['super_admin', 'admin'],
  'talent.view': ['super_admin', 'admin', 'recruiter', 'interviewer', 'viewer'],   // Talent Data Bank: read profiles, inbox, search
  'talent.manage': ['super_admin', 'admin', 'recruiter'],                           // edit profiles, notes, tags, pools, status, shortlist, link to job, reprocess, imports
  'talent.configure': ['super_admin', 'admin'],                                     // storage connection, reconciliation, merges
  'talent.delete': ['super_admin', 'admin'],                                        // authorised deletion of a candidate across DB, storage and indexes
} as const satisfies Record<string, readonly Role[]>
export type Permission = keyof typeof permissions

export const can = (role: Role | undefined, p: Permission) => Boolean(role && (permissions[p] as readonly string[]).includes(role))

declare module 'express-session' {
  interface SessionData {
    role?: Role
  }
}

/** Loads the current role from the database (not from the cookie) so a demoted user loses access immediately. */
export function attachRole(db: Queryable) {
  return async (req: Request, _res: Response, next: NextFunction) => {
    if (!req.session?.adminId) return next()
    try {
      const r = await db.query<{ role: Role; is_active: boolean }>('SELECT role, is_active FROM admin_users WHERE id = $1', [req.session.adminId])
      if (!r.rows[0] || !r.rows[0].is_active) {
        req.session.destroy(() => {})
        return next(unauthorized('Session expired'))
      }
      req.session.role = r.rows[0].role
      next()
    } catch (e) {
      next(e)
    }
  }
}

export function requirePermission(p: Permission) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.session?.adminId) return next(unauthorized())
    if (!can(req.session.role, p)) return next(forbidden(`Your role (${req.session.role}) cannot ${p.replace('.', ' ')}.`))
    next()
  }
}

/** Interviewers see only applications they are assigned to interview; recruiters/admins see all. */
export async function assertCanViewApplication(db: Queryable, role: Role | undefined, adminId: string, applicationId: string) {
  if (role !== 'interviewer') return
  const r = await db.query('SELECT 1 FROM interviews WHERE application_id = $1 AND interviewer_id = $2', [applicationId, adminId])
  if (!r.rows.length) throw forbidden('You are not assigned to this application.')
}
