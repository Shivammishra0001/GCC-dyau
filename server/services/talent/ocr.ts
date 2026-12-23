import { PDFParse } from 'pdf-parse'
import type { Config } from '../../config.js'
import { resolveAiProvider } from '../llm.js'

/**
 * OCR fallback for scanned / image-only PDFs: pages are rendered with pdf-parse (pdf.js + @napi-rs/canvas) and
 * transcribed by a local vision model (AI_VISION_MODEL, e.g. qwen3-vl:4b on Ollama). No paid OCR service is used.
 * Without a vision model the resume is marked `needs_ocr` and left for a recruiter.
 */
export const OCR_MAX_PAGES = 6
export const ocrConfigured = (c: Config) => Boolean(c.AI_VISION_MODEL) && ['ollama', 'openai_compatible'].includes(resolveAiProvider(c).kind)

/** Heuristic for "text layer missing": almost no extractable characters relative to the page count. */
export const looksScanned = (text: string, pageCount: number | null) => text.replace(/\s+/g, '').length < Math.max(80, 40 * (pageCount ?? 1))

export async function pdfPageCount(buffer: Buffer): Promise<number | null> {
  const parser = new PDFParse({ data: buffer })
  try {
    const info = await parser.getInfo()
    return typeof info.total === 'number' ? info.total : null
  } catch {
    return null
  } finally {
    await parser.destroy().catch(() => {})
  }
}

export async function renderPdfPages(buffer: Buffer, maxPages = OCR_MAX_PAGES): Promise<{ pages: Buffer[]; total: number }> {
  const parser = new PDFParse({ data: buffer })
  try {
    const r = await parser.getScreenshot({ first: 1, last: maxPages, scale: 1.6, imageBuffer: true })
    return { pages: r.pages.map((p) => Buffer.from(p.data)), total: r.total }
  } finally {
    await parser.destroy().catch(() => {})
  }
}

const OCR_SYSTEM = 'You are an OCR engine. Transcribe every piece of text in the image exactly as written, preserving reading order and line breaks. Output plain text only: no commentary, no summary, no translation, no markdown.'

/** Transcribes page images with the configured vision model; returns the concatenated text. */
export async function ocrImages(config: Config, images: Buffer[], fetchImpl: typeof fetch = fetch): Promise<{ text: string; model: string }> {
  const p = resolveAiProvider(config)
  const model = config.AI_VISION_MODEL
  if (!model || !ocrConfigured(config)) throw new Error('OCR requires AI_VISION_MODEL on an Ollama or OpenAI-compatible endpoint')
  const out: string[] = []
  for (const img of images) {
    const b64 = img.toString('base64')
    if (p.kind === 'ollama') {
      const res = await fetchImpl(`${p.baseUrl}/api/chat`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(config.AI_TIMEOUT_MS),
        body: JSON.stringify({ model, stream: false, keep_alive: '10m', options: { temperature: 0, num_predict: 4000 }, messages: [{ role: 'system', content: OCR_SYSTEM }, { role: 'user', content: 'Transcribe this CV page.', images: [b64] }] }),
      })
      if (!res.ok) throw new Error(`OCR model ${res.status}: ${(await res.text()).slice(0, 200)}`)
      const j = (await res.json()) as { message?: { content?: string }; error?: string }
      if (j.error) throw new Error(`OCR model: ${j.error}`)
      out.push((j.message?.content ?? '').trim())
    } else {
      const headers: Record<string, string> = { 'content-type': 'application/json' }
      if (config.AI_API_KEY) headers.authorization = `Bearer ${config.AI_API_KEY}`
      const res = await fetchImpl(`${p.baseUrl}/chat/completions`, {
        method: 'POST', headers, signal: AbortSignal.timeout(config.AI_TIMEOUT_MS),
        body: JSON.stringify({ model, temperature: 0, max_tokens: 4000, messages: [{ role: 'system', content: OCR_SYSTEM }, { role: 'user', content: [{ type: 'text', text: 'Transcribe this CV page.' }, { type: 'image_url', image_url: { url: `data:image/png;base64,${b64}` } }] }] }),
      })
      if (!res.ok) throw new Error(`OCR model ${res.status}: ${(await res.text()).slice(0, 200)}`)
      const j = (await res.json()) as { choices?: { message?: { content?: string } }[] }
      out.push((j.choices?.[0]?.message?.content ?? '').trim())
    }
  }
  return { text: out.filter(Boolean).join('\n\n'), model }
}
