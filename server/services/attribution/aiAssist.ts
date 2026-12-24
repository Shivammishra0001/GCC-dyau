import { z } from 'zod'
import type { Config } from '../../config.js'
import type { Queryable } from '../../db/pool.js'
import { badRequest, notFound } from '../../lib/errors.js'
import { logActivity } from '../activity.js'
import { aiConfigured, promptBudgetChars, resolveAiProvider, structuredCompletion } from '../llm.js'
import { redactProtected } from '../screening.js'

/**
 * Recruiter AI assistance (BUSINESS_RULES R8): the model drafts, a person decides. Both helpers run on the already
 * configured backend (Integrations → AI), only read data the Talent Data Bank already holds, redact protected
 * attributes first, and store their output as clearly labelled drafts (model + time + who asked). Nothing here
 * changes a status, a score, a rate or an owner.
 */
const short = (n: number) => z.string().trim().max(n)

export const summarySchema = z.object({
  summary: short(900),
  strengths: z.array(short(200)).max(6),
  gaps: z.array(short(200)).max(6),
  suggested_roles: z.array(short(120)).max(5),
})
export type CandidateSummary = z.infer<typeof summarySchema> & { model: string; generated_at: string; generated_by: string }

const SUMMARY_SYSTEM = `You are an assistant to a recruitment consultant. Write a factual profile summary of a candidate using ONLY the
profile data provided. Rules:
- Never infer or mention age, gender, nationality, religion, marital status, health or any protected attribute.
- Do not invent employers, dates, qualifications or achievements that are not in the data.
- "gaps" are missing or unclear information a recruiter should verify (e.g. no dates for a role), never judgements about the person.
- "suggested_roles" are job titles that match the evidence; leave the list empty if the evidence is thin.
- British English, plain language, no marketing adjectives. Return JSON only.`

async function candidateContext(db: Queryable, candidateId: string) {
  const c = (await db.query<Record<string, unknown>>(
    `SELECT full_name, headline, current_designation, current_company, total_experience_years, location, country, preferred_location,
            notice_period, professional_summary, industries, languages, skills
       FROM candidates WHERE id = $1 AND merged_into IS NULL`, [candidateId])).rows[0]
  if (!c) throw notFound('Candidate not found')
  const exp = (await db.query<{ title: string | null; company: string | null; location: string | null; start_date: string | null; end_date: string | null; is_current: boolean; summary: string | null }>(
    'SELECT title, company, location, start_date, end_date, is_current, summary FROM candidate_experience WHERE candidate_id = $1 ORDER BY position LIMIT 12', [candidateId])).rows
  const edu = (await db.query<{ institution: string | null; degree: string | null; field: string | null; year_end: number | null }>(
    'SELECT institution, degree, field, year_end FROM candidate_education WHERE candidate_id = $1 ORDER BY position LIMIT 6', [candidateId])).rows.map((r) => r)
  const certs = (await db.query<{ name: string }>('SELECT name FROM candidate_certifications WHERE candidate_id = $1 LIMIT 15', [candidateId])).rows.map((r) => r.name)
  return { candidate: c, experience: exp, education: edu, certifications: certs }
}

/** Drafts and stores a profile summary on the candidate (candidates.ai_summary). Returns the stored draft. */
export async function candidateSummary(db: Queryable, config: Config, candidateId: string, adminId: string): Promise<CandidateSummary> {
  if (!aiConfigured(config)) throw badRequest('No AI model is configured. Set one up under Settings → Integrations → AI.')
  const provider = resolveAiProvider(config)
  const ctx = await candidateContext(db, candidateId)
  const prompt = `CANDIDATE PROFILE (JSON):\n${redactProtected(JSON.stringify(ctx, null, 1)).slice(0, promptBudgetChars(config, provider.kind))}`
  const r = await structuredCompletion(config, provider, { name: 'candidate_summary', system: SUMMARY_SYSTEM, prompt, schema: summarySchema, maxOutputTokens: 900, effort: 'low' })
  const stored: CandidateSummary = { ...r.parsed, model: r.model, generated_at: new Date().toISOString(), generated_by: adminId }
  await db.query('UPDATE candidates SET ai_summary = $2::jsonb WHERE id = $1', [candidateId, JSON.stringify(stored)])
  await logActivity(db, { actorType: 'admin', actorId: adminId, action: 'talent.ai_summary', entityType: 'candidate', entityId: candidateId, details: { model: r.model } })
  return stored
}

