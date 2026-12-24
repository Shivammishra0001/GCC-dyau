import { Router } from 'express'
import { z } from 'zod'
import type { AppContext } from '../../context.js'
import { validate, wrap } from '../../lib/http.js'
import { CLIENT_STATUSES, clientContactInput, clientEntityInput, clientInput, clientOptions, createClient, createClientFromEnquiry, getClient, listClients, updateClient, upsertClientContact, upsertClientEntity } from '../../services/clients/clients.js'
import { CONTRACT_KINDS, CONTRACT_STATUSES, contractInput, contractPatch, createContract, createPurchaseOrder, createRateCard, effectiveRate, getContract, listContracts, listPurchaseOrders, PO_STATUSES, purchaseOrderInput, rateCardInput, updateContract, updatePurchaseOrder } from '../../services/clients/contracts.js'
import { createProject, getProject, listProjects, PROJECT_STATUSES, projectInput, projectOptions, projectPatch, updateProject } from '../../services/clients/projects.js'
import { commercialOutlook, runCommercialReminders } from '../../services/clients/reminders.js'
import { requireFeature } from '../../services/features.js'
import { requirePermission } from '../../services/rbac.js'

const uuid = z.object({ id: z.string().uuid() })
const page = z.object({ page: z.coerce.number().int().min(1).default(1), limit: z.coerce.number().int().min(1).max(100).default(25) })
type Sess = { session: { adminId?: string; entityScope?: string[] } }

