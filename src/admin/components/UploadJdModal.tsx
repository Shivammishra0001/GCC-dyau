import { AlertTriangle, CheckCircle2, FileText, Loader2, UploadCloud, X } from 'lucide-react'
import { useEffect, useRef, useState, type DragEvent } from 'react'
import { Link } from 'react-router'
import { ApiError } from '../../lib/api'
import { cn } from '../../lib/cn'
import { admin, fmtBytes, type ExtractionStatus, type JobDocument } from '../api'
import { Alert, Btn, Modal } from './ui'

const MAX_MB = 10
const ACCEPT = '.pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document'

/** The five steps shown to the admin map 1:1 onto server states — no simulated progress. */
const STEPS: { label: string; states: ExtractionStatus[] }[] = [
  { label: 'Uploading document', states: [] },
  { label: 'Extracting text', states: ['queued', 'extracting_text'] },
  { label: 'Analyzing job requirements', states: ['analyzing'] },
  { label: 'Generating structured job information', states: ['structuring'] },
  { label: 'Ready for review', states: ['completed'] },
]

type Phase = { kind: 'idle' } | { kind: 'uploading'; pct: number } | { kind: 'processing'; doc: JobDocument; waited: number } | { kind: 'done'; doc: JobDocument } | { kind: 'failed'; doc: JobDocument | null; message: string } | { kind: 'duplicate'; message: string; details: { documentId: string; jobId: string | null; jobTitle: string | null; jobStatus: string | null } }

/**
 * Mount with a fresh `key` each time it opens so state starts clean.
 * "+ Upload Job Description": drag-and-drop or browse a PDF/DOCX (≤ 10 MB), real upload progress (XHR), then live
 * extraction status polled from the server until the draft is ready. Cancel aborts the upload; once processing has
 * started the work continues in the background and the job list shows its state.
 */
