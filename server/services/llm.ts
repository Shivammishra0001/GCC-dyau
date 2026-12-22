import Anthropic from '@anthropic-ai/sdk'
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod'
import { z } from 'zod'
import type { Config } from '../config.js'

/**
 * One model-call layer shared by resume screening and JD extraction.
 *  - Provider resolution from the environment (Anthropic → Ollama → any OpenAI-compatible server).
 *  - Structured output: every call carries a JSON Schema the reply must satisfy, and the reply is
 *    zod-validated before anything downstream sees it. Invalid output is an error, never a result.
 *  - Streaming transports with a hard timeout, output caps and local-model guards (context window,
 *    repetition penalty, Qwen3-style thinking switched off) so a small CPU model cannot hang the worker.
 * Documents handed to a model are untrusted data; callers wrap them in tags and the system prompts say so.
 */
export type AiProvider = { kind: 'anthropic' | 'ollama' | 'openai_compatible' | 'none'; model: string; baseUrl?: string; label: string }

/**
 * Decides which model backend to use from the environment. `auto` prefers Anthropic, then Ollama (a base URL on
 * port 11434 or containing "ollama"), then any other OpenAI-compatible endpoint.
 */
export function resolveAiProvider(c: Config): AiProvider {
  const want = c.AI_PROVIDER
  if (c.AI_SCREENING === 'off' || want === 'none') return { kind: 'none', model: '', label: 'off' }
  if ((want === 'anthropic' || want === 'auto') && c.ANTHROPIC_API_KEY) return { kind: 'anthropic', model: c.AI_MODEL || 'claude-opus-5-5', label: 'Anthropic' }
  if (c.AI_BASE_URL && want !== 'anthropic') {
    const url = c.AI_BASE_URL.replace(/\/+$/, '')
    const host = (() => { try { return new URL(url).host } catch { return url } })()
    const looksOllama = /:11434$|ollama/i.test(host)
    if (want === 'ollama' || (want === 'auto' && looksOllama)) return { kind: 'ollama', model: c.AI_MODEL || '', baseUrl: url.replace(/\/v1$/, ''), label: 'Ollama (local)' }
    const label = /huggingface/i.test(host) ? 'Hugging Face' : `OpenAI-compatible (${host})`
    return { kind: 'openai_compatible', model: c.AI_MODEL || '', baseUrl: url, label }
  }
  return { kind: 'none', model: '', label: 'not configured' }
}
export const aiConfigured = (c: Config) => { const p = resolveAiProvider(c); return p.kind !== 'none' && Boolean(p.model) }

/** Characters of prompt a local model can take (≈4 characters per token, leaving room for the reply). Hosted models get a generous fixed budget. */
export function promptBudgetChars(c: Config, kind: AiProvider['kind']) {
  if (kind === 'anthropic') return 60_000
  return Math.max(2_000, (c.AI_CONTEXT_TOKENS - 2_500) * 4)
}

/** Models that emit a hidden reasoning stream by default; Ollama lets us turn it off so JSON arrives directly. */
export const thinkingModel = (model: string) => /qwen3|deepseek-r1|gpt-oss|magistral|phi4-reasoning|granite3\.3/i.test(model)

/** zod → JSON Schema for grammar-constrained decoding. String length limits are dropped: Ollama compiles them into
 *  an exponential grammar (0.06 tokens/s observed); zod still enforces them on the reply. */
export function toJsonSchema(schema: z.ZodType) {
  const strip = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(strip)
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([k]) => k !== 'maxLength' && k !== 'minLength').map(([k, x]) => [k, strip(x)]))
    return v
  }
  return strip(z.toJSONSchema(schema, { target: 'draft-7' })) as Record<string, unknown>
}

/** Strip code fences, parse, optionally repair (e.g. clamp numbers), then validate. Throws on anything short of a valid object. */
export function parseModelJson<T>(raw: string, schema: z.ZodType<T>, clean?: (json: unknown) => unknown): T {
  const text = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')
  let json: unknown
  try { json = JSON.parse(text) } catch { throw new Error(`model returned invalid JSON: ${text.slice(0, 160)}`) }
  if (clean) json = clean(json)
  const parsed = schema.safeParse(json)
  if (!parsed.success) throw new Error(`model JSON failed validation: ${parsed.error.issues.slice(0, 3).map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`)
  return parsed.data
}

