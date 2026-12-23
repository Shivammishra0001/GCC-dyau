/**
 * Submit Your CV (Talent Data Bank portal). NEW FEATURE COPY — not from the Aventus PDFs; written for the candidate
 * intake requested in the Talent Data Bank brief (23 Dec 2026). Recorded as such in docs/CONTENT_SOURCE_MAP.md.
 */
export const submitResumePage = {
  eyebrow: 'Candidates',
  heading: 'Submit your CV.',
  body: 'Not applying for a specific role? Share your CV once and our consultants will search for you when a suitable position opens across the UAE, KSA and the wider GCC.',
  formHeading: 'Your details',
  steps: [
    { title: 'Share your CV', body: 'Upload a PDF or Word document and tell us about your current role and what you are looking for.' },
    { title: 'We build your profile', body: 'Your CV is stored privately and read by our system so consultants can find you by skills, experience and location.' },
    { title: 'We get in touch', body: 'When a role matches, a Dyau consultant contacts you directly. Nothing is shared with an employer without your agreement.' },
  ],
  privacyNote: 'Your CV is stored in our private talent database and shared only with the Dyau consultant handling a role you are considered for. You can ask us to update or delete your details at any time.',
  consentPrivacy: 'I agree to Dyau storing and processing my CV and details for recruitment purposes, as described in the privacy policy.',
  consentFutureRoles: 'Contact me about future roles that match my profile.',
  successHeading: 'CV received',
  successBody: 'Thank you. Your CV has been saved to our talent database. We have emailed you a reference and a private link you can use to send an updated CV later.',
  updateHeading: 'Update your CV.',
  updateBody: 'You are updating an existing record. The new CV becomes your current version; earlier versions are kept for our consultants.',
  statusHeading: 'Check a submission',
  statusBody: 'Enter the reference from your confirmation email and the email address you used.',
}

export const noticePeriodOptions = [
  { value: '', label: 'Select…' },
  { value: 'immediate', label: 'Immediate' },
  { value: '15_days', label: '15 days' },
  { value: '30_days', label: '30 days' },
  { value: '60_days', label: '60 days' },
  { value: '90_days', label: '90 days' },
  { value: 'other', label: 'Other / negotiable' },
]
