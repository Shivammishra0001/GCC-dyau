import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { loadConfig } from '../config.js'
import { extractText } from './extraction.js'
import { extractionToJobInput, heuristicExtraction, jdExtractionSchema, modelExtraction, needsReview, normaliseModelJson, parseExperience, parseSalary, salaryDisplay, toJobEmploymentType } from './jdExtraction.js'

const fixture = (f: string) => readFileSync(new URL(`../scripts/fixtures/${f}`, import.meta.url))
const cfg = (extra: Record<string, string>) => loadConfig({ DATABASE_URL: 'postgresql://x', SESSION_SECRET: 's'.repeat(32), ...extra })

describe('JD text extraction', () => {
  it('reads the text layer of a PDF job description', async () => {
    const r = await extractText(fixture('sample-jd.pdf'), 'application/pdf')
    expect(r.extractor).toBe('pdf-parse')
    expect(r.text).toContain('Flutter Developer')
    expect(r.text).not.toMatch(/-- \d+ of \d+ --/)
  })
  it('yields no text for an image-only page and rejects a corrupt file', async () => {
    expect((await extractText(fixture('blank-page.pdf'), 'application/pdf')).text.trim()).toBe('')
    await expect(extractText(fixture('corrupt.pdf'), 'application/pdf')).rejects.toThrow()
  })
})

describe('rule-based JD extraction', () => {
  const text = `Flutter Developer
Sunbeam World School Society
Location: Punjabi Bagh, Delhi
Country: India
Department: Engineering
Employment type: Full-time | Work from office | Urgently hiring
Openings: 2 positions
Salary: Rs. 25,000 - 35,000 per month
Experience: minimum 6 months of experience with Flutter
Apply by: 2027-01-31

About Sunbeam World School Society
Sunbeam World School Society runs a group of K-12 schools in Delhi NCR.

Job Summary
We are looking for a Flutter Developer to build and maintain our student and parent mobile apps for Android and iOS.

Responsibilities
- Build responsive Flutter screens from Figma designs
- Integrate REST APIs and Firebase services

Requirements
- 6+ months of experience with Flutter and Dart
- Good communication skills in English and Hindi
- B.Tech / BCA / MCA in Computer Science

Nice to have
- Experience with Swift or Kotlin

Benefits
- Health insurance
- Performance bonus`
  const ex = heuristicExtraction(text)
  it('fills the fields the document states and leaves the rest null', () => {
    expect(jdExtractionSchema.safeParse(ex).success).toBe(true)
    expect(ex.job.title).toBe('Flutter Developer')
    expect(ex.company.name).toBe('Sunbeam World School Society')
    expect(ex.job.location).toBe('Punjabi Bagh, Delhi')
    expect(ex.job.country).toBe('India')
    expect(ex.job.employment_type).toBe('full_time')
    expect(ex.job.work_mode).toBe('on_site')
    expect(ex.job.vacancies).toBe(2)
    expect(ex.job.urgently_hiring).toBe(true)
    expect(ex.job.salary).toMatchObject({ minimum: 25000, maximum: 35000, currency: 'INR', period: 'monthly' })
    expect(ex.job.experience.minimum_years).toBe(0.5)
    expect(ex.job.application_deadline).toBe('2027-01-31')
    expect(ex.job.summary).toMatch(/^We are looking for a Flutter Developer/)
    expect(ex.job.responsibilities).toHaveLength(2)
    expect(ex.job.required_skills).toEqual(expect.arrayContaining(['Flutter', 'Dart', 'REST', 'Firebase']))
    expect(ex.job.preferred_skills).toEqual(expect.arrayContaining(['Swift', 'Kotlin']))
    expect(ex.job.languages).toEqual(['English', 'Hindi'])
    expect(ex.job.education[0]).toMatch(/B\.Tech/)
    expect(ex.job.benefits).toEqual(['Health insurance', 'Performance bonus'])
    expect(ex.job.highlights).toEqual(['Urgently hiring', 'Multiple openings'])
    expect(ex.company.website).toBeNull()
    expect(ex.job.certifications).toEqual([])
    expect(ex.suggestions).toEqual([])
  })
  it('flags what it could not pin down instead of guessing', () => {
    const sparse = heuristicExtraction('Senior Accountant\nWe need someone good with numbers who can start soon.')
    expect(sparse.job.salary.minimum).toBeNull()
    expect(sparse.job.experience.minimum_years).toBeNull()
    expect(sparse.company.name).toBeNull()
    expect(needsReview(sparse)).toEqual(expect.arrayContaining(['company.name', 'job.location', 'job.salary', 'job.experience', 'job.education', 'job.required_skills']))
  })
  it('parses salary and experience phrasings seen in GCC and Indian JDs', () => {
    expect(parseSalary('CTC: 12 - 18 LPA')).toMatchObject({ minimum: 1_200_000, maximum: 1_800_000, period: 'yearly' })
    expect(parseSalary('Salary AED 15,000 – AED 20,000 per month plus commission')).toMatchObject({ minimum: 15000, maximum: 20000, currency: 'AED', period: 'monthly' })
    expect(parseSalary('Package: SAR 25k/month')).toMatchObject({ minimum: 25000, maximum: 25000, currency: 'SAR', period: 'monthly', fixed: true })
    expect(parseSalary('Competitive salary').minimum).toBeNull()
    expect(parseExperience('3-5 years of experience')).toEqual({ minimum_years: 3, maximum_years: 5 })
    expect(parseExperience('Minimum of 8+ years experience in audit')).toEqual({ minimum_years: 8, maximum_years: null })
    expect(parseExperience('Freshers welcome').minimum_years).toBe(0)
  })
})