export type StructuredSpec<T> = {
  /** schema name sent to OpenAI-compatible servers */
  name: string
  system: string
  prompt: string
  schema: z.ZodType<T>
  maxOutputTokens: number
  /** repair step applied before validation (never invents data; only normalises) */
  clean?: (json: unknown) => unknown
  /** Anthropic effort level */
  effort?: 'low' | 'medium' | 'high'
}
export type StructuredResult<T> = { parsed: T; model: string; usage: { input_tokens: number; output_tokens: number } }

/** Dispatches a structured completion to the configured backend. */
export async function structuredCompletion<T>(config: Config, provider: AiProvider, spec: StructuredSpec<T>, fetchImpl: typeof fetch = fetch): Promise<StructuredResult<T>> {
  if (provider.kind === 'anthropic') return anthropicStructured(config, provider, spec)
  if (provider.kind === 'ollama') return ollamaStructured(config, provider, spec, fetchImpl)
  if (provider.kind === 'openai_compatible') return openaiCompatibleStructured(config, provider, spec, fetchImpl)
  throw new Error('no AI provider configured')
}

async function anthropicStructured<T>(config: Config, provider: AiProvider, spec: StructuredSpec<T>): Promise<StructuredResult<T>> {
  const client = new Anthropic({ apiKey: config.ANTHROPIC_API_KEY, timeout: config.AI_TIMEOUT_MS })
  const response = await client.messages.parse({
    model: provider.model,
    max_tokens: 16000,
    system: [{ type: 'text', text: spec.system, cache_control: { type: 'ephemeral' } }],
    messages: [{ role: 'user', content: spec.prompt }],
    output_config: { effort: spec.effort ?? 'medium', format: zodOutputFormat(spec.schema) },
  })
  if (response.stop_reason === 'refusal') throw new Error(`model declined: ${response.stop_details?.explanation ?? 'refusal'}`)
  if (!response.parsed_output) throw new Error('model returned no structured output')
  return { parsed: response.parsed_output as T, model: response.model, usage: { input_tokens: response.usage.input_tokens, output_tokens: response.usage.output_tokens } }
}

type HttpErr = Error & { status?: number }
const httpError = (label: string, status: number, text: string): HttpErr => Object.assign(new Error(`${label} ${status}: ${text.slice(0, 300)}`), { status })

/**
 * POST and read a line-delimited stream (SSE `data:` lines or NDJSON). Streaming keeps the socket alive while a slow
 * local model works, so Node's undici headers timeout cannot fire; the AbortController enforces AI_TIMEOUT_MS overall.
 */
export async function streamLines(config: Config, label: string, url: string, body: unknown, headers: Record<string, string>, fetchImpl: typeof fetch, onLine: (line: string) => void) {
  const ctrl = new AbortController()
  const t = setTimeout(() => ctrl.abort(), config.AI_TIMEOUT_MS)
  try {
    const r = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal: ctrl.signal })
    if (!r.ok) throw httpError(label, r.status, await r.text())
    if (!r.body) throw new Error(`${label}: empty response body`)
    const reader = r.body.getReader()
    const dec = new TextDecoder()
    let buf = ''
    for (;;) {
      const { value, done } = await reader.read()
      buf += dec.decode(value ?? new Uint8Array(), { stream: !done })
      let i
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim()
        buf = buf.slice(i + 1)
        if (!line || line.startsWith(':')) continue
        onLine(line.startsWith('data:') ? line.slice(5).trim() : line)
      }
      if (done) { if (buf.trim()) onLine(buf.trim().replace(/^data:\s*/, '')); break }
    }
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw new Error(`${label}: no complete reply within ${Math.round(config.AI_TIMEOUT_MS / 1000)}s (raise AI_TIMEOUT_MS or use a faster model)`)
    throw e
  } finally { clearTimeout(t) }
}

const RUNAWAY = 60_000

