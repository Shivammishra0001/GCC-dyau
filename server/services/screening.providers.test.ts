import { describe, expect, it } from 'vitest'
import { loadConfig } from '../config.js'
import { ollamaEvaluation, openaiCompatibleEvaluation, resolveAiProvider, type AiProvider } from './screening.js'

const base = { DATABASE_URL: 'postgresql://x', SESSION_SECRET: 's'.repeat(32) }
const cfg = (extra: Record<string, string>) => loadConfig({ ...base, ...extra })
const provider: AiProvider = { kind: 'openai_compatible', model: 'test-model', baseUrl: 'http://ai.local/v1', label: 'test' }
const good = { overallScore: 72, breakdown: { mandatorySkills: 80, experience: 70, preferredSkills: 50, projects: 60, certifications: 40 }, matched: [{ requirement: 'Node.js', status: 'matched', evidence: 'Built Node.js services', note: null }], missing: [], experienceRelevance: { estimatedYears: 5, required: 4, summary: 'ok' }, confidence: 'medium', humanVerification: ['Confirm AWS'], interviewQuestions: ['Q1'], summary: 'Solid match.' }
/** SSE stream the way OpenAI-compatible servers send it: content split across deltas, usage in the last chunk. */
const reply = (content: string, status = 200) => {
  const mid = Math.floor(content.length / 2)
  const chunks = [content.slice(0, mid), content.slice(mid)].map((c) => `data: ${JSON.stringify({ model: 'test-model', choices: [{ delta: { content: c }, finish_reason: null }] })}\n\n`)
  const tail = `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5 } })}\n\ndata: [DONE]\n\n`
  return new Response(status === 200 ? chunks.join('') + tail : content, { status })
}

describe('provider resolution', () => {
  it('prefers Anthropic in auto mode, then an OpenAI-compatible base URL, else none', () => {
    expect(resolveAiProvider(cfg({})).kind).toBe('none')
    expect(resolveAiProvider(cfg({ ANTHROPIC_API_KEY: 'k' }))).toMatchObject({ kind: 'anthropic', model: 'claude-opus-5-5' })
    expect(resolveAiProvider(cfg({ AI_BASE_URL: 'http://127.0.0.1:11434/v1', AI_MODEL: 'qwen2.5:7b' }))).toMatchObject({ kind: 'ollama', label: 'Ollama (local)', model: 'qwen2.5:7b', baseUrl: 'http://127.0.0.1:11434' })
    expect(resolveAiProvider(cfg({ AI_BASE_URL: 'http://gpu-box:8000/v1', AI_MODEL: 'm', AI_PROVIDER: 'ollama' })).kind).toBe('ollama')
    expect(resolveAiProvider(cfg({ AI_BASE_URL: 'https://router.huggingface.co/v1', AI_API_KEY: 'hf', AI_MODEL: 'Qwen/Qwen2.5-7B-Instruct' })).label).toBe('Hugging Face')
    expect(resolveAiProvider(cfg({ ANTHROPIC_API_KEY: 'k', AI_BASE_URL: 'http://127.0.0.1:11434/v1', AI_MODEL: 'm', AI_PROVIDER: 'openai_compatible' })).kind).toBe('openai_compatible')
    expect(resolveAiProvider(cfg({ ANTHROPIC_API_KEY: 'k', AI_SCREENING: 'off' })).kind).toBe('none')
  })
})

