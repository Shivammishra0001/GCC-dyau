import { describe, expect, it } from 'vitest'
import { heuristicStructure } from '../extraction.js'
import { canonicalSkill, cleanExtraction, computeExperienceYears, extractionSchema, fromHeuristic, normalizeCompany, normalizeExtraction, normalizeTitle, parseDateish, toLegacyStructured } from './aiExtraction.js'

const base = extractionSchema.parse(cleanExtraction({}))

describe('CV extraction normalisation (deterministic, never invents)', () => {
  it('parses the date formats CVs actually use', () => {
    expect(parseDateish('2021')).toBe('2021-01-01')
    expect(parseDateish('2021-03')).toBe('2021-03-01')
    expect(parseDateish('Mar 2021')).toBe('2021-03-01')
    expect(parseDateish('September 2019')).toBe('2019-09-01')
    expect(parseDateish('03/2021')).toBe('2021-03-01')
    expect(parseDateish('Present')).toBeNull()
    expect(parseDateish('till date')).toBeNull()
    expect(parseDateish(null)).toBeNull()
    expect(parseDateish('unknown')).toBeNull()
  })

  it('computes total experience from non-overlapping spans and treats current roles as running to now', () => {
    const now = new Date('2026-12-23T00:00:00Z')
    expect(computeExperienceYears([{ startDate: '2016-01-01', endDate: '2019-12-01', isCurrent: false }, { startDate: '2020-01-01', endDate: null, isCurrent: true }], now)).toBe(11)
    // overlapping roles are not double counted
    expect(computeExperienceYears([{ startDate: '2018-01-01', endDate: '2020-01-01', isCurrent: false }, { startDate: '2019-01-01', endDate: '2021-01-01', isCurrent: false }], now)).toBe(3)
    expect(computeExperienceYears([{ startDate: null, endDate: null, isCurrent: false }], now)).toBeNull()
  })

  it('canonicalises skills, titles and company names', () => {
    expect(canonicalSkill('NodeJS')).toBe('node.js')
    expect(canonicalSkill('Oracle Fusion HCM')).toBe('oracle hcm')
    expect(canonicalSkill('  Workday HCM ')).toBe('workday')
    expect(canonicalSkill('Data Migration.')).toBe('data migration')
    expect(normalizeTitle('Sr. Finance Mgr')).toBe('senior finance manager')
    expect(normalizeCompany('Emirates NBD Bank PJSC Ltd.')).toBe('emirates nbd bank pjsc')
    expect(normalizeCompany('Acme Technologies Pvt. Ltd')).toBe('acme')
  })

  it('cleanExtraction repairs small-model slips without adding information', () => {
    const parsed = extractionSchema.parse(cleanExtraction({ fullName: '  Asha Rao ', totalExperienceYears: '7.3', skills: ['SQL', { name: 'Workday', kind: 'tool' }, { name: '' }, null], experience: [{ title: 'Analyst', start: 2019 }, { title: null, company: null }], education: [{ degree: 'B.Com', yearEnd: '2012' }], confidence: { currentDesignation: 'certain' } }))
    expect(parsed.fullName).toBe('Asha Rao')
    expect(parsed.totalExperienceYears).toBe(7.5)
    expect(parsed.skills).toEqual([{ name: 'SQL', kind: 'technical', evidence: null }, { name: 'Workday', kind: 'tool', evidence: null }])
    expect(parsed.experience).toHaveLength(1)
    expect(parsed.education[0].yearEnd).toBe(2012)
    expect(parsed.confidence.currentDesignation).toBe('medium')
  })

  it('normalises an AI extraction: current role, computed years, linkedin, deduped skills', () => {
    const e = extractionSchema.parse(cleanExtraction({
      ...base,
      links: ['https://www.linkedin.com/in/asha-rao', 'https://github.com/asha'],
      skills: [{ name: 'Oracle HCM Cloud', kind: 'technical' }, { name: 'oracle hcm', kind: 'technical' }, { name: 'English', kind: 'language' }],
      experience: [
        { title: 'HCM Consultant', company: 'Deloitte Middle East', start: 'Jan 2022', end: 'Present', evidence: 'HCM Consultant, Deloitte (Jan 2022 – Present)' },
        { title: 'Analyst', company: 'Infosys Ltd', start: '2018', end: '2021' },
      ],
      confidence: { currentDesignation: 'high', currentCompany: 'high', totalExperienceYears: 'low', experience: 'high', skills: 'high', education: 'medium' },
    }))
    const n = normalizeExtraction(e, 'ai', new Date('2026-12-23T00:00:00Z'))
    expect(n.currentDesignation).toBe('HCM Consultant')
    expect(n.currentCompany).toBe('Deloitte Middle East')
    expect(n.currentCompanyNormalized).toBe('deloitte middle east')
    expect(n.linkedin).toBe('https://www.linkedin.com/in/asha-rao')
    expect(n.skills.map((s) => s.skill)).toEqual(['oracle hcm', 'english'])
    expect(n.experience[0].isCurrent).toBe(true)
    expect(n.experience[0].startDate).toBe('2022-01-01')
    expect(n.experience[1].endDate).toBe('2021-01-01')
    expect(n.totalExperienceYears).toBe(8) // 2018-01..2021-01 (3y) + 2022-01..2026-12 (~5y)
    expect(n.experienceYearsSource).toBe('computed')
    expect(n.confidence.totalExperienceYears).toBe('medium')
    const legacy = toLegacyStructured(n)
    expect(legacy.skills).toEqual(['Oracle HCM Cloud'])
    expect(legacy.experience[0].end).toBe('present')
  })

  it('lifts the heuristic extractor into the same shape at low confidence', () => {
    const s = heuristicStructure('Asha Rao\nasha@example.com\nSkills: Python, SQL, Workday\n8 years of experience')
    const e = fromHeuristic(s)
    const n = normalizeExtraction(e, 'heuristic')
    expect(n.source).toBe('heuristic')
    expect(Object.values(n.confidence).every((v) => v === 'low')).toBe(true)
    expect(n.skills.length).toBeGreaterThan(0)
  })
})
