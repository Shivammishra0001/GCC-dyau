import { describe, expect, it } from 'vitest'
import { guardAgainstInvention, heuristicTranslate } from './nlSearch.js'

describe('heuristicTranslate (no-AI fallback for natural-language search)', () => {
  it('extracts minimum years, a GCC city and skills from a recruiter sentence', () => {
    const r = heuristicTranslate('payroll specialist in Dubai with 5+ years and Workday')
    expect(r.source).toBe('heuristic')
    expect(r.filters.minExperience).toBe(5)
    expect(r.filters.location).toBe('Dubai')
    expect(r.filters.skills).toEqual(['workday'])
    expect(r.filters.q).toContain('payroll specialist')
    expect(r.filters.sort).toBe('relevance')
  })

  it('maps a year range and a country word', () => {
    const r = heuristicTranslate('finance managers 3-7 years experience based in Saudi Arabia')
    expect(r.filters.minExperience).toBe(3)
    expect(r.filters.maxExperience).toBe(7)
    expect(r.filters.country).toBe('Saudi Arabia')
  })

  it('recognises immediate availability and never invents filters it did not see', () => {
    const r = heuristicTranslate('immediate joiners')
    expect(r.filters.noticePeriod).toEqual(['immediate'])
    expect(r.filters.skills).toBeUndefined()
    expect(r.filters.location).toBeUndefined()
  })

  it('always produces filters that pass the server schema', () => {
    for (const t of ['', 'x', 'anyone at all?!', "'; DROP TABLE candidates; --"]) expect(() => heuristicTranslate(t)).not.toThrow()
  })
})

describe('guardAgainstInvention (AI output must be traceable to the request)', () => {
  const base = { keywords: null, skillsAll: null, skillsAny: null, minExperienceYears: null, maxExperienceYears: null, location: null, country: null, designation: null, company: null, industry: null, education: null, certification: null, noticePeriod: null, status: null, notes: null }
  it('drops a notice period, years or location the recruiter never mentioned and says so', () => {
    const { out, dropped } = guardAgainstInvention({ ...base, noticePeriod: ['immediate'], minExperienceYears: 5, location: 'Riyadh', skillsAll: ['Workday', 'SAP'] }, 'HCM consultant in Dubai with Workday')
    expect(out.noticePeriod).toBeNull()
    expect(out.minExperienceYears).toBeNull()
    expect(out.location).toBeNull()
    expect(out.skillsAll).toEqual(['Workday'])
    expect(dropped).toEqual(expect.arrayContaining(['notice period', 'minimum experience', 'location', 'skills']))
  })
  it('keeps values that are grounded in the text', () => {
    const { out, dropped } = guardAgainstInvention({ ...base, noticePeriod: ['immediate', '15_days', '30_days'], minExperienceYears: 5, location: 'Dubai', designation: 'HCM consultant' }, 'HCM consultant in Dubai with at least 5 years, available within a month')
    expect(dropped).toEqual([])
    expect(out.location).toBe('Dubai')
    expect(out.noticePeriod).toHaveLength(3)
  })
})
