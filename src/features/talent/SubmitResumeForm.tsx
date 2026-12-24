import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import { Input, Select, Textarea } from '../../components/forms/Field'
import { FileField } from '../../components/forms/FileField'
import { FormStatus } from '../../components/forms/FormStatus'
import { Button } from '../../components/ui/Button'
import { noticePeriodOptions, submitResumePage as copy } from '../../content/talent'
import { useFormSubmit } from '../../hooks/useFormSubmit'
import { validateCv, validateEmail, validatePhone, validateRequired } from '../../lib/validation'
import { track } from '../../services/analytics'
import { describeUpdateLink, submitResume, type ResumeReceipt, type UpdateLinkInfo } from '../../services/forms'

const newClientKey = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID().replace(/-/g, '') : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 14)}`)

/**
 * Talent Data Bank intake. Posts multipart to /api/talent/submissions. The server commits candidate + CV + submission
 * before answering; the browser-generated clientKey makes a retried submit return the same reference instead of a duplicate.
 * `updateToken` (from the confirmation email) attaches the CV to the candidate's existing record as a new version.
 */
export function SubmitResumeForm({ updateToken, referral }: { updateToken?: string | null; referral?: string | null }) {
  const id = useId()
  const clientKey = useRef(newClientKey())
  const started = useRef(false)
  const [values, setValues] = useState({ fullName: '', email: '', phone: '', location: '', currentDesignation: '', currentCompany: '', totalExperienceYears: '', skills: '', preferredLocation: '', noticePeriod: '', linkedin: '', message: '' })
  const [consent, setConsent] = useState({ privacy: false, futureRoles: true })
  const [cv, setCv] = useState<File | null>(null)
  const [errors, setErrors] = useState<Record<string, string | null>>({})
  const [linkInfo, setLinkInfo] = useState<UpdateLinkInfo | null | 'invalid'>(null)
  const { status, result, run } = useFormSubmit()

  useEffect(() => {
    if (!updateToken) return
    let cancelled = false
    describeUpdateLink(updateToken).then((info) => {
      if (cancelled) return
      if (!info) { setLinkInfo('invalid'); return }
      setLinkInfo(info)
      setValues((v) => ({ ...v, fullName: v.fullName || info.fullName, email: v.email || info.email, currentDesignation: v.currentDesignation || (info.currentDesignation ?? '') }))
    })
    return () => { cancelled = true }
  }, [updateToken])

  const set = (k: keyof typeof values) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => setValues((v) => ({ ...v, [k]: e.target.value }))
  const onFocus = () => {
    if (started.current) return
    started.current = true
    track('resume_submit_start')
  }

  const onSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const years = values.totalExperienceYears.trim()
    const next: Record<string, string | null> = {
      fullName: validateRequired(values.fullName, 'your full name'),
      email: validateEmail(values.email),
      phone: validatePhone(values.phone, false),
      totalExperienceYears: years && (Number.isNaN(Number(years)) || Number(years) < 0 || Number(years) > 60) ? 'Enter your total experience in years (0–60).' : null,
      cv: validateCv(cv, true),
      consentPrivacy: consent.privacy ? null : 'Please confirm you agree to us storing and processing your CV.',
    }
    setErrors(next)
    if (Object.values(next).some(Boolean)) {
      const form = e.currentTarget
      window.setTimeout(() => form.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(), 0)
      return
    }
    const data = new FormData(e.currentTarget)
    data.set('clientKey', clientKey.current)
    if (referral) data.set('referral', referral)
    data.set('consentPrivacy', 'true')
    if (consent.futureRoles) data.set('consentFutureRoles', 'true'); else data.delete('consentFutureRoles')
    if (updateToken && linkInfo !== 'invalid') data.set('updateToken', updateToken)
    const r = await run(() => submitResume(data))
    if (r.ok) track('resume_submit')
  }

  if (status === 'done' && result?.ok) {
    const receipt = (result as { receipt?: ResumeReceipt }).receipt
    return (
      <div className="rounded-2xl border border-line bg-offwhite p-6" role="status">
        <p className="font-display text-2xl text-ink">{receipt?.kind === 'update' ? 'Updated CV received' : copy.successHeading}</p>
        <p className="body-sm mt-2 text-stone">{copy.successBody}</p>
        <dl className="mt-4 grid gap-1 text-sm">
          <div className="flex gap-2"><dt className="text-stone">Submission reference</dt><dd className="font-semibold text-ink">{receipt?.reference ?? result.id}</dd></div>
          {receipt?.candidateReference && <div className="flex gap-2"><dt className="text-stone">Candidate ID</dt><dd className="font-semibold text-ink">{receipt.candidateReference}</dd></div>}
        </dl>
        <p className="mt-4 text-xs text-stone">Keep the reference: you can <Link to={`/submit-resume?status=${encodeURIComponent(receipt?.reference ?? '')}`} className="font-semibold underline underline-offset-4">check the progress of your submission</Link> at any time.</p>
      </div>
    )
  }

  return (
    <form onSubmit={onSubmit} noValidate onFocus={onFocus} className="grid gap-4" encType="multipart/form-data">
      <input type="text" name="website" tabIndex={-1} autoComplete="off" aria-hidden="true" className="hidden" />
      {updateToken && linkInfo === 'invalid' && (
        <p className="rounded-xl border border-orange/40 bg-orange/5 p-3 text-sm text-ink" role="alert">This update link is no longer valid. Your CV will be saved as a new submission and matched to your existing record by email address.</p>
      )}
      {updateToken && linkInfo && linkInfo !== 'invalid' && (
        <p className="rounded-xl border border-line bg-offwhite p-3 text-sm text-stone">Updating the record for <strong className="text-ink">{linkInfo.fullName}</strong>{linkInfo.reference && <> ({linkInfo.reference})</>}. {copy.updateBody}</p>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <Input id={`${id}-name`} name="fullName" label="Full name" autoComplete="name" required value={values.fullName} onChange={set('fullName')} error={errors.fullName} />
        <Input id={`${id}-email`} name="email" type="email" inputMode="email" label="Email" autoComplete="email" required value={values.email} onChange={set('email')} error={errors.email} />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Input id={`${id}-phone`} name="phone" type="tel" inputMode="tel" label="Phone" optional="(optional)" autoComplete="tel" placeholder="+971 …" value={values.phone} onChange={set('phone')} error={errors.phone} />
        <Input id={`${id}-location`} name="location" label="Current location" optional="(optional)" placeholder="City, country" value={values.location} onChange={set('location')} />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Input id={`${id}-designation`} name="currentDesignation" label="Current designation" optional="(optional)" autoComplete="organization-title" placeholder="e.g. Senior Finance Manager" value={values.currentDesignation} onChange={set('currentDesignation')} />
        <Input id={`${id}-company`} name="currentCompany" label="Current company" optional="(optional)" autoComplete="organization" value={values.currentCompany} onChange={set('currentCompany')} />
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        <Input id={`${id}-years`} name="totalExperienceYears" type="number" inputMode="decimal" min={0} max={60} step={0.5} label="Total experience (years)" optional="(optional)" value={values.totalExperienceYears} onChange={set('totalExperienceYears')} error={errors.totalExperienceYears} />
        <Input id={`${id}-preferred`} name="preferredLocation" label="Preferred location" optional="(optional)" placeholder="e.g. Dubai, Riyadh, remote" value={values.preferredLocation} onChange={set('preferredLocation')} />
        <Select id={`${id}-notice`} name="noticePeriod" label="Notice period" value={values.noticePeriod} onChange={set('noticePeriod')}>
          {noticePeriodOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </Select>
      </div>
      <Input id={`${id}-skills`} name="skills" label="Key skills" optional="(optional)" hint="Separate skills with commas, e.g. Oracle HCM, Workday, data migration" value={values.skills} onChange={set('skills')} />
      <Input id={`${id}-linkedin`} name="linkedin" type="url" label="LinkedIn profile" optional="(optional)" placeholder="https://www.linkedin.com/in/…" value={values.linkedin} onChange={set('linkedin')} />
      <Textarea id={`${id}-message`} name="message" label="Anything else" optional="(optional)" rows={3} placeholder="The kind of role, sector or move you are looking for." value={values.message} onChange={set('message')} />
      <FileField name="resume" label="Attach your CV" onChange={setCv} error={errors.cv} className="items-start" />
      <div className="grid gap-2">
        <label className="flex items-start gap-3 text-sm text-ink">
          <input type="checkbox" className="mt-1 size-4 accent-orange" checked={consent.privacy} onChange={(e) => setConsent((c) => ({ ...c, privacy: e.target.checked }))} aria-invalid={errors.consentPrivacy ? true : undefined} aria-describedby={errors.consentPrivacy ? `${id}-consent-error` : undefined} />
          <span>{copy.consentPrivacy} <Link to="/privacy-policy" className="font-semibold underline underline-offset-4">Privacy policy</Link>.</span>
        </label>
        {errors.consentPrivacy && <p id={`${id}-consent-error`} role="alert" className="text-sm text-red-700">{errors.consentPrivacy}</p>}
        <label className="flex items-start gap-3 text-sm text-stone">
          <input type="checkbox" className="mt-1 size-4 accent-orange" checked={consent.futureRoles} onChange={(e) => setConsent((c) => ({ ...c, futureRoles: e.target.checked }))} />
          <span>{copy.consentFutureRoles}</span>
        </label>
      </div>
      <Button type="submit" size="lg" disabled={status === 'submitting'} arrow className="justify-self-start">
        {status === 'submitting' ? 'Submitting…' : updateToken && linkInfo !== 'invalid' ? 'Send updated CV' : 'Submit my CV'}
      </Button>
      <p className="text-xs text-stone">{copy.privacyNote}</p>
      <FormStatus status={status} result={result} successMessage="CV received." />
    </form>
  )
}
