import type { ReactNode } from 'react'
import { Link } from 'react-router'
import { Badge } from '../../components/ui'

/** Small helpers shared by the Talent Data Bank pages. */
export const fmtYears = (v: string | number | null | undefined) => {
  if (v == null || v === '') return '—'
  const n = Number(v)
  return Number.isFinite(n) ? `${n % 1 === 0 ? n : n.toFixed(1)} yrs` : '—'
}
export const stageLabel: Record<string, string> = { scan: 'Virus scan', storage: 'Storage', text: 'Text extraction', ai: 'AI extraction', profile: 'Profile update', index: 'Search index', complete: 'Complete', requeue: 'Requeued' }
export const processingLabel: Record<string, string> = { none: 'Not processed', queued: 'Queued', processing: 'Processing', completed: 'Processed', needs_review: 'Needs review', failed: 'Failed' }

export function CandidateLink({ id, name, reference }: { id: string; name: string; reference?: string | null }) {
  return (
    <Link to={`/admin/talent/candidates/${id}`} className="font-semibold text-ink hover:underline">
      {name}{reference && <span className="ml-1 font-mono text-[11px] font-normal text-stone">{reference}</span>}
    </Link>
  )
}

/** The five independent stage statuses of a submission, as compact badges. */
export function StageDots({ s }: { s: { scan_status: string; storage_status: string; extraction_status: string; ai_status: string; index_status: string } }) {
  const stages: [string, string][] = [['Scan', s.scan_status], ['Store', s.storage_status], ['Text', s.extraction_status], ['AI', s.ai_status], ['Index', s.index_status]]
  return (
    <span className="flex flex-wrap gap-1">
      {stages.map(([k, v]) => <span key={k} className="inline-flex items-center gap-1 text-[11px] text-stone"><Badge value={v} label={v.replace(/_/g, ' ')} /><span className="sr-only">{k}</span></span>)}
    </span>
  )
}

export function Chip({ children, tone = 'default', title }: { children: ReactNode; tone?: 'default' | 'ai' | 'form' | 'manual'; title?: string }) {
  const c = tone === 'manual' ? 'bg-ink text-white' : tone === 'form' ? 'bg-sky-50 text-sky-900 ring-sky-200' : tone === 'ai' ? 'bg-indigo-50 text-indigo-900 ring-indigo-200' : 'bg-offwhite text-ink ring-line'
  return <span title={title} className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs ring-1 ${c}`}>{children}</span>
}
