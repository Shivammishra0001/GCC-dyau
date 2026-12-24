import { describe, expect, test } from 'vitest'
import { questionsSchema, summarySchema } from './aiAssist.js'

describe('AI assist output schemas', () => {
  test('summary requires the four sections and bounds their size', () => {
    expect(summarySchema.safeParse({ summary: 'Payroll specialist with GCC experience.', strengths: ['WPS payroll'], gaps: [], suggested_roles: ['Payroll Lead'] }).success).toBe(true)
    expect(summarySchema.safeParse({ summary: 'x'.repeat(901), strengths: [], gaps: [], suggested_roles: [] }).success).toBe(false)
    expect(summarySchema.safeParse({ summary: 'ok', strengths: new Array(7).fill('s'), gaps: [], suggested_roles: [] }).success).toBe(false)
  })
  test('question sets need between three and ten questions with a known dimension', () => {
    const q = (dimension: string) => ({ question: 'Tell me about a payroll migration you led.', intent: 'Ownership and scale', dimension, evidence: null })
    expect(questionsSchema.safeParse({ questions: [q('experience'), q('technical'), q('motivation')] }).success).toBe(true)
    expect(questionsSchema.safeParse({ questions: [q('experience')] }).success).toBe(false)
    expect(questionsSchema.safeParse({ questions: [q('experience'), q('technical'), q('salary_history')] }).success).toBe(false)
    expect(questionsSchema.safeParse({ questions: new Array(11).fill(q('technical')) }).success).toBe(false)
  })
})
