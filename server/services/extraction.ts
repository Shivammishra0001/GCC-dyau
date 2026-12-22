import { PDFParse } from 'pdf-parse'
import mammoth from 'mammoth'
import type { Queryable } from '../db/pool.js'

/**
 * Resume text + structure extraction. The original file is never modified; results live in
 * resume_extractions. Document content is treated as untrusted data everywhere downstream.
 */
export type Structured = {
  fullName: string | null
  emails: string[]
  phones: string[]
  links: string[]
  skills: string[]
  tools: string[]
  certifications: string[]
  education: { institution?: string; degree?: string; year?: string }[]
  experience: { title?: string; company?: string; start?: string; end?: string; summary?: string }[]
  projects: { name?: string; summary?: string }[]
  achievements: string[]
  totalExperienceYears: number | null
}

export async function extractText(buffer: Buffer, mime: string): Promise<{ text: string; extractor: string }> {
  if (mime === 'application/pdf') {
    const parser = new PDFParse({ data: buffer })
    try {
      const r = await parser.getText()
      return { text: normalise(r.text), extractor: 'pdf-parse' }
    } finally {
      await parser.destroy().catch(() => {})
    }
  }
  if (mime.includes('wordprocessingml')) {
    const r = await mammoth.extractRawText({ buffer })
    return { text: normalise(r.value), extractor: 'mammoth' }
  }
  // legacy .doc: no safe pure-JS parser; keep the file, mark as unparsed
  return { text: '', extractor: 'none' }
}

const normalise = (t: string) => t.replace(/\r/g, '').replace(/^-- \d+ of \d+ --$/gm, '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, 60_000)

/** Common skill lexicon used when the job gives no skill list. Extend freely; matching is case-insensitive whole-word. */
export const SKILL_LEXICON = ['javascript', 'typescript', 'react', 'node.js', 'node', 'python', 'java', 'kotlin', 'swift', 'go', 'rust', 'c++', 'c#', '.net', 'php', 'ruby', 'sql', 'postgresql', 'mysql', 'mongodb', 'redis', 'aws', 'azure', 'gcp', 'docker', 'kubernetes', 'terraform', 'ci/cd', 'git', 'linux', 'html', 'css', 'graphql', 'rest', 'rest api', 'microservices', 'flutter', 'dart', 'firebase', 'android', 'ios', 'react native', 'angular', 'vue', 'next.js', 'django', 'flask', 'spring boot', 'laravel', 'devops', 'jenkins', 'github', 'unit testing', 'machine learning', 'deep learning', 'nlp', 'data analysis', 'pandas', 'spark', 'tableau', 'power bi', 'excel', 'sap', 'oracle', 'salesforce', 'jira', 'agile', 'scrum', 'project management', 'product management', 'ux', 'figma', 'seo', 'digital marketing', 'accounting', 'ifrs', 'gaap', 'audit', 'tax', 'financial modelling', 'valuation', 'risk management', 'compliance', 'aml', 'kyc', 'procurement', 'supply chain', 'logistics', 'lean', 'six sigma', 'autocad', 'solidworks', 'plc', 'scada', 'hvac', 'civil engineering', 'structural', 'recruitment', 'talent acquisition', 'hr', 'payroll', 'legal', 'contracts', 'negotiation', 'sales', 'business development', 'key account management', 'customer success', 'leadership', 'team management', 'stakeholder management', 'communication', 'presentation', 'english', 'hindi', 'arabic']

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
export const hasTerm = (text: string, term: string) => new RegExp(`(^|[^a-z0-9])${escapeRe(term.toLowerCase())}([^a-z0-9]|$)`, 'i').test(text)

/** Deterministic structure extraction — used alone when no LLM key is configured, and as the baseline otherwise. */
export function heuristicStructure(text: string, extraSkills: string[] = []): Structured {
  const lower = text.toLowerCase()
  const emails = Array.from(new Set(text.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi) ?? []))
  const phones = Array.from(new Set((text.match(/\+?\d[\d\s().-]{8,}\d/g) ?? []).map((p) => p.trim()).filter((p) => p.replace(/\D/g, '').length >= 10)))
  const links = Array.from(new Set(text.match(/https?:\/\/[^\s)]+|linkedin\.com\/in\/[^\s)]+|github\.com\/[^\s)]+/gi) ?? []))
  const lexicon = Array.from(new Set([...SKILL_LEXICON, ...extraSkills.map((s) => s.toLowerCase())]))
  const skills = lexicon.filter((s) => hasTerm(lower, s))
  const certifications = Array.from(new Set((text.match(/\b(PMP|CFA|CPA|ACCA|CA|CIMA|AWS Certified[^\n,]*|Azure[^\n,]*Certified[^\n,]*|PRINCE2|ITIL|CISSP|CISA|CEH|Six Sigma[^\n,]*|Scrum Master|CSM|PSM|TOGAF|SHRM[^\n,]*|CIPD)\b/g) ?? []).map((c) => c.trim())))
  const firstLine = text.split('\n').map((l) => l.trim()).find((l) => l.length > 2 && l.length < 60 && !/@|\d{4}|resume|curriculum/i.test(l)) ?? null
  // experience years: span between earliest and latest 4-digit years in date-range patterns
  const now = new Date().getFullYear()
  const years = (text.match(/\b(19|20)\d{2}\b/g) ?? []).map(Number).filter((y) => y >= 1980 && y <= now + 1)
  // "2019 – Present" / "2019 - current" / "2019 to date" counts up to this year
  if (/\b(19|20)\d{2}\s*(?:-|–|—|to)\s*(present|current|now|date|till date|ongoing)\b/i.test(text)) years.push(now)
  let totalExperienceYears: number | null = null
  const explicit = text.match(/(\d{1,2})\+?\s*(?:years|yrs)\s+(?:of\s+)?(?:experience|exp)/i)
  if (explicit) totalExperienceYears = Number(explicit[1])
  else if (years.length >= 2) totalExperienceYears = Math.max(0, Math.min(45, Math.max(...years) - Math.min(...years)))
  const sections = splitSections(text)
  return {
    fullName: firstLine,
    emails,
    phones,
    links,
    skills,
    tools: skills.filter((s) => /aws|azure|gcp|docker|kubernetes|terraform|jira|figma|tableau|power bi|excel|sap|oracle|salesforce|autocad|solidworks/.test(s)),
    certifications,
    education: (sections.education ?? '').split('\n').filter((l) => /university|college|institute|school|b\.?(tech|sc|com|a|e)|m\.?(tech|sc|ba|com|a)|mba|phd|bachelor|master|diploma/i.test(l)).slice(0, 6).map((l) => ({ institution: l.trim().slice(0, 120) })),
    experience: (sections.experience ?? '').split(/\n(?=\S)/).filter((l) => /\b(19|20)\d{2}\b/.test(l)).slice(0, 10).map((l) => ({ summary: l.trim().slice(0, 300) })),
    projects: (sections.projects ?? '').split('\n').filter((l) => l.trim().length > 10).slice(0, 6).map((l) => ({ summary: l.trim().slice(0, 200) })),
    achievements: (text.match(/^[•\-*]\s*(?=.*\b(increased|reduced|led|delivered|achieved|improved|launched|grew|saved)\b).{10,200}$/gim) ?? []).slice(0, 8).map((l) => l.replace(/^[•\-*]\s*/, '').trim()),
    totalExperienceYears,
  }
}