/** Ollama's native /api/chat: `format` takes the JSON Schema; `num_ctx` sizes the context window; thinking models are told not to think. */
async function ollamaStructured<T>(config: Config, provider: AiProvider, spec: StructuredSpec<T>, fetchImpl: typeof fetch): Promise<StructuredResult<T>> {
  if (!provider.model) throw new Error('AI_MODEL must be set for Ollama (e.g. qwen3:8b — run `ollama pull qwen3:8b` first)')
  let content = ''
  let model = provider.model
  let usage = { input_tokens: 0, output_tokens: 0 }
  let doneReason = ''
  const body: Record<string, unknown> = {
    model: provider.model, stream: true, format: toJsonSchema(spec.schema), keep_alive: '10m',
    options: { temperature: 0, num_ctx: config.AI_CONTEXT_TOKENS, num_predict: spec.maxOutputTokens, repeat_penalty: 1.15 },
    messages: [{ role: 'system', content: spec.system }, { role: 'user', content: spec.prompt }],
  }
  if (thinkingModel(provider.model)) body.think = false
  await streamLines(config, provider.label, `${provider.baseUrl}/api/chat`, body, {}, fetchImpl, (line) => {
    let j: { model?: string; message?: { content?: string }; done?: boolean; done_reason?: string; prompt_eval_count?: number; eval_count?: number; error?: string }
    try { j = JSON.parse(line) } catch { return }
    if (j.error) throw new Error(`${provider.label}: ${j.error}`)
    if (j.model) model = j.model
    content += j.message?.content ?? ''
    if (content.length > RUNAWAY) throw new Error(`model output runaway (>${RUNAWAY / 1000}k characters) — use a larger / instruction-tuned model`)
    if (j.done) { doneReason = j.done_reason ?? ''; usage = { input_tokens: j.prompt_eval_count ?? 0, output_tokens: j.eval_count ?? 0 } }
  })
  if (doneReason === 'length') throw new Error(`model output hit the generation limit after ${usage.output_tokens} tokens (small models can loop; try a larger model). Output started: ${content.slice(0, 200).replace(/\s+/g, ' ')} … ended: ${content.slice(-150).replace(/\s+/g, ' ')}`)
  return { parsed: parseModelJson(content, spec.schema, spec.clean), model, usage }
}

/** Any OpenAI-compatible /chat/completions server (Hugging Face router, vLLM, LM Studio, Groq …). Tries `json_schema`, falls back to `json_object`. */
async function openaiCompatibleStructured<T>(config: Config, provider: AiProvider, spec: StructuredSpec<T>, fetchImpl: typeof fetch): Promise<StructuredResult<T>> {
  if (!provider.model) throw new Error('AI_MODEL must be set for an OpenAI-compatible provider (e.g. Qwen/Qwen2.5-7B-Instruct)')
  const schema = toJsonSchema(spec.schema)
  const headers: Record<string, string> = config.AI_API_KEY ? { authorization: `Bearer ${config.AI_API_KEY}` } : {}
  const call = async (responseFormat: Record<string, unknown>, extraSystem = '') => {
    let content = ''
    let refusal = ''
    let finish = ''
    let model = provider.model
    let usage = { input_tokens: 0, output_tokens: 0 }
    await streamLines(config, provider.label, `${provider.baseUrl}/chat/completions`, {
      model: provider.model, temperature: 0, stream: true, max_tokens: spec.maxOutputTokens, stream_options: { include_usage: true }, response_format: responseFormat,
      messages: [{ role: 'system', content: spec.system + extraSystem }, { role: 'user', content: spec.prompt }],
    }, headers, fetchImpl, (line) => {
      if (line === '[DONE]') return
      let j: { model?: string; choices?: { delta?: { content?: string; refusal?: string }; message?: { content?: string; refusal?: string }; finish_reason?: string | null }[]; usage?: { prompt_tokens?: number; completion_tokens?: number }; error?: { message?: string } | string }
      try { j = JSON.parse(line) } catch { return }
      if (j.error) throw new Error(`${provider.label}: ${typeof j.error === 'string' ? j.error : j.error.message}`)
      if (j.model) model = j.model
      const c = j.choices?.[0]
      content += c?.delta?.content ?? c?.message?.content ?? ''
      if (content.length > RUNAWAY) throw new Error(`model output runaway (>${RUNAWAY / 1000}k characters) — use a larger / instruction-tuned model`)
      refusal += c?.delta?.refusal ?? c?.message?.refusal ?? ''
      if (c?.finish_reason) finish = c.finish_reason
      if (j.usage) usage = { input_tokens: j.usage.prompt_tokens ?? 0, output_tokens: j.usage.completion_tokens ?? 0 }
    })
    if (refusal) throw new Error(`model declined: ${refusal}`)
    if (finish === 'length') throw new Error('model output truncated (raise the model context or shorten the document)')
    return { content, model, usage }
  }
  let out
  try {
    out = await call({ type: 'json_schema', json_schema: { name: spec.name, schema, strict: true } })
  } catch (e) {
    const status = (e as HttpErr).status
    if (status !== 400 && status !== 422) throw e
    out = await call({ type: 'json_object' }, `\nReply with a single JSON object that matches this JSON Schema exactly (no prose, no markdown):\n${JSON.stringify(schema)}`)
  }
  return { parsed: parseModelJson(out.content, spec.schema, spec.clean), model: out.model, usage: out.usage }
}
