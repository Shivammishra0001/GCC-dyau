import { useId, useRef, useState, type FormEvent } from 'react'
import { Input, Textarea } from '../../components/forms/Field'
import { FileField } from '../../components/forms/FileField'
import { FormStatus } from '../../components/forms/FormStatus'
import { Button } from '../../components/ui/Button'
import { useFormSubmit } from '../../hooks/useFormSubmit'
import { validateCv, validateEmail, validatePhone, validateRequired } from '../../lib/validation'
import { track } from '../../services/analytics'
import { submitApplication } from '../../services/forms'

/**
 * Public job application. Posts multipart to /api/jobs/:id/apply; the server validates the job is
 * open, stores candidate + application + resume in one transaction and only then returns success.
 */
export function ApplicationForm({ jobId, jobTitle }: { jobId: string; jobTitle: string }) {
  const id = useId()
  const [values, setValues] = useState({ fullName: '', email: '', phone: '', location: '', linkedin: '', coverMessage: '' })
  const [cv, setCv] = useState<File | null>(null)
  const [errors, setErrors] = useState<Record<string, string | null>>({})
  const { status, result, run } = useFormSubmit()
  const started = useRef(false)

  const onFocus = () => {
    if (started.current) return
    started.current = true
    track('application_start', { jobId })
  }
  const set = (k: keyof typeof values) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setValues((v) => ({ ...v, [k]: e.target.value }))

  const onSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const next = {
      fullName: validateRequired(values.fullName, 'your full name'),
      email: validateEmail(values.email),
      phone: validatePhone(values.phone, false),
      cv: validateCv(cv, true),
    }
    setErrors(next)
    if (Object.values(next).some(Boolean)) {
      const form = e.currentTarget
      window.setTimeout(() => form.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(), 0)
      return
    }
    const data = new FormData(e.currentTarget)
    const r = await run(() => submitApplication(jobId, data))
    if (r.ok) track('application_submit', { jobId })
  }

  if (status === 'done' && result?.ok) {
    return (
      <div className="rounded-2xl border border-line bg-offwhite p-6" role="status">
        <p className="font-display text-2xl text-ink">Application received</p>
        <p className="body-sm mt-2 text-stone">Thank you — your application for <strong>{jobTitle}</strong> has been saved. A Dyau consultant will review it and be in touch by email.</p>
        <p className="mt-3 text-xs text-stone">Reference: {result.id}</p>
      </div>
    )
  }

  return (
    <form onSubmit={onSubmit} noValidate onFocus={onFocus} className="grid gap-4">
      <input type="text" name="website" tabIndex={-1} autoComplete="off" aria-hidden="true" className="hidden" />
      <Input id={`${id}-name`} name="fullName" label="Full name" autoComplete="name" required value={values.fullName} onChange={set('fullName')} error={errors.fullName} />
      <Input id={`${id}-email`} name="email" type="email" inputMode="email" label="Email" autoComplete="email" required value={values.email} onChange={set('email')} error={errors.email} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Input id={`${id}-phone`} name="phone" type="tel" inputMode="tel" label="Phone" optional="(optional)" autoComplete="tel" value={values.phone} onChange={set('phone')} error={errors.phone} />
        <Input id={`${id}-location`} name="location" label="Current location" optional="(optional)" value={values.location} onChange={set('location')} />
      </div>
      <Input id={`${id}-linkedin`} name="linkedin" type="url" label="LinkedIn profile" optional="(optional)" placeholder="https://www.linkedin.com/in/…" value={values.linkedin} onChange={set('linkedin')} />
      <Textarea id={`${id}-cover`} name="coverMessage" label="Message" optional="(optional)" rows={4} placeholder="Anything you would like the consultant to know." value={values.coverMessage} onChange={set('coverMessage')} />
      <FileField name="resume" label="Attach your CV" onChange={setCv} error={errors.cv} className="items-start" />
      <Button type="submit" size="lg" disabled={status === 'submitting'} arrow className="justify-self-start">
        {status === 'submitting' ? 'Submitting…' : 'Submit application'}
      </Button>
      <p className="text-xs text-stone">By applying you agree to our privacy policy. Your CV is stored privately and shared only with the Dyau consultant handling this role.</p>
      <FormStatus status={status} result={result} successMessage="Application received." />
    </form>
  )
}
