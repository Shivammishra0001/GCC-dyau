import { describe, expect, test } from 'vitest'
import { legalEntityInput, scopeClause } from './org.js'

describe('organisation', () => {
  test('scope clause is a no-op for unrestricted users and parameterised otherwise', () => {
    const p1: unknown[] = ['x']
    expect(scopeClause('e.legal_entity_id', [], p1)).toBe('TRUE')
    expect(p1).toEqual(['x'])
    const p2: unknown[] = []
    expect(scopeClause('e.legal_entity_id', ['a', 'b'], p2)).toBe('e.legal_entity_id = ANY($1::uuid[])')
    expect(p2).toEqual([['a', 'b']])
  })

  test('entity input normalises country and currency and rejects bad codes', () => {
    const ok = legalEntityInput.parse({ code: 'DY-IN', name: 'Dyau India', country: 'in', currency: 'inr' })
    expect(ok.country).toBe('IN'); expect(ok.currency).toBe('INR'); expect(ok.timezone).toBe('Asia/Kolkata'); expect(ok.isActive).toBe(true)
    expect(legalEntityInput.safeParse({ code: 'dy in', name: 'x', country: 'IN', currency: 'INR' }).success).toBe(false)
    expect(legalEntityInput.safeParse({ code: 'DY', name: 'Dyau', country: 'IND', currency: 'INR' }).success).toBe(false)
  })
})
