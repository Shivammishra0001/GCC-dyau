import { describe, expect, it } from 'vitest'
import { scoreCandidate } from './matching.js'

const job = { id: 'j', title: 'Senior Payroll Specialist', slug: 'senior-payroll-specialist', status: 'published', location: 'Dubai, UAE', category: null, description: '', responsibilities: null, required_skills: ['Workday', 'Payroll'], preferred_skills: ['Excel'], min_experience_years: '5', technologies: [], education: [], department: null }
const req = { mandatorySkills: ['Workday', 'Payroll'], preferredSkills: ['Excel'], minExperienceYears: 5, competencies: [], domain: [] }
const base = { id: 'c', reference: 'GCC-CAN-000001', full_name: 'A', email: 'a@example.com', current_designation: 'Payroll Specialist', current_company: null, total_experience_years: '6', location: 'Dubai', city: null, country: 'UAE', preferred_location: null, candidate_status: 'new', notice_period: null, skills: ['workday', 'payroll'], skill_sources: { workday: 'form', payroll: 'extracted' }, titles: ['Payroll Officer'], resume_id: 'r', raw_text: 'Advanced Excel reporting', vector: null, application_id: null, application_status: null }

describe('scoreCandidate (explainable JD matching)', () => {
  it('credits listed skills fully, CV-text mentions partially, and explains each', () => {
    const m = scoreCandidate(job, req, null, base)
    const mand = m.dimensions.find((d) => d.key === 'mandatory_skills')!
    expect(mand.score).toBe(100)
    expect(mand.evidence.map((e) => e.status)).toEqual(['matched', 'matched'])
    expect(mand.evidence[0].evidence).toContain('form')
    const pref = m.dimensions.find((d) => d.key === 'preferred_skills')!
    expect(pref.score).toBe(50)
    expect(pref.evidence[0].status).toBe('partial')
  })

  it('scores experience against the minimum and location against the job city', () => {
    const m = scoreCandidate(job, req, null, base)
    expect(m.dimensions.find((d) => d.key === 'experience')!.score).toBe(100)
    expect(m.dimensions.find((d) => d.key === 'location')!.evidence[0].status).toBe('matched')
    expect(m.dimensions.find((d) => d.key === 'title')!.score).toBe(100)
  })

  it('leaves unavailable dimensions out of the weighted overall instead of counting them as zero', () => {
    const withSemantic = scoreCandidate(job, req, null, base)
    const semantic = withSemantic.dimensions.find((d) => d.key === 'semantic')!
    expect(semantic.available).toBe(false)
    expect(withSemantic.overall).toBeGreaterThanOrEqual(90)
  })

  it('marks missing data as unverified rather than failing the candidate silently', () => {
    const m = scoreCandidate(job, req, null, { ...base, total_experience_years: null, location: null, country: null, titles: [], current_designation: null })
    expect(m.dimensions.find((d) => d.key === 'experience')!.evidence[0].status).toBe('unverified')
    expect(m.dimensions.find((d) => d.key === 'location')!.evidence[0].status).toBe('unverified')
    expect(m.dimensions.find((d) => d.key === 'title')!.evidence[0].status).toBe('unverified')
  })
})
