import { describe, expect, test } from 'vitest'
import { CHANNELS, creditSplit, ENGAGEMENT_TYPES, placementInput, placementPatch } from './attribution.js'

describe('placement credit split', () => {
  test('accepts splits that add up to 100', () => {
    expect(creditSplit.safeParse({ sourcing: 50, closing: 50 }).success).toBe(true)
    expect(creditSplit.safeParse({ sourcing: 0, closing: 100 }).success).toBe(true)
  })
  test('rejects splits that do not add up to 100, fractions and negatives', () => {
    expect(creditSplit.safeParse({ sourcing: 60, closing: 50 }).success).toBe(false)
    expect(creditSplit.safeParse({ sourcing: 33.3, closing: 66.7 }).success).toBe(false)
    expect(creditSplit.safeParse({ sourcing: -10, closing: 110 }).success).toBe(false)
  })
})

describe('placement input', () => {
  test('defaults to a permanent 50/50 placement', () => {
    const p = placementInput.parse({ candidateId: '2f1c0b1e-3f3a-4f47-9b7b-6e1d2b0c9a11' })
    expect(p.engagementType).toBe('permanent')
    expect(p.creditSplit).toEqual({ sourcing: 50, closing: 50 })
  })
  test('only knows the eight engagement models from BUSINESS_RULES R3', () => {
    expect(ENGAGEMENT_TYPES).toHaveLength(8)
    expect(placementInput.safeParse({ candidateId: '2f1c0b1e-3f3a-4f47-9b7b-6e1d2b0c9a11', engagementType: 'freelance' }).success).toBe(false)
  })
  test('patch accepts partial updates with a reason', () => {
    expect(placementPatch.parse({ status: 'started', reason: 'start confirmed' })).toMatchObject({ status: 'started' })
    expect(placementPatch.safeParse({ status: 'lost' }).success).toBe(false)
  })
})

test('acquisition channels cover every intake path', () => {
  expect(CHANNELS).toEqual(expect.arrayContaining(['website', 'job_application', 'referral', 'recruiter_upload', 'import', 'enquiry']))
})