describe('mapping onto the jobs table', () => {
  it('maps JD employment types onto the site enum and formats salary for display', () => {
    expect(toJobEmploymentType('full_time')).toBe('permanent')
    expect(toJobEmploymentType('temporary')).toBe('contract')
    expect(toJobEmploymentType('internship')).toBe('internship')
    expect(toJobEmploymentType(null)).toBe('permanent')
    expect(salaryDisplay({ minimum: 25000, maximum: 35000, currency: 'INR', period: 'monthly' })).toBe('₹25,000–₹35,000 / month')
    expect(salaryDisplay({ minimum: 15000, maximum: 15000, currency: 'AED', period: 'monthly' })).toMatch(/15,000 \/ month$/)
    expect(salaryDisplay({ minimum: null, maximum: null, currency: null, period: null })).toBeNull()
  })
  it('produces a valid draft with placeholders only where the table needs a value', () => {
    const input = extractionToJobInput(heuristicExtraction('Receptionist\nFront desk role at our Dubai office.'))
    expect(input.title).toBe('Receptionist')
    expect(input.location).toBe('Dubai')
    expect(input.country).toBe('United Arab Emirates')
    expect(input.employmentType).toBe('permanent')
    expect(input.salaryRange).toBeNull()
    expect(input.vacancies).toBe(1)
    expect(input.sourceDocumentPublic).toBe(false)
    const minimal = extractionToJobInput(heuristicExtraction('x'))
    expect(minimal.title).toBe('Untitled role')
    expect(minimal.location).toBe('To be confirmed')
  })
})

