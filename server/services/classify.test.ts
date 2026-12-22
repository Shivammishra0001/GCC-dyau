import { describe, expect, it } from 'vitest'
import { loadConfig } from '../config.js'
import { classifyJobCategory, DEFAULT_CATEGORIES, lightModelConfigured } from './classify.js'

const cfg = (extra: Record<string, string>) => loadConfig({ DATABASE_URL: 'postgresql://x', SESSION_SECRET: 's'.repeat(32), ...extra })
const ollama = { AI_BASE_URL: 'http://127.0.0.1:11434', AI_MODEL: 'qwen3:8b', AI_LIGHT_MODEL: 'qwen2.5:1.5b' }
const stream = (content: string) => new Response(JSON.stringify({ model: 'qwen2.5:1.5b', message: { content }, done: true, done_reason: 'stop', prompt_eval_count: 50, eval_count: 10 }) + '\n')

describe('light-model classification', () => {
  it('routes to the small model, constrains the answer to the given list and treats it as a suggestion', async () => {
    let seen: Record<string, unknown> | null = null
    const r = await classifyJobCategory(cfg(ollama), [...DEFAULT_CATEGORIES], { title: 'Flutter Developer', summary: 'Build mobile apps' }, (async (_u: unknown, init?: RequestInit) => { seen = JSON.parse(String(init?.body)); return stream(JSON.stringify({ category: 'Technology', confidence: 'high' })) }) as typeof fetch)
    expect(seen!.model).toBe('qwen2.5:1.5b')
    expect(JSON.stringify(seen!.format)).toContain('"enum"')
    expect(r).toEqual({ category: 'Technology', confidence: 'high', model: 'qwen2.5:1.5b' })
  })
  it('rejects answers outside the list and is off without a light model', async () => {
    await expect(classifyJobCategory(cfg(ollama), ['Finance', 'Sales'], { title: 'x' }, (async () => stream(JSON.stringify({ category: 'Technology', confidence: 'high' }))) as typeof fetch)).rejects.toThrow(/failed validation/)
    expect(lightModelConfigured(cfg({}))).toBe(false)
    expect(await classifyJobCategory(cfg({}), ['Finance', 'Sales'], { title: 'x' })).toBeNull()
  })
})
