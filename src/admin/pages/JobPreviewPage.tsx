import { ArrowLeft, Pencil } from 'lucide-react'
import { Link, useParams } from 'react-router'
import { JobDetailView } from '../../features/jobs/JobDetailView'
import { toPublicJob } from '../../services/jobs'
import { admin } from '../api'
import { Alert, Badge, useAsync } from '../components/ui'

/** Renders the real public job component with the draft's data, so the admin approves exactly what candidates will see. */
export function JobPreviewPage() {
  const { id = '' } = useParams()
  const { data, error, loading } = useAsync(() => admin.job(id), [id])
  if (loading && !data) return <p className="text-sm text-stone">Loading…</p>
  if (error || !data) return <Alert>{error ?? 'Job not found'}</Alert>
  const job = toPublicJob({ ...data, published_at: data.published_at })
  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-white px-4 py-2 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <Link to="/admin/jobs" className="inline-flex items-center gap-1 font-semibold text-stone hover:text-ink"><ArrowLeft className="size-4" aria-hidden="true" /> Jobs</Link>
          <span className="text-line">|</span>
          <span>Preview of the public page</span>
          <Badge value={data.status} />
          {data.status !== 'published' && <span className="text-xs text-stone">Apply Now is disabled until the job is published.</span>}
        </div>
        <div className="flex gap-2">
          <Link to={`/admin/jobs/${data.id}`} className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-line bg-white px-3 text-xs font-semibold text-ink hover:border-ink"><Pencil className="size-3.5" aria-hidden="true" /> Edit</Link>
          {data.status === 'published' && <a href={`/find-a-job/${data.slug}`} target="_blank" rel="noreferrer" className="inline-flex min-h-8 items-center rounded-lg bg-ink px-3 text-xs font-semibold text-white hover:bg-charcoal-2">Open live page</a>}
        </div>
      </div>
      <div className="overflow-hidden rounded-xl border border-line">
        <JobDetailView job={job} preview embedded />
      </div>
    </div>
  )
}
