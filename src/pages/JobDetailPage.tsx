import { useEffect, useState } from 'react'
import { useParams } from 'react-router'
import { Seo } from '../components/ui/Seo'
import { JobDetailView } from '../features/jobs/JobDetailView'
import { track } from '../services/analytics'
import { loadJob, type PublicJob } from '../services/jobs'
import NotFoundPage from './NotFoundPage'

/** Public job page: data is the published database record; layout lives in features/jobs/JobDetailView (shared with the admin preview). */
export default function JobDetailPage() {
  const { id = '' } = useParams()
  const [job, setJob] = useState<PublicJob | null | undefined>(undefined)
  useEffect(() => {
    let alive = true
    loadJob(id).then((j) => {
      if (!alive) return
      setJob(j)
      if (j) track('job_view', { jobId: j.id })
    })
    return () => {
      alive = false
    }
  }, [id])
  if (job === undefined) return <div className="min-h-[60vh]" aria-busy="true" />
  if (!job) return <NotFoundPage />
  return (
    <>
      <Seo title={job.company_name ? `${job.title} — ${job.company_name}` : job.title} description={job.summary ?? `${job.title} — ${job.location}. Apply through Dyau.`} path={`/find-a-job/${job.slug}`} />
      <JobDetailView job={job} />
    </>
  )
}