/** Phase 3: clients, contracts, rate cards, purchase orders, projects. Contracts and projects follow the user's legal-entity scope. */
export function clientRoutes(ctx: AppContext) {
  const r = Router()
  const me = (req: Sess) => req.session.adminId!
  const scope = (req: Sess) => req.session.entityScope
  const clients = requireFeature(ctx, 'clients')
  const projects = requireFeature(ctx, 'projects')

  // ---- clients ----
  r.get('/clients', requirePermission('clients.view'), clients, validate(page.extend({ q: z.string().trim().max(120).optional(), status: z.enum(CLIENT_STATUSES).optional() }), 'query'), wrap(async (req, res) => {
    res.json(await listClients(ctx.db, req.query as unknown as { q?: string; status?: string; page: number; limit: number }))
  }))
  r.get('/clients/options', requirePermission('clients.view'), clients, wrap(async (_req, res) => res.json({ items: await clientOptions(ctx.db) })))
  r.get('/clients/outlook', requirePermission('clients.view'), clients, wrap(async (req, res) => res.json(await commercialOutlook(ctx.db, scope(req)))))
  // explicit run (the worker also runs it daily); synchronous so the caller sees what was sent
  r.post('/clients/reminders/run', requirePermission('contracts.manage'), clients, wrap(async (_req, res) => res.json(await runCommercialReminders(ctx.db))))
  r.post('/clients', requirePermission('clients.manage'), clients, validate(clientInput), wrap(async (req, res) => res.status(201).json(await createClient(ctx.db, req.body, me(req)))))
  r.post('/clients/from-enquiry/:id', requirePermission('clients.manage'), clients, validate(uuid, 'params'), wrap(async (req, res) => res.status(201).json(await createClientFromEnquiry(ctx.db, req.params.id as string, me(req)))))
  r.get('/clients/:id', requirePermission('clients.view'), clients, validate(uuid, 'params'), wrap(async (req, res) => res.json(await getClient(ctx.db, req.params.id as string))))
  r.put('/clients/:id', requirePermission('clients.manage'), clients, validate(uuid, 'params'), validate(clientInput), wrap(async (req, res) => res.json(await updateClient(ctx.db, req.params.id as string, req.body, me(req)))))
  r.post('/clients/:id/entities', requirePermission('clients.manage'), clients, validate(uuid, 'params'), validate(clientEntityInput), wrap(async (req, res) => res.status(201).json(await upsertClientEntity(ctx.db, req.params.id as string, req.body, me(req)))))
  r.put('/clients/:id/entities/:entityId', requirePermission('clients.manage'), clients, validate(uuid.extend({ entityId: z.string().uuid() }), 'params'), validate(clientEntityInput), wrap(async (req, res) => res.json(await upsertClientEntity(ctx.db, req.params.id as string, req.body, me(req), req.params.entityId as string))))
  r.post('/clients/:id/contacts', requirePermission('clients.manage'), clients, validate(uuid, 'params'), validate(clientContactInput), wrap(async (req, res) => res.status(201).json(await upsertClientContact(ctx.db, req.params.id as string, req.body, me(req)))))
  r.put('/clients/:id/contacts/:contactId', requirePermission('clients.manage'), clients, validate(uuid.extend({ contactId: z.string().uuid() }), 'params'), validate(clientContactInput), wrap(async (req, res) => res.json(await upsertClientContact(ctx.db, req.params.id as string, req.body, me(req), req.params.contactId as string))))

  // ---- contracts, rate cards, purchase orders ----
  r.get('/contracts', requirePermission('clients.view'), clients, validate(page.extend({ clientId: z.string().uuid().optional(), status: z.enum(CONTRACT_STATUSES).optional(), kind: z.enum(CONTRACT_KINDS).optional(), expiringDays: z.coerce.number().int().min(0).max(366).optional() }), 'query'), wrap(async (req, res) => {
    res.json(await listContracts(ctx.db, req.query as unknown as { clientId?: string; status?: string; kind?: string; expiringDays?: number; page: number; limit: number }, scope(req)))
  }))
  r.post('/contracts', requirePermission('contracts.manage'), clients, validate(contractInput), wrap(async (req, res) => res.status(201).json(await createContract(ctx.db, req.body, me(req), scope(req)))))
  r.get('/contracts/:id', requirePermission('clients.view'), clients, validate(uuid, 'params'), wrap(async (req, res) => res.json(await getContract(ctx.db, req.params.id as string, scope(req)))))
  r.patch('/contracts/:id', requirePermission('contracts.manage'), clients, validate(uuid, 'params'), validate(contractPatch), wrap(async (req, res) => res.json(await updateContract(ctx.db, req.params.id as string, req.body, me(req), scope(req)))))
  r.post('/contracts/:id/rate-cards', requirePermission('contracts.manage'), clients, validate(uuid, 'params'), validate(rateCardInput), wrap(async (req, res) => res.status(201).json(await createRateCard(ctx.db, req.params.id as string, req.body, me(req), scope(req)))))
  r.get('/contracts/:id/rate', requirePermission('clients.view'), clients, validate(uuid, 'params'), validate(z.object({ role: z.string().trim().min(1).max(120), on: z.string().date().optional() }), 'query'), wrap(async (req, res) => {
    const q = req.query as { role: string; on?: string }
    await getContract(ctx.db, req.params.id as string, scope(req))
    res.json({ rate: await effectiveRate(ctx.db, req.params.id as string, q.role, q.on ?? new Date().toISOString().slice(0, 10)) })
  }))
  r.get('/purchase-orders', requirePermission('clients.view'), clients, validate(page.extend({ clientId: z.string().uuid().optional(), contractId: z.string().uuid().optional(), status: z.enum(PO_STATUSES).optional() }), 'query'), wrap(async (req, res) => {
    res.json(await listPurchaseOrders(ctx.db, req.query as unknown as { clientId?: string; contractId?: string; status?: string; page: number; limit: number }, scope(req)))
  }))
  r.post('/purchase-orders', requirePermission('contracts.manage'), clients, validate(purchaseOrderInput), wrap(async (req, res) => res.status(201).json(await createPurchaseOrder(ctx.db, req.body, me(req), scope(req)))))
  r.patch('/purchase-orders/:id', requirePermission('contracts.manage'), clients, validate(uuid, 'params'), validate(z.object({ status: z.enum(PO_STATUSES).optional(), startDate: z.string().date().nullish(), endDate: z.string().date().nullish(), alertThresholdPercent: z.number().int().min(1).max(100).optional(), notes: z.string().trim().max(2000).nullish() })), wrap(async (req, res) => {
    res.json(await updatePurchaseOrder(ctx.db, req.params.id as string, req.body, me(req), scope(req)))
  }))

  // ---- projects ----
  r.get('/projects', requirePermission('projects.view'), projects, validate(page.extend({ q: z.string().trim().max(120).optional(), clientId: z.string().uuid().optional(), status: z.enum(PROJECT_STATUSES).optional(), managerId: z.string().uuid().or(z.literal('me')).optional() }), 'query'), wrap(async (req, res) => {
    const q = req.query as unknown as { q?: string; clientId?: string; status?: string; managerId?: string; page: number; limit: number }
    res.json(await listProjects(ctx.db, { ...q, managerId: q.managerId === 'me' ? me(req) : q.managerId }, scope(req)))
  }))
  r.get('/projects/options', requirePermission('projects.view'), projects, wrap(async (req, res) => res.json({ items: await projectOptions(ctx.db, scope(req)) })))
  r.post('/projects', requirePermission('projects.manage'), projects, validate(projectInput), wrap(async (req, res) => res.status(201).json(await createProject(ctx.db, req.body, me(req), scope(req)))))
  r.get('/projects/:id', requirePermission('projects.view'), projects, validate(uuid, 'params'), wrap(async (req, res) => res.json(await getProject(ctx.db, req.params.id as string, scope(req)))))
  r.patch('/projects/:id', requirePermission('projects.manage'), projects, validate(uuid, 'params'), validate(projectPatch), wrap(async (req, res) => res.json(await updateProject(ctx.db, req.params.id as string, req.body, me(req), scope(req)))))

  return r
}
