import type { NextFunction, Request, Response } from 'express'
import type { AppContext } from '../context.js'
import type { Queryable } from '../db/pool.js'
import { forbidden, notFound } from '../lib/errors.js'
import { logActivity } from './activity.js'

/** Module switches (feature_flags table). Keys are fixed in code so a typo cannot silently enable nothing. */
export const featureKeys = [
  'hr_workspace', 'attribution', 'clients', 'projects', 'onboarding', 'employee_portal', 'attendance', 'leave', 'timesheets',
  'payroll', 'invoicing', 'incentives', 'client_portal', 'finance_workspace', 'analytics_ai',
] as const
export type FeatureKey = (typeof featureKeys)[number]
export type FeatureFlag = { key: FeatureKey; enabled: boolean; description: string; updated_at: string; updated_by_email: string | null }

const CACHE_MS = 5_000
const cache = new WeakMap<object, { at: number; flags: Record<string, boolean> }>()

export async function listFeatures(db: Queryable): Promise<FeatureFlag[]> {
  const r = await db.query<FeatureFlag>(
    `SELECT f.key, f.enabled, f.description, f.updated_at, u.email AS updated_by_email FROM feature_flags f LEFT JOIN admin_users u ON u.id = f.updated_by ORDER BY f.key`)
  return r.rows.filter((f) => (featureKeys as readonly string[]).includes(f.key))
}

/** Enabled map, cached briefly per pool so route guards do not query on every request. */
export async function featureMap(db: Queryable): Promise<Record<string, boolean>> {
  const hit = cache.get(db)
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.flags
  const r = await db.query<{ key: string; enabled: boolean }>('SELECT key, enabled FROM feature_flags')
  const flags = Object.fromEntries(r.rows.map((x) => [x.key, x.enabled]))
  cache.set(db, { at: Date.now(), flags })
  return flags
}

export async function isEnabled(db: Queryable, key: FeatureKey) {
  return Boolean((await featureMap(db))[key])
}

export async function setFeature(db: Queryable, key: string, enabled: boolean, adminId: string) {
  if (!(featureKeys as readonly string[]).includes(key)) throw notFound('Unknown module')
  await db.query('UPDATE feature_flags SET enabled = $2, updated_by = $3, updated_at = now() WHERE key = $1', [key, enabled, adminId])
  cache.delete(db)
  await logActivity(db, { actorType: 'admin', actorId: adminId, action: enabled ? 'feature.enabled' : 'feature.disabled', entityType: 'feature_flag', details: { key } })
  return (await listFeatures(db)).find((f) => f.key === key)!
}

/** Route guard: every endpoint of a module sits behind its flag, so a disabled module is dark on the API too. */
export function requireFeature(ctx: AppContext, key: FeatureKey) {
  return async (_req: Request, _res: Response, next: NextFunction) => {
    try {
      if (!(await isEnabled(ctx.db, key))) return next(forbidden(`The ${key.replace('_', ' ')} module is switched off. An administrator can enable it under Settings → Modules.`))
      next()
    } catch (e) {
      next(e)
    }
  }
}