export function UploadJdModal({ open, onClose, onReady }: { open: boolean; onClose: () => void; onReady: (jobId: string) => void }) {
  const [file, setFile] = useState<File | null>(null)
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' })
  const [dragging, setDragging] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const abort = useRef<AbortController | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  // poll the document while the worker runs
  useEffect(() => {
    if (phase.kind !== 'processing') return
    const id = phase.doc.id
    const t = setTimeout(async () => {
      try {
        const d = await admin.jobDocument(id)
        if (d.extraction_status === 'completed' && d.job_id) setPhase({ kind: 'done', doc: d })
        else if (d.extraction_status === 'failed') setPhase({ kind: 'failed', doc: d, message: d.error ?? 'Extraction failed.' })
        else setPhase({ kind: 'processing', doc: d, waited: phase.waited + 1.5 })
      } catch (e) {
        // a transient network blip must not end the watch: keep polling unless the server answered with a real error
        const transient = !(e instanceof ApiError) || e.status === 0 || e.status >= 500
        if (transient && phase.waited < 1800) setPhase({ kind: 'processing', doc: phase.doc, waited: phase.waited + 1.5 })
        else setPhase({ kind: 'failed', doc: phase.doc, message: e instanceof ApiError ? e.message : 'Lost contact with the server.' })
      }
    }, 1500)
    return () => clearTimeout(t)
  }, [phase])

  const pick = (f: File | null) => {
    setError(null)
    if (!f) return
    if (!/\.(pdf|docx)$/i.test(f.name)) return setError('Supported formats: PDF and DOCX.')
    if (f.size > MAX_MB * 1024 * 1024) return setError(`Maximum file size is ${MAX_MB} MB. This file is ${fmtBytes(f.size)}.`)
    if (f.size === 0) return setError('This file is empty.')
    setFile(f)
  }
  const onDrop = (e: DragEvent) => { e.preventDefault(); setDragging(false); pick(e.dataTransfer.files?.[0] ?? null) }

  const start = async (force = false) => {
    if (!file) return
    setError(null)
    abort.current = new AbortController()
    setPhase({ kind: 'uploading', pct: 0 })
    try {
      const doc = await admin.uploadJd(file, { force, onProgress: (pct) => setPhase({ kind: 'uploading', pct }), signal: abort.current.signal })
      setPhase({ kind: 'processing', doc, waited: 0 })
    } catch (e) {
      const err = e as ApiError
      if (err.status === 409 && err.details) setPhase({ kind: 'duplicate', message: err.message, details: err.details as { documentId: string; jobId: string | null; jobTitle: string | null; jobStatus: string | null } })
      else if (err.status === 0 && /cancelled/i.test(err.message)) setPhase({ kind: 'idle' })
      else setPhase({ kind: 'failed', doc: null, message: err.status === 413 ? `The file is larger than the server limit (${MAX_MB} MB).` : err.message })
    }
  }
  const cancel = () => { abort.current?.abort(); setPhase({ kind: 'idle' }) }
  const reset = () => { setFile(null); setPhase({ kind: 'idle' }); setError(null) }

  const status: ExtractionStatus | 'uploading' | null = phase.kind === 'uploading' ? 'uploading' : phase.kind === 'processing' || phase.kind === 'done' ? phase.doc.extraction_status : phase.kind === 'failed' && phase.doc ? phase.doc.extraction_status : null
  const stepState = (i: number): 'done' | 'active' | 'pending' | 'failed' => {
    if (!status) return 'pending'
    if (status === 'uploading') return i === 0 ? 'active' : 'pending'
    if (status === 'failed') { const failedAt = phase.kind === 'failed' && phase.doc?.text_length ? 2 : 1; return i < failedAt ? 'done' : i === failedAt ? 'failed' : 'pending' }
    const idx = STEPS.findIndex((s) => s.states.includes(status))
    if (status === 'completed') return 'done'
    return i < idx ? 'done' : i === idx ? 'active' : 'pending'
  }
  const busy = phase.kind === 'uploading' || phase.kind === 'processing'

  return (
    <Modal open={open} onClose={busy ? () => {} : onClose} title="Upload Job Description">
      <div className="grid gap-4">
        <p className="text-sm text-stone">Upload the client's JD as a <strong>PDF</strong> or <strong>DOCX</strong> (max {MAX_MB} MB). The text is extracted and analysed in the background; a draft job is generated for you to review — nothing is published until you approve it.</p>

        {phase.kind === 'idle' && (
          <>
            <div
              onDragOver={(e) => { e.preventDefault(); setDragging(true) }} onDragLeave={() => setDragging(false)} onDrop={onDrop}
              className={cn('rounded-2xl border-2 border-dashed p-6 text-center transition-colors', dragging ? 'border-orange bg-orange/5' : 'border-line bg-offwhite')}
            >
              <UploadCloud className="mx-auto size-8 text-orange" aria-hidden="true" />
              <p className="mt-2 text-sm font-semibold text-ink">Drag and drop the job description here</p>
              <p className="mt-1 text-xs text-stone">or</p>
              <input ref={inputRef} type="file" accept={ACCEPT} className="sr-only" id="jd-file" onChange={(e) => pick(e.target.files?.[0] ?? null)} />
              <Btn variant="secondary" size="sm" className="mt-2" onClick={() => inputRef.current?.click()}>Browse files</Btn>
              <p className="mt-3 text-xs text-stone">Supported formats: PDF, DOCX · Maximum file size: {MAX_MB} MB</p>
            </div>
            {file && (
              <div className="flex items-center justify-between gap-3 rounded-lg border border-line px-3 py-2 text-sm">
                <span className="flex min-w-0 items-center gap-2"><FileText className="size-4 shrink-0 text-stone" aria-hidden="true" /><span className="truncate font-semibold text-ink">{file.name}</span><span className="shrink-0 text-xs text-stone">{fmtBytes(file.size)}</span></span>
                <button type="button" onClick={() => setFile(null)} aria-label="Remove file" className="rounded-full p-1 hover:bg-sand"><X className="size-4" /></button>
              </div>
            )}
            {error && <Alert>{error}</Alert>}
            <div className="flex justify-end gap-2">
              <Btn variant="secondary" onClick={onClose}>Cancel</Btn>
              <Btn disabled={!file} onClick={() => start(false)}>Upload and extract</Btn>
            </div>
          </>
        )}

        {phase.kind === 'duplicate' && (
          <>
            <Alert kind="info">
              <p className="font-semibold">{phase.message}</p>
              {phase.details.jobId ? <p className="mt-1">It already produced <Link to={`/admin/jobs/${phase.details.jobId}`} className="underline" onClick={onClose}>{phase.details.jobTitle ?? 'a job'}</Link> ({phase.details.jobStatus}). Open it instead of creating a second draft, or upload anyway to start a new one.</p> : <p className="mt-1">Its extraction is still in progress. You can upload anyway to start a new one.</p>}
            </Alert>
            <div className="flex justify-end gap-2">
              <Btn variant="secondary" onClick={reset}>Choose another file</Btn>
              <Btn onClick={() => start(true)}>Upload anyway</Btn>
            </div>
          </>
        )}

        {phase.kind !== 'idle' && phase.kind !== 'duplicate' && (
          <>
            {file && <p className="flex items-center gap-2 text-sm"><FileText className="size-4 text-stone" aria-hidden="true" /><span className="truncate font-semibold text-ink">{file.name}</span><span className="text-xs text-stone">{fmtBytes(file.size)}</span></p>}
            <ol className="grid gap-2" aria-label="Processing steps" aria-live="polite">
              {STEPS.map((s, i) => {
                const st = stepState(i)
                return (
                  <li key={s.label} className={cn('flex items-center gap-3 rounded-lg px-3 py-2 text-sm', st === 'active' && 'bg-offwhite', st === 'failed' && 'bg-red-50')}>
                    {st === 'done' ? <CheckCircle2 className="size-4 text-emerald-600" aria-hidden="true" /> : st === 'active' ? <Loader2 className="size-4 animate-spin text-orange" aria-hidden="true" /> : st === 'failed' ? <AlertTriangle className="size-4 text-red-600" aria-hidden="true" /> : <span aria-hidden="true" className="inline-block size-4 rounded-full border border-line" />}
                    <span className={cn('flex-1', st === 'pending' && 'text-stone', st === 'done' && 'text-ink', st === 'active' && 'font-semibold text-ink')}>{s.label}</span>
                    {i === 0 && phase.kind === 'uploading' && <span className="text-xs tabular-nums text-stone">{phase.pct}%</span>}
                    {i === 1 && phase.kind === 'processing' && phase.doc.extraction_status === 'queued' && <span className="text-xs text-stone">{phase.waited > 20 ? 'still queued — is the background worker running?' : 'waiting for the worker'}</span>}
                    {i === 2 && phase.kind === 'processing' && phase.doc.extraction_status === 'analyzing' && <span className="text-xs text-stone">model is reading the document{phase.waited > 60 ? ` · ${Math.round(phase.waited)}s` : ''}</span>}
                    <span className="sr-only">{st}</span>
                  </li>
                )
              })}
            </ol>
            {phase.kind === 'uploading' && <div className="h-1.5 overflow-hidden rounded-full bg-line" role="progressbar" aria-valuenow={phase.pct} aria-valuemin={0} aria-valuemax={100}><div className="h-full bg-orange transition-[width]" style={{ width: `${phase.pct}%` }} /></div>}
            {phase.kind === 'failed' && <Alert>{phase.message}</Alert>}
            {phase.kind === 'done' && (
              <Alert kind="success">
                Draft generated{phase.doc.extraction_provider ? ` with ${phase.doc.extraction_provider === 'heuristic' ? 'the rule-based extractor' : `${phase.doc.extraction_provider}${phase.doc.extraction_model ? ` · ${phase.doc.extraction_model}` : ''}`}` : ''}.
                {phase.doc.needs_review.length > 0 ? ` ${phase.doc.needs_review.length} field(s) are highlighted for your review.` : ' Review it before publishing.'}
                {phase.doc.ai_error && <span className="mt-1 block text-xs">{phase.doc.ai_error}</span>}
              </Alert>
            )}
            <div className="flex justify-end gap-2">
              {phase.kind === 'uploading' && <Btn variant="secondary" onClick={cancel}>Cancel</Btn>}
              {phase.kind === 'processing' && <Btn variant="secondary" onClick={onClose}>Close (continues in background)</Btn>}
              {phase.kind === 'failed' && (<><Btn variant="secondary" onClick={reset}>Upload another file</Btn>{phase.doc && <Btn onClick={async () => { const d = await admin.retryExtraction(phase.doc!.id).catch(() => null); if (d) setPhase({ kind: 'processing', doc: d, waited: 0 }) }}>Retry extraction</Btn>}</>)}
              {phase.kind === 'done' && <Btn onClick={() => onReady(phase.doc.job_id!)}>Review the draft</Btn>}
            </div>
          </>
        )}
      </div>
    </Modal>
  )
}
