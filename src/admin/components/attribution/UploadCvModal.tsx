import { Upload } from 'lucide-react'
import { useState } from 'react'
import { useNavigate } from 'react-router'
import { admin } from '../../api'
import { ApiError } from '../../../lib/api'
import { Alert, Btn, F, In, Modal } from '../ui'

/**
 * Recruiter uploads a CV on a candidate's behalf. Same intake and processing as the public portal; the signed-in
 * recruiter is recorded as the sourcer when the candidate is new. No confirmation email goes to the candidate.
 */
export function UploadCvModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const nav = useNavigate()
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault(); setBusy(true); setErr(null)
    try {
      const fd = new FormData(e.currentTarget)
      const r = await admin.uploadCandidateCv(fd)
      onClose()
      nav(`/admin/talent/candidates/${r.candidateId}`)
    } catch (x) { setErr(x instanceof ApiError ? x.message : String(x)) } finally { setBusy(false) }
  }
  return (
    <Modal open={open} onClose={onClose} title="Upload a candidate's CV">
      <form onSubmit={submit} className="grid gap-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <F label="Full name"><In name="fullName" required minLength={2} maxLength={120} /></F>
          <F label="Email"><In name="email" type="email" required maxLength={200} /></F>
          <F label="Phone"><In name="phone" maxLength={40} /></F>
          <F label="Location"><In name="location" maxLength={120} /></F>
          <F label="Current designation"><In name="currentDesignation" maxLength={160} /></F>
          <F label="Current company"><In name="currentCompany" maxLength={160} /></F>
        </div>
        <F label="CV file" hint="PDF, DOC or DOCX"><input name="resume" type="file" accept=".pdf,.doc,.docx" required className="text-sm" /></F>
        <label className="flex items-start gap-2 text-sm"><input name="consentConfirmed" type="checkbox" value="true" required className="mt-1" /><span>The candidate has agreed to be represented by us and to have their CV stored for recruitment purposes. This confirmation is recorded with the upload.</span></label>
        {err && <Alert>{err}</Alert>}
        <div className="flex justify-end gap-2"><Btn type="button" variant="secondary" onClick={onClose}>Cancel</Btn><Btn type="submit" disabled={busy}><Upload className="size-3.5" /> {busy ? 'Uploading…' : 'Upload'}</Btn></div>
      </form>
    </Modal>
  )
}