function splitSections(text: string): Record<string, string> {
  const headings = ['experience', 'work experience', 'employment', 'professional experience', 'education', 'projects', 'skills', 'certifications', 'achievements', 'summary']
  const out: Record<string, string> = {}
  const lines = text.split('\n')
  let current = 'summary'
  for (const line of lines) {
    const l = line.trim().toLowerCase().replace(/[:\-–]+$/, '')
    const h = headings.find((x) => l === x || l === x + 's')
    if (h && line.trim().length < 40) {
      current = h.includes('experience') || h === 'employment' ? 'experience' : h.replace(/s$/, '')
      continue
    }
    out[current] = (out[current] ?? '') + line + '\n'
  }
  return out
}

export async function saveExtraction(db: Queryable, resumeId: string, data: { extractor: string; rawText: string; structured: Structured | null; structuredBy: string | null; status: 'completed' | 'failed'; error?: string }) {
  await db.query(
    `INSERT INTO resume_extractions (resume_id, extractor, raw_text, structured, structured_by, status, error)
     VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (resume_id) DO UPDATE SET extractor = EXCLUDED.extractor, raw_text = EXCLUDED.raw_text, structured = EXCLUDED.structured, structured_by = EXCLUDED.structured_by, status = EXCLUDED.status, error = EXCLUDED.error`,
    [resumeId, data.extractor, data.rawText, data.structured ? JSON.stringify(data.structured) : null, data.structuredBy, data.status, data.error ?? null],
  )
}

export async function getExtraction(db: Queryable, resumeId: string) {
  const r = await db.query('SELECT * FROM resume_extractions WHERE resume_id = $1', [resumeId])
  return r.rows[0] as { raw_text: string; structured: Structured | null; extractor: string; status: string; structured_by: string | null } | undefined
}
