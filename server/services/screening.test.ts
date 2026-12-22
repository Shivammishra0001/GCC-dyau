import { describe, expect, it } from 'vitest'
import { analyseJob, defaultWeights, deterministicEvaluation } from './screening.js'
import { heuristicStructure } from './extraction.js'
import { render } from './email.js'
import { canTransition, explainBlocked } from './workflow.js'
import { suggestSlots } from './google.js'

const job = { title: 'Senior Node.js Engineer', category: 'Technology', description: 'Build APIs with Node.js, TypeScript and PostgreSQL. Docker and AWS experience preferred.', responsibilities: 'Own the backend services.', required_skills: ['Node.js', 'TypeScript', 'PostgreSQL'], preferred_skills: ['Docker', 'AWS'], min_experience_years: 4 }

describe('deterministic screening', () => {
  it('scores a strong resume higher than a weak one and explains itself', () => {
    const req = analyseJob(job)
    const strong = `Jane Doe\njane@example.com\n+91 98765 43210\nSenior Backend Engineer, 2018 - Present\nBuilt Node.js and TypeScript services on PostgreSQL, deployed with Docker on AWS.\nAWS Certified Developer.\nProjects: payments platform migration.`
    const weak = `John Smith\nRetail associate 2022 - 2023. Customer service, cash handling.`
    const s = deterministicEvaluation(strong, heuristicStructure(strong, req.mandatorySkills), req, defaultWeights)
    const w = deterministicEvaluation(weak, heuristicStructure(weak, req.mandatorySkills), req, defaultWeights)
    expect(s.overallScore).toBeGreaterThan(w.overallScore)
    expect(s.overallScore).toBeGreaterThanOrEqual(60)
    expect(w.overallScore).toBeLessThan(40)
    expect(s.matched.map((m) => m.requirement.toLowerCase())).toEqual(expect.arrayContaining(['node.js', 'typescript', 'postgresql']))
    expect(w.missing.length).toBeGreaterThan(0)
    expect(s.humanVerification.length).toBeGreaterThan(0)
    expect(s.interviewQuestions.length).toBeGreaterThan(0)
  })
  it('never reads protected characteristics', () => {
    const req = analyseJob(job)
    const text = 'Jane, age 52, married, Hindu. Node.js TypeScript PostgreSQL 2015 - Present.'
    const e = deterministicEvaluation(text, heuristicStructure(text), req, defaultWeights)
    const dump = JSON.stringify(e).toLowerCase()
    expect(dump).not.toMatch(/married|hindu|age 52/)
  })
})

describe('resume structure extraction', () => {
  it('finds contact details, skills and experience span', () => {
    const s = heuristicStructure('A. Person\nmail: a.person@example.org\nPhone +971 50 123 4567\nlinkedin.com/in/aperson\nSkills: React, Node.js, SQL\nSoftware Engineer Jan 2019 – Present')
    expect(s.emails).toContain('a.person@example.org')
    expect(s.phones.length).toBe(1)
    expect(s.skills).toEqual(expect.arrayContaining(['react', 'node.js', 'sql']))
    expect(s.totalExperienceYears).toBeGreaterThanOrEqual(6)
  })
})

describe('email templates', () => {
  it('substitutes variables and leaves unknown ones blank', () => {
    expect(render('Hi {{candidate_name}}, re {{job_title}} {{missing}}', { candidate_name: 'A', job_title: 'B' })).toBe('Hi A, re B ')
  })
})

describe('pipeline rules', () => {
  it('blocks shortlisting without a decision and hiring from new', () => {
    expect(canTransition('new', 'shortlisted')).toBe(false)
    expect(canTransition('new', 'hired')).toBe(false)
    expect(canTransition('shortlisted', 'interviewing')).toBe(true)
    expect(canTransition('interviewed', 'hired')).toBe(true)
    expect(explainBlocked('reviewing', 'shortlisted')).toMatch(/Approve decision/)
  })
})

describe('slot suggestion', () => {
  it('skips busy intervals and respects working hours', () => {
    const from = new Date('2026-12-01T00:00:00Z') // Monday
    const slots = suggestSlots({ from, days: 1, durationMin: 60, busy: [{ start: '2026-12-01T04:00:00Z', end: '2026-12-01T06:00:00Z' }], workingHours: { days: [1, 2, 3, 4, 5], start: '09:30', end: '12:00' }, timezone: 'UTC', stepMin: 30, limit: 20 })
    expect(slots.length).toBeGreaterThan(0)
    for (const s of slots) {
      const st = new Date(s.start).getTime()
      expect(st >= Date.parse('2026-12-01T06:00:00Z') || new Date(s.end).getTime() <= Date.parse('2026-12-01T04:00:00Z')).toBe(true)
    }
  })
})
