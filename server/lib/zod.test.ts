import { z } from 'zod'
import { describe, expect, test } from 'vitest'
import { patchSchema } from './zod.js'

describe('patchSchema', () => {
  const full = z.object({ name: z.string().min(2), status: z.enum(['draft', 'active']).default('draft'), active: z.boolean().default(true), note: z.string().nullish() })
  test('leaves untouched fields out instead of filling in their defaults', () => {
    expect(patchSchema(full).parse({ note: 'x' })).toEqual({ note: 'x' })
    expect(full.partial().parse({ note: 'x' })).toMatchObject({ status: 'draft', active: true }) // the zod 4 behaviour being avoided
  })
  test('still validates the fields that are present', () => {
    expect(patchSchema(full).safeParse({ status: 'archived' }).success).toBe(false)
    expect(patchSchema(full).parse({ active: false, name: 'ok' })).toEqual({ active: false, name: 'ok' })
  })
})
