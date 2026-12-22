import { describe, expect, it } from 'vitest'
import { loadConfig } from '../config.js'
import { cosine, embedTexts, embeddingsConfigured, jobEmbeddingText, resumeEmbeddingText, semanticScore } from './embeddings.js'

const cfg = (extra: Record<string, string>) => loadConfig({ DATABASE_URL: 'postgresql://x', SESSION_SECRET: 's'.repeat(32), ...extra })

describe('embeddings (bge-m3 through Ollama / OpenAI-compatible)', () => {
  it('is configured only with an embedding model on a non-Anthropic backend, and accepts the OLLAMA_* aliases', () => {
    expect(embeddingsConfigured(cfg({}))).toBe(false)
    expect(embeddingsConfigured(cfg({ AI_BASE_URL: 'http://127.0.0.1:11434', AI_MODEL: 'qwen3:8b' }))).toBe(false)
    expect(embeddingsConfigured(cfg({ AI_BASE_URL: 'http://127.0.0.1:11434', AI_MODEL: 'qwen3:8b', AI_EMBED_MODEL: 'bge-m3' }))).toBe(true)
    const alias = cfg({ OLLAMA_BASE_URL: 'http://127.0.0.1:11434', OLLAMA_CHAT_MODEL: 'qwen3:8b', OLLAMA_EMBED_MODEL: 'bge-m3', OLLAMA_LIGHT_MODEL: 'qwen2.5:1.5b' })
    expect(alias.AI_BASE_URL).toBe('http://127.0.0.1:11434')
    expect(alias.AI_MODEL).toBe('qwen3:8b')
    expect(alias.AI_EMBED_MODEL).toBe('bge-m3')
    expect(alias.AI_LIGHT_MODEL).toBe('qwen2.5:1.5b')
    expect(embeddingsConfigured(cfg({ ANTHROPIC_API_KEY: 'k', AI_EMBED_MODEL: 'bge-m3' }))).toBe(false)
  })
  it('calls Ollama /api/embed natively and returns one vector per input', async () => {
    let seen: { url: string; body: Record<string, unknown> } | null = null
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => { seen = { url: String(url), body: JSON.parse(String(init?.body)) }; return new Response(JSON.stringify({ model: 'bge-m3', embeddings: [[1, 0, 0], [0, 1, 0]] })) }) as typeof fetch
    const r = await embedTexts(cfg({ AI_BASE_URL: 'http://127.0.0.1:11434', AI_MODEL: 'qwen3:8b', AI_EMBED_MODEL: 'bge-m3' }), ['a', 'b'], fetchImpl)
    expect(seen!.url).toBe('http://127.0.0.1:11434/api/embed')
    expect(seen!.body.model).toBe('bge-m3')
    expect(seen!.body.input).toEqual(['a', 'b'])
    expect(r.vectors).toEqual([[1, 0, 0], [0, 1, 0]])
  })
  it('uses the OpenAI-compatible /embeddings route elsewhere and surfaces errors', async () => {
    const c = cfg({ AI_BASE_URL: 'https://router.huggingface.co/v1', AI_API_KEY: 'hf', AI_MODEL: 'm', AI_EMBED_MODEL: 'BAAI/bge-m3' })
    let auth = ''
    const r = await embedTexts(c, ['x'], (async (_u: unknown, init?: RequestInit) => { auth = (init?.headers as Record<string, string> | undefined)?.authorization ?? ''; return new Response(JSON.stringify({ data: [{ index: 0, embedding: [0.5, 0.5] }] })) }) as typeof fetch)
    expect(auth).toBe('Bearer hf')
    expect(r.vectors[0]).toEqual([0.5, 0.5])
    await expect(embedTexts(c, ['x'], (async () => new Response('down', { status: 503 })) as typeof fetch)).rejects.toThrow(/503/)
    await expect(embedTexts(c, ['x'], (async () => new Response(JSON.stringify({ data: [] }))) as typeof fetch)).rejects.toThrow(/unexpected number/)
    await expect(embedTexts(cfg({}), ['x'])).rejects.toThrow(/No embedding model/)
  })
  it('cosine + rubric: identical texts score 100, orthogonal 0, typical bge-m3 ranges map monotonically', () => {
    expect(cosine([1, 2, 3], [1, 2, 3])).toBeCloseTo(1)
    expect(cosine([1, 0], [0, 1])).toBe(0)
    expect(cosine([1], [1, 2])).toBe(0)
    expect(semanticScore(1)).toBe(100)
    expect(semanticScore(0.35)).toBe(0)
    expect(semanticScore(0.2)).toBe(0)
    expect(semanticScore(0.575)).toBe(50)
    expect(semanticScore(0.8)).toBe(100)
  })
  it('builds matching texts from structured fields and strips contact details from resumes', () => {
    const jt = jobEmbeddingText({ title: 'Flutter Developer', required_skills: ['Flutter', 'Dart'], min_experience_years: '0.5', description: 'Build apps' })
    expect(jt).toContain('Job title: Flutter Developer')
    expect(jt).toContain('Required skills: Flutter, Dart')
    const rt = resumeEmbeddingText('Priya priya@example.com +91 98111 22233 built Flutter apps', { fullName: 'Priya', emails: [], phones: [], links: [], skills: ['flutter'], tools: [], certifications: [], education: [{ degree: 'B.Tech', institution: 'IIT' }], experience: [{ title: 'Dev', company: 'Acme', summary: 'apps' }], projects: [], achievements: [], totalExperienceYears: 3 })
    expect(rt).toContain('Skills: flutter')
    expect(rt).toContain('Dev — Acme — apps')
    expect(rt).not.toContain('priya@example.com')
    expect(rt).not.toContain('98111')
  })
})
