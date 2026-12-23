import { describe, expect, it } from 'vitest'
import { candidateFilters, compileFilters } from './candidates.js'

describe('compileFilters', () => {
  it('excludes merged and archived candidates by default', () => {
    const { where, params } = compileFilters(candidateFilters.parse({}))
    expect(where).toContain('c.merged_into IS NULL')
    expect(where).toContain("c.candidate_status <> 'archived'")
    expect(params).toEqual([])
  })

  it('keeps archived rows when the archived status is explicitly requested', () => {
    const { where } = compileFilters(candidateFilters.parse({ status: ['archived'] }))
    expect(where).not.toContain("c.candidate_status <> 'archived'")
  })

  it('separates WHERE parameters from the relevance-sort parameter', () => {
    const f = candidateFilters.parse({ q: 'backend engineer', sort: 'relevance', skills: ['Python'] })
    const { where, params, whereParamCount, order } = compileFilters(f)
    expect(whereParamCount).toBe(3) // like, tsquery, skills array
    expect(params).toHaveLength(4) // + the ts_rank query text
    expect(order).toContain('ts_rank')
    expect(order).toContain(`$${params.length}`)
    expect(where).toContain('$1')
    expect(where).toContain('$3::text[]')
    expect(where).not.toContain('$4')
  })

  it('canonicalises skill aliases and uses parameters, never string interpolation of user input', () => {
    const { where, params } = compileFilters(candidateFilters.parse({ anySkills: ['NodeJS', "x'); DROP TABLE candidates; --"] }))
    expect(where).not.toContain('DROP TABLE')
    expect(params[0]).toEqual(['node.js', "x'); drop table candidates; --"])
  })

  it('numbers parameters from startIndex so callers can prepend their own', () => {
    const { where, params } = compileFilters(candidateFilters.parse({ location: 'Dubai', minExperience: 5 }), 3)
    expect(where).toContain('$3')
    expect(where).toContain('$4')
    expect(where).not.toContain('$1')
    expect(params).toEqual([5, '%Dubai%'])
  })

  it('rejects unknown filter keys and out-of-range pages at the boundary', () => {
    expect(() => candidateFilters.parse({ page: 0 })).toThrow()
    expect(() => candidateFilters.parse({ limit: 1000 })).toThrow()
    expect(() => candidateFilters.parse({ status: ['bogus'] })).toThrow()
  })
})
