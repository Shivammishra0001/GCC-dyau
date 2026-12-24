import { Router } from 'express'
import { z } from 'zod'
import type { AppContext } from '../../context.js'
import { validate, wrap } from '../../lib/http.js'
import { patchSchema } from '../../lib/zod.js'
import { listFeatures, requireFeature, setFeature } from '../../services/features.js'
import { hrOverview } from '../../services/hr/overview.js'
import { createLegalEntity, legalEntityInput, listLegalEntities, setUserScopes, updateLegalEntity } from '../../services/org.js'
import { assignableRoles, heldRoles, requirePermission } from '../../services/rbac.js'

const uuid = z.object({ id: z.string().uuid() })

/** Workforce 360 foundation: module switches, GCC legal entities and user scopes, HR workspace. */
export function workforceRoutes(ctx: AppContext) {
  const r = Router()
  const me = (req: { session: { adminId?: string } }) => req.session.adminId!

  // ---- modules (feature flags): readable by every signed-in user so the sidebar can mirror them ----
  r.get('/features', wrap(async (_req, res) => res.json({ items: await listFeatures(ctx.db) })))
  r.put('/features/:key', requirePermission('features.manage'), validate(z.object({ key: z.string().max(40) }), 'params'), validate(z.object({ enabled: z.boolean() })), wrap(async (req, res) => {
    res.json(await setFeature(ctx.db, req.params.key as string, (req.body as { enabled: boolean }).enabled, me(req)))
  }))

  // ---- the roles the signed-in user may grant (drives the team page) ----
  r.get('/team/assignable-roles', requirePermission('team.manage'), wrap(async (req, res) => res.json({ roles: assignableRoles(heldRoles(req)) })))

  // ---- organisation: legal entities + user scopes ----
  r.get('/org/entities', requirePermission('org.view'), validate(z.object({ all: z.enum(['true', 'false']).optional() }), 'query'), wrap(async (req, res) => {
    res.json({ items: await listLegalEntities(ctx.db, { includeInactive: (req.query as { all?: string }).all === 'true' }) })
  }))
  r.post('/org/entities', requirePermission('org.manage'), validate(legalEntityInput), wrap(async (req, res) => res.status(201).json(await createLegalEntity(ctx.db, req.body, me(req)))))
  r.patch('/org/entities/:id', requirePermission('org.manage'), validate(uuid, 'params'), validate(patchSchema(legalEntityInput)), wrap(async (req, res) => {
    res.json(await updateLegalEntity(ctx.db, req.params.id as string, req.body, me(req)))
  }))
  r.put('/org/users/:id/scopes', requirePermission('org.manage'), validate(uuid, 'params'), validate(z.object({ entityIds: z.array(z.string().uuid()).max(100) })), wrap(async (req, res) => {
    res.json({ entityIds: await setUserScopes(ctx.db, req.params.id as string, (req.body as { entityIds: string[] }).entityIds, me(req)) })
  }))

  // ---- HR & recruiter workspace ----
  r.get('/hr/overview', requirePermission('hr.view'), requireFeature(ctx, 'hr_workspace'), wrap(async (req, res) => res.json(await hrOverview(ctx.db, me(req)))))

  return r
}
