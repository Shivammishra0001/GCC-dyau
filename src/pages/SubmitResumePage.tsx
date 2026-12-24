import { useState, type FormEvent } from 'react'
import { useSearchParams } from 'react-router'
import { Input } from '../components/forms/Field'
import { Reveal } from '../components/motion/Reveal'
import { Button } from '../components/ui/Button'
import { Seo } from '../components/ui/Seo'
import { submitResumePage as copy } from '../content/talent'
import { SubmitResumeForm } from '../features/talent/SubmitResumeForm'
import { fetchSubmissionStatus, type SubmissionStatus } from '../services/forms'

export default function SubmitResumePage() {
  const [params] = useSearchParams()
  const updateToken = params.get('update')
  const statusRef = params.get('status')
  return (
    <>
      <Seo title="Submit Your CV" description={copy.body} path="/submit-resume" />
      <section className="bg-offwhite pt-[calc(var(--header-h)+2.5rem)] pb-14 md:pb-20">
        <div className="container-x grid gap-12 lg:grid-cols-12">
          <Reveal className="lg:col-span-5">
            <p className="eyebrow eyebrow-rule text-orange">{copy.eyebrow}</p>
            <h1 className="display-xl mt-4 text-ink">{updateToken ? copy.updateHeading : copy.heading}</h1>
            <p className="lede mt-5 text-stone">{updateToken ? copy.updateBody : copy.body}</p>
            <ol className="mt-8 grid gap-5">
              {copy.steps.map((s, i) => (
                <li key={s.title} className="flex gap-4">
                  <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-ink font-display text-lg text-white" aria-hidden="true">{i + 1}</span>
                  <div>
                    <p className="font-semibold text-ink">{s.title}</p>
                    <p className="body-sm mt-1 text-stone">{s.body}</p>
                  </div>
                </li>
              ))}
            </ol>
            <div className="mt-10 rounded-2xl border border-line bg-white p-5">
              <h2 className="font-semibold text-ink">{copy.statusHeading}</h2>
              <p className="body-sm mt-1 text-stone">{copy.statusBody}</p>
              <StatusLookup initialReference={statusRef ?? ''} />
            </div>
          </Reveal>
          <Reveal className="rounded-3xl bg-white p-6 shadow-[0_30px_80px_-40px_rgba(0,0,0,0.25)] lg:col-span-7 lg:p-10" delay={0.1}>
            <h2 className="display-sm text-ink">{copy.formHeading}</h2>
            <div className="mt-6">
              <SubmitResumeForm updateToken={updateToken} referral={params.get('ref')} />
            </div>
          </Reveal>
        </div>
      </section>
    </>
  )
}

function StatusLookup({ initialReference }: { initialReference: string }) {
  const [reference, setReference] = useState(initialReference)
  const [email, setEmail] = useState('')
  const [busy, setBusy] = useState(false)
  const [out, setOut] = useState<SubmissionStatus | { error: string } | null>(null)
  const onSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (!reference.trim() || !email.trim()) { setOut({ error: 'Enter both the reference and your email address.' }); return }
    setBusy(true)
    setOut(await fetchSubmissionStatus(reference, email))
    setBusy(false)
  }
  return (
    <form onSubmit={onSubmit} noValidate className="mt-4 grid gap-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <Input id="status-ref" name="reference" label="Reference" placeholder="GCC-SUB-000123" value={reference} onChange={(e) => setReference(e.target.value)} />
        <Input id="status-email" name="email" type="email" label="Email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
      </div>
      <Button type="submit" variant="outline" size="md" disabled={busy} className="justify-self-start">{busy ? 'Checking…' : 'Check status'}</Button>
      <div aria-live="polite">
        {out && 'error' in out && <p role="alert" className="text-sm text-red-700">{out.error}</p>}
        {out && 'steps' in out && (
          <div className="rounded-xl border border-line bg-offwhite p-4 text-sm">
            <p className="font-semibold text-ink">{out.summary}</p>
            <p className="mt-1 text-xs text-stone">Reference {out.reference} · received {new Date(out.receivedAt).toLocaleDateString()}</p>
            <ul className="mt-3 grid gap-1.5">
              {out.steps.map((s) => (
                <li key={s.key} className="flex items-center gap-2">
                  <span className={`inline-block size-2.5 rounded-full ${s.done ? 'bg-green-600' : s.pending ? 'bg-orange animate-pulse' : 'bg-mist'}`} aria-hidden="true" />
                  <span className={s.done ? 'text-ink' : 'text-stone'}>{s.label}{!s.done && s.pending ? ' — in progress' : ''}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </form>
  )
}
