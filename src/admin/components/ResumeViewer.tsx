import { Download, ExternalLink } from 'lucide-react'
import { admin, fmtBytes } from '../api'
import { Modal } from './ui'

type Resume = { id: string; original_filename: string; mime_type: string; size_bytes: number }

/** Inline preview (PDF via sandboxed iframe; Word files offer download) streamed through the authenticated API. Also used for uploaded JDs via `previewUrl`. */
export function ResumeViewer({ resume, onClose, previewUrl, downloadUrl }: { resume: Resume | null; onClose: () => void; previewUrl?: string; downloadUrl?: string }) {
  if (!resume) return null
  const isPdf = resume.mime_type === 'application/pdf'
  const preview = previewUrl ?? admin.resumePreviewUrl(resume.id)
  const download = downloadUrl ?? admin.resumeDownloadUrl(resume.id)
  return (
    <Modal open onClose={onClose} title={resume.original_filename} wide>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs text-stone">
        <span>{resume.mime_type} · {fmtBytes(resume.size_bytes)}</span>
        <div className="flex gap-2">
          <a href={preview} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 rounded-lg border border-line px-3 py-1.5 font-semibold text-ink hover:border-ink"><ExternalLink className="size-3.5" /> Open in new tab</a>
          <a href={download} className="inline-flex items-center gap-1 rounded-lg bg-ink px-3 py-1.5 font-semibold text-white hover:bg-charcoal-2"><Download className="size-3.5" /> Download</a>
        </div>
      </div>
      {isPdf ? (
        <iframe title={`Preview of ${resume.original_filename}`} src={preview} className="h-[70vh] w-full rounded-lg border border-line bg-offwhite" sandbox="" />
      ) : (
        <p className="rounded-lg bg-offwhite p-6 text-center text-sm text-stone">Word documents cannot be previewed in the browser. Use <strong>Download</strong> to open it locally.</p>
      )}
    </Modal>
  )
}