describe('OpenAI-compatible evaluation', () => {
  it('sends a json_schema response_format with a bearer token and validates the reply', async () => {
    const calls: { url: string; body: Record<string, unknown>; auth?: string }[] = []
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => { calls.push({ url: String(url), body: JSON.parse(String(init?.body)), auth: (init?.headers as Record<string, string> | undefined)?.authorization }); return reply(JSON.stringify(good)) }) as typeof fetch
    const r = await openaiCompatibleEvaluation(cfg({ AI_API_KEY: 'hf_token' }), provider, 'PROMPT', fetchImpl)
    expect(calls[0].url).toBe('http://ai.local/v1/chat/completions')
    expect(calls[0].auth).toBe('Bearer hf_token')
    expect((calls[0].body.response_format as { type: string }).type).toBe('json_schema')
    expect(calls[0].body.model).toBe('test-model')
    expect(r.parsed.overallScore).toBe(72)
    expect(r.usage).toEqual({ input_tokens: 10, output_tokens: 5 })
  })
  it('falls back to json_object when the server rejects json_schema, and strips code fences', async () => {
    let n = 0
    const fetchImpl = (async (_u: unknown, init?: RequestInit) => { n++; const fmt = JSON.parse(String(init?.body)).response_format.type; return fmt === 'json_schema' ? new Response('{"error":"unsupported"}', { status: 400 }) : reply('```json\n' + JSON.stringify({ ...good, overallScore: 140 }) + '\n```') }) as typeof fetch
    const r = await openaiCompatibleEvaluation(cfg({}), provider, 'PROMPT', fetchImpl)
    expect(n).toBe(2)
    expect(r.parsed.overallScore).toBe(100) // clamped
  })
  it('never turns invalid output into a score', async () => {
    await expect(openaiCompatibleEvaluation(cfg({}), provider, 'P', (async () => reply('I cannot help with that')) as typeof fetch)).rejects.toThrow(/invalid JSON/)
    await expect(openaiCompatibleEvaluation(cfg({}), provider, 'P', (async () => reply(JSON.stringify({ overallScore: 50 }))) as typeof fetch)).rejects.toThrow(/failed validation/)
    await expect(openaiCompatibleEvaluation(cfg({}), provider, 'P', (async () => new Response('down', { status: 503 })) as typeof fetch)).rejects.toThrow(/503/)
    await expect(openaiCompatibleEvaluation(cfg({ AI_TIMEOUT_MS: '50' }), provider, 'P', ((_u: unknown, init?: RequestInit) => new Promise((_res, rej) => init?.signal?.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' }))))) as typeof fetch)).rejects.toThrow(/no complete reply within/)
    await expect(openaiCompatibleEvaluation(cfg({}), { ...provider, model: '' }, 'P')).rejects.toThrow(/AI_MODEL/)
  })
})

describe('Ollama native evaluation', () => {
  const ollama: AiProvider = { kind: 'ollama', model: 'qwen2.5:7b', baseUrl: 'http://127.0.0.1:11434', label: 'Ollama (local)' }
  it('streams NDJSON from /api/chat with the JSON schema as format and num_ctx from config', async () => {
    let seen: { url: string; body: Record<string, unknown> } | null = null
    const text = JSON.stringify(good)
    const lines = [text.slice(0, 20), text.slice(20)].map((c) => JSON.stringify({ model: 'qwen2.5:7b', message: { role: 'assistant', content: c }, done: false })).join('\n') + '\n' + JSON.stringify({ model: 'qwen2.5:7b', message: { content: '' }, done: true, done_reason: 'stop', prompt_eval_count: 900, eval_count: 300 }) + '\n'
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => { seen = { url: String(url), body: JSON.parse(String(init?.body)) }; return new Response(lines) }) as typeof fetch
    const r = await ollamaEvaluation(cfg({ AI_CONTEXT_TOKENS: '8192' }), ollama, 'PROMPT', fetchImpl)
    expect(seen!.url).toBe('http://127.0.0.1:11434/api/chat')
    expect(seen!.body.stream).toBe(true)
    expect((seen!.body.format as { type: string }).type).toBe('object')
    expect(JSON.stringify(seen!.body.format)).not.toMatch(/maxLength/)
    expect(JSON.stringify(seen!.body.format)).toMatch(/"maxItems":25/)
    expect((seen!.body.options as { num_ctx: number }).num_ctx).toBe(8192)
    expect(r.parsed.overallScore).toBe(72)
    expect(r.usage).toEqual({ input_tokens: 900, output_tokens: 300 })
  })
  it('surfaces Ollama errors such as a missing model', async () => {
    await expect(ollamaEvaluation(cfg({}), ollama, 'P', (async () => new Response(JSON.stringify({ error: 'model "qwen2.5:7b" not found, try pulling it first' }), { status: 404 })) as typeof fetch)).rejects.toThrow(/not found/)
  })
})
