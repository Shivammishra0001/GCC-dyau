import { describe, expect, test } from 'vitest'
import { contractInput, contractPatch, purchaseOrderInput, rateCardInput } from './contracts.js'
import { clientInput } from './clients.js'
import { projectInput, projectPatch } from './projects.js'

const CLIENT = '2f1c0b1e-3f3a-4f47-9b7b-6e1d2b0c9a11'
const ENTITY = '7c9e6679-7425-40de-944b-e07fc1f90ae7'

describe('client input', () => {
  test('normalises country and currency codes and defaults to an active client on 30-day terms', () => {
    const c = clientInput.parse({ name: 'Acme', country: 'ae', currency: 'aed' })
    expect(c).toMatchObject({ country: 'AE', currency: 'AED', paymentTermsDays: 30, status: 'active' })
  })
  test('rejects unknown statuses and absurd payment terms', () => {
    expect(clientInput.safeParse({ name: 'Acme', currency: 'AED', status: 'churned' }).success).toBe(false)
    expect(clientInput.safeParse({ name: 'Acme', currency: 'AED', paymentTermsDays: 900 }).success).toBe(false)
  })
})

describe('contract input', () => {
  const base = { clientId: CLIENT, legalEntityId: ENTITY, kind: 'msa', title: 'MSA 2026', currency: 'inr' }
  test('defaults a new contract to draft with timesheets required and no auto-renew', () => {
    const c = contractInput.parse(base)
    expect(c).toMatchObject({ status: 'draft', autoRenew: false, renewalNoticeDays: 60, timesheetRequired: true, leaveBillable: false, currency: 'INR' })
  })
  test('refuses an end date before the start date', () => {
    expect(contractInput.safeParse({ ...base, startDate: '2026-06-01', endDate: '2026-05-01' }).success).toBe(false)
    expect(contractInput.safeParse({ ...base, startDate: '2026-06-01', endDate: '2026-06-01' }).success).toBe(true)
  })
  test('accepts fixed placement fees as decimal strings or numbers only', () => {
    expect(contractInput.safeParse({ ...base, placementFee: '12500.50' }).success).toBe(true)
    expect(contractInput.safeParse({ ...base, placementFee: 12500.5 }).success).toBe(true)
    expect(contractInput.safeParse({ ...base, placementFee: '12,500' }).success).toBe(false)
    expect(contractInput.safeParse({ ...base, placementFee: -1 }).success).toBe(false)
  })
  test('patch does not re-apply defaults (a notes-only patch must not reset status)', () => {
    expect(contractPatch.parse({ notes: 'renewal discussed' })).toEqual({ notes: 'renewal discussed' })
    expect(contractPatch.safeParse({ status: 'void' }).success).toBe(false)
  })
})

describe('rate card input', () => {
  test('needs at least one line with a role, unit and decimal bill rate', () => {
    expect(rateCardInput.safeParse({ name: '2026 rates', effectiveFrom: '2026-01-01', lines: [] }).success).toBe(false)
    expect(rateCardInput.safeParse({ name: '2026 rates', effectiveFrom: '2026-01-01', lines: [{ roleTitle: 'Java Developer', unit: 'month', billRate: '1800.00' }] }).success).toBe(true)
    expect(rateCardInput.safeParse({ name: '2026 rates', effectiveFrom: '2026-01-01', lines: [{ roleTitle: 'Java Developer', unit: 'week', billRate: '1800.00' }] }).success).toBe(false)
    expect(rateCardInput.safeParse({ name: '2026 rates', effectiveFrom: '01/01/2026', lines: [{ roleTitle: 'Java Developer', unit: 'month', billRate: '1800' }] }).success).toBe(false)
  })
  test('overtime multipliers stay between 1× and 5×', () => {
    const line = { roleTitle: 'Welder', unit: 'hour', billRate: '45' }
    expect(rateCardInput.safeParse({ name: 'OT card', effectiveFrom: '2026-01-01', lines: [{ ...line, overtimeMultiplier: 1.5 }] }).success).toBe(true)
    expect(rateCardInput.safeParse({ name: 'OT card', effectiveFrom: '2026-01-01', lines: [{ ...line, overtimeMultiplier: 0.5 }] }).success).toBe(false)
  })
})

describe('purchase order input', () => {
  test('defaults to open with an 80% alert threshold', () => {
    expect(purchaseOrderInput.parse({ clientId: CLIENT, poNumber: 'PO-1', amount: '250000', currency: 'aed' })).toMatchObject({ status: 'open', alertThresholdPercent: 80, currency: 'AED' })
  })
  test('rejects a blank PO number or a non-numeric amount', () => {
    expect(purchaseOrderInput.safeParse({ clientId: CLIENT, poNumber: '', amount: '1', currency: 'AED' }).success).toBe(false)
    expect(purchaseOrderInput.safeParse({ clientId: CLIENT, poNumber: 'PO-1', amount: 'ten', currency: 'AED' }).success).toBe(false)
  })
})

describe('project input', () => {
  const base = { name: 'Refinery shutdown 2026', clientId: CLIENT, legalEntityId: ENTITY, engagementType: 'contract_staffing', currency: 'sar' }
  test('defaults to planned and upper-cases the currency', () => {
    expect(projectInput.parse(base)).toMatchObject({ status: 'planned', currency: 'SAR' })
  })
  test('requires one of the eight engagement models and ordered dates', () => {
    expect(projectInput.safeParse({ ...base, engagementType: 'freelance' }).success).toBe(false)
    expect(projectInput.safeParse({ ...base, startDate: '2026-03-01', endDate: '2026-02-01' }).success).toBe(false)
  })
  test('patch keeps only the fields sent', () => {
    expect(projectPatch.parse({ status: 'on_hold' })).toEqual({ status: 'on_hold' })
  })
})
