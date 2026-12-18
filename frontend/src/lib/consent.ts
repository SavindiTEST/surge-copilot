/** The ways candidates can give consent (HR-11). */
export const CONSENT_SOURCES = [
  { value: 'job_advert_form', label: 'Job advert or form' },
  { value: 'email_reply', label: 'Email reply' },
  { value: 'agency', label: 'Agency' },
  { value: 'phone_call', label: 'Verbal' },
]

export const consentLabel = (value: string | null) => CONSENT_SOURCES.find(s => s.value === value)?.label ?? (value === 'email_sent' ? 'Email' : 'Not recorded')

export const PROOF_TYPES = '.pdf,.docx,.txt,.jpg,.jpeg,.png'