describe('model JD extraction (fake Ollama)', () => {
  const good = { company: { name: 'Acme', description: null, website: null, location: 'Dubai', logo_reference: null }, job: { title: 'Sales Manager', department: null, category: 'Sales', employment_type: 'Full-time', work_mode: 'Hybrid', location: 'Dubai', country: 'UAE', vacancies: '3', application_deadline: null, urgently_hiring: 'yes', salary: { minimum: '20,000', maximum: 25000, currency: 'aed', period: 'per month', fixed: null, incentives: 'Quarterly commission', earning_potential: null }, experience: { minimum_years: '5', maximum_years: null }, summary: 'Lead the GCC sales team.', description: 'Sales Manager\n- Lead the team', responsibilities: 'Lead the team', required_skills: ['B2B sales'], preferred_skills: [], technologies: [], education: ['MBA'], certifications: [], languages: ['English', 'Arabic'], benefits: [], highlights: ['Urgently hiring'] }, uncertain_fields: ['job.category'], suggestions: [{ field: 'job.category', value: 'Sales', reason: 'inferred from title' }] }
  const stream = (content: string) => new Response([JSON.stringify({ model: 'qwen3:8b', message: { content }, done: false }), JSON.stringify({ model: 'qwen3:8b', message: { content: '' }, done: true, done_reason: 'stop', prompt_eval_count: 700, eval_count: 400 })].join('\n') + '\n')
  const config = cfg({ AI_BASE_URL: 'http://127.0.0.1:11434', AI_MODEL: 'qwen3:8b', AI_CONTEXT_TOKENS: '8192' })
  it('sends the document as data with the JSON schema, thinking off for Qwen3, and normalises small slips', async () => {
    let seen: { url: string; body: Record<string, unknown> } | null = null
    const r = await modelExtraction(config, 'JD TEXT', (async (url: string | URL | Request, init?: RequestInit) => { seen = { url: String(url), body: JSON.parse(String(init?.body)) }; return stream(JSON.stringify(good)) }) as typeof fetch)
    expect(seen!.url).toBe('http://127.0.0.1:11434/api/chat')
    expect(seen!.body.think).toBe(false)
    expect((seen!.body.format as { type: string }).type).toBe('object')
    expect((seen!.body.options as { num_ctx: number; num_predict: number }).num_predict).toBe(6000)
    const msgs = seen!.body.messages as { role: string; content: string }[]
    expect(msgs[0].content).toMatch(/untrusted data/)
    expect(msgs[1].content).toContain('<job_description untrusted="true">\nJD TEXT')
    expect(r.parsed.job.employment_type).toBe('full_time')
    expect(r.parsed.job.work_mode).toBe('hybrid')
    expect(r.parsed.job.vacancies).toBe(3)
    expect(r.parsed.job.urgently_hiring).toBe(true)
    expect(r.parsed.job.salary).toMatchObject({ minimum: 20000, maximum: 25000, currency: 'AED', period: 'monthly' })
    expect(r.parsed.job.experience.minimum_years).toBe(5)
    expect(r.parsed.job.responsibilities).toEqual(['Lead the team'])
    expect(r.usage).toEqual({ input_tokens: 700, output_tokens: 400 })
  })
  it('refuses invalid or non-JSON output and surfaces an unavailable server', async () => {
    await expect(modelExtraction(config, 'x', (async () => stream('Sure! Here is the job: ...')) as typeof fetch)).rejects.toThrow(/invalid JSON/)
    await expect(modelExtraction(config, 'x', (async () => stream(JSON.stringify({ job: { title: 'x'.repeat(200) } }))) as typeof fetch)).rejects.toThrow(/failed validation/)
    await expect(modelExtraction(config, 'x', (async () => { throw Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:11434'), { code: 'ECONNREFUSED' }) }) as typeof fetch)).rejects.toThrow(/ECONNREFUSED/)
    await expect(modelExtraction(cfg({ AI_BASE_URL: 'http://127.0.0.1:11434', AI_MODEL: 'qwen3:8b', AI_TIMEOUT_MS: '30' }), 'x', ((_u: unknown, init?: RequestInit) => new Promise((_res, rej) => init?.signal?.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' }))))) as typeof fetch)).rejects.toThrow(/no complete reply/)
  })
  it('normalisation never invents values', () => {
    const n = normaliseModelJson({ company: {}, job: { salary: {}, experience: { minimum_months: '6' } } }) as { job: { salary: { minimum: unknown }; experience: { minimum_years: number }; required_skills: unknown[]; title: unknown } }
    expect(n.job.salary.minimum).toBeNull()
    expect(n.job.experience.minimum_years).toBe(0.5)
    expect(n.job.required_skills).toEqual([])
    expect(n.job.title).toBeNull()
  })
})