export const questionsSchema = z.object({
  questions: z.array(z.object({
    question: short(400),
    intent: short(240),
    dimension: z.enum(['technical', 'experience', 'behavioural', 'motivation', 'logistics']),
    evidence: short(240).nullable(),
  })).min(3).max(10),
})
export type QuestionSet = { id: string; application_id: string; model: string; questions: z.infer<typeof questionsSchema>['questions']; generated_by: string | null; generated_by_name: string | null; created_at: string }

const QUESTIONS_SYSTEM = `You help a recruiter prepare for an interview. Produce 6–10 interview questions tailored to the role and this
candidate's stated experience. Rules:
- Base every question on the role requirements or on something the candidate's profile states; cite that in "evidence" (or null).
- Never ask about age, family, religion, nationality, health, salary history where unlawful, or other protected attributes.
- Mix dimensions: technical depth, concrete past experience (STAR-style), behavioural, motivation for this role, and logistics
  (notice period, location, work mode) only when the data suggests a gap.
- "intent" says what a good answer would demonstrate. Plain British English. Return JSON only.`

export async function listQuestionSets(db: Queryable, applicationId: string): Promise<QuestionSet[]> {
  return (await db.query<QuestionSet>(
    `SELECT q.id, q.application_id, q.model, q.questions, q.generated_by, u.name AS generated_by_name, q.created_at
       FROM interview_question_sets q LEFT JOIN admin_users u ON u.id = q.generated_by WHERE q.application_id = $1 ORDER BY q.created_at DESC LIMIT 5`, [applicationId])).rows
}

/** Drafts a question set for an application (job + candidate) and stores it; several drafts can coexist. */
export async function interviewQuestions(db: Queryable, config: Config, applicationId: string, adminId: string): Promise<QuestionSet> {
  if (!aiConfigured(config)) throw badRequest('No AI model is configured. Set one up under Settings → Integrations → AI.')
  const provider = resolveAiProvider(config)
  const a = (await db.query<{ candidate_id: string; title: string; description: string | null; required_skills: string[] | null; preferred_skills: string[] | null; responsibilities: string[] | null; min_experience_years: number | null; work_mode: string | null; location: string }>(
    `SELECT a.candidate_id, j.title, j.description, j.required_skills, j.preferred_skills, j.responsibilities, j.min_experience_years, j.work_mode, j.location
       FROM applications a JOIN jobs j ON j.id = a.job_id WHERE a.id = $1`, [applicationId])).rows[0]
  if (!a) throw notFound('Application not found')
  const ctx = await candidateContext(db, a.candidate_id)
  const role = { title: a.title, location: a.location, work_mode: a.work_mode, min_experience_years: a.min_experience_years, required_skills: a.required_skills ?? [], preferred_skills: a.preferred_skills ?? [], responsibilities: a.responsibilities ?? [], description: (a.description ?? '').slice(0, 2500) }
  const budget = promptBudgetChars(config, provider.kind)
  const prompt = `ROLE (JSON):\n${JSON.stringify(role, null, 1)}\n\nCANDIDATE PROFILE (JSON):\n${redactProtected(JSON.stringify(ctx, null, 1)).slice(0, Math.max(2000, budget - 4000))}`
  const r = await structuredCompletion(config, provider, { name: 'interview_questions', system: QUESTIONS_SYSTEM, prompt, schema: questionsSchema, maxOutputTokens: 1800, effort: 'medium' })
  const row = (await db.query<{ id: string }>('INSERT INTO interview_question_sets (application_id, model, questions, generated_by) VALUES ($1, $2, $3::jsonb, $4) RETURNING id',
    [applicationId, r.model, JSON.stringify(r.parsed.questions), adminId])).rows[0]
  await logActivity(db, { actorType: 'admin', actorId: adminId, action: 'application.ai_questions', entityType: 'application', entityId: applicationId, details: { model: r.model, count: r.parsed.questions.length } })
  const sets = await listQuestionSets(db, applicationId)
  return sets.find((s) => s.id === row.id) ?? sets[0]
}
