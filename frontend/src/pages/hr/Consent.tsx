import { useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import api, { errorMessage } from '../../api'
import { useLoad, useToast } from '../../ui'
import { Btn, CheckLine, Chip, Ck, Dialog, Field, Hd, Ic, Note, PageError, PageLoading, Select } from '../../ui/kit'
import { CONSENT_SOURCES, PROOF_TYPES, consentLabel } from '../../lib/consent'

interface Row {
  application_id: string
  position_id: string
  position: string
  file_name: string
  email: string | null
  candidate_code: string | null
  state: 'confirmed' | 'pending' | 'withdrawn'
  source: string | null
  attached: boolean
  notice_version: string
  confirmed_at: string | null
  confirmed_by: string | null
}

const STATE = { confirmed: ['g', 'Confirmed'], pending: ['a', 'Pending'], withdrawn: ['r', 'Withdrawn'] } as const
const day = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })

/** HR-11: every CV's consent status, and confirming the ones still pending. */
export default function Consent() {
  const navigate = useNavigate()
  const toast = useToast()
  const [params] = useSearchParams()
  const batch = params.get('batch')
  const { data, error, loading, reload } = useLoad<{ rows: Row[] }>('/intake/consent', batch ? { batch } : undefined)
  const [picked, setPicked] = useState<string[]>([])
  const [source, setSource] = useState('')
  const [proof, setProof] = useState<File | null>(null)
  const [agreed, setAgreed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [removing, setRemoving] = useState<Row | null>(null)
  const proofInput = useRef<HTMLInputElement>(null)

  if (loading && !data) return <PageLoading />
  if (error || !data) return <PageError message={error ?? 'Unable to load'} onRetry={reload} />

  const order = { pending: 0, confirmed: 1, withdrawn: 2 }
  const rows = [...data.rows].sort((a, b) => order[a.state] - order[b.state])
  const pending = rows.filter(r => r.state === 'pending')
  const chosen = pending.filter(r => picked.includes(r.application_id))

  const toggle = (id: string) => {
    setAgreed(false)
    setPicked(cur => (cur.includes(id) ? cur.filter(x => x !== id) : [...cur, id]))
  }

  const confirm = async () => {
    setBusy(true)
    try {
      // Send 50 at a time, so a large upload does not time out.
      let message = ''
      for (let i = 0; i < chosen.length; i += 50) {
        const part = chosen.slice(i, i + 50)
        if (proof) {
          const form = new FormData()
          form.append('application_ids', JSON.stringify(part.map(r => r.application_id)))
          form.append('proof', proof)
          await api.post('/intake/consent/proof', form)
        }
        const { data: res } = await api.post<{ message: string }>('/intake/consent/confirm', {
          items: part.map(r => ({ application_id: r.application_id, source })),
        })
        message = res.message
      }
      toast(message)
      navigate(`/hr/progress?position=${params.get('position') ?? chosen[0].position_id}${batch ? `&batch=${batch}` : ''}`)
    } catch (err) {
      toast(errorMessage(err, 'Unable to confirm consent'), true)
      setBusy(false)
      // Some may already be confirmed, so show the up to date list.
      reload()
    }
  }

  const openProof = async (row: Row) => {
    try {
      const r = await api.get(`/intake/applications/${row.application_id}/consent-proof`, { responseType: 'blob' })
      const url = URL.createObjectURL(r.data as Blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `consent-proof-${row.candidate_code ?? 'cv'}`
      const name = /filename="([^"]+)"/.exec(String(r.headers['content-disposition'] ?? ''))?.[1]
      if (name) a.download = name
      a.click()
      URL.revokeObjectURL(url)
    } catch (err) {
      toast(errorMessage(err, 'Unable to open the proof'), true)
    }
  }

  const remove = async (row: Row) => {
    setBusy(true)
    try {
      await api.delete(`/intake/applications/${row.application_id}`)
      toast(`${row.file_name} removed`)
      // The list changed, so the statement has to be ticked again.
      setAgreed(false)
      setPicked(cur => cur.filter(x => x !== row.application_id))
      reload()
    } catch (err) {
      toast(errorMessage(err, 'Unable to remove the CV'), true)
    } finally {
      setRemoving(null)
      setBusy(false)
    }
  }

  return (
    <>
      <Hd back={{ label: 'Upload CVs', to: '/hr/upload' }} title="Consent records" ds="A CV is read only when its consent is confirmed." />

      {rows.length === 0 ? (
        <Note tone="b">No CVs yet. Add them on the Upload CVs page.</Note>
      ) : (
        <div className="panel">
          {pending.length > 1 && (
            <div style={{ padding: '12px 18px 0' }}>
              <CheckLine
                on={chosen.length === pending.length}
                onChange={on => {
                  setAgreed(false)
                  setPicked(on ? pending.map(r => r.application_id) : [])
                }}
              >
                All {pending.length} pending CVs
              </CheckLine>
            </div>
          )}
          {rows.map(r => (
            <div key={r.application_id} className="row" style={{ padding: '12px 18px', gap: 12, borderBottom: '1px solid var(--line)' }}>
              {r.state === 'pending' ? (
                <Ck on={picked.includes(r.application_id)} onChange={() => toggle(r.application_id)} label={`Confirm consent for ${r.file_name}`} />
              ) : (
                <Ic n="doc" />
              )}
              <div className="grow" style={{ minWidth: 0 }}>
                <div className="ttl nw" style={{ overflow: 'hidden', textOverflow: 'ellipsis' }} title={r.file_name}>
                  {r.candidate_code ? `${r.candidate_code} · ` : ''}
                  {r.position}
                </div>
                <div className="sub">
                  {r.state === 'pending'
                    ? (r.email ?? 'No email')
                    : `${consentLabel(r.source)}${r.confirmed_at ? ` · recorded by ${r.confirmed_by ?? 'HR'} on ${day(r.confirmed_at)}` : ''} · notice v${r.notice_version}`}
                </div>
              </div>
              {r.attached && (
                <Btn sm icon="doc" onClick={() => void openProof(r)}>
                  Proof
                </Btn>
              )}
              <Chip tone={STATE[r.state][0]}>{STATE[r.state][1]}</Chip>
              {r.state === 'pending' && (
                <span
                  className="ib"
                  role="button"
                  tabIndex={0}
                  aria-label={`Remove ${r.file_name}`}
                  title="Remove this CV"
                  style={{ width: 30, height: 30, fontSize: 19 }}
                  onClick={() => setRemoving(r)}
                  onKeyDown={e => e.key === 'Enter' && setRemoving(r)}
                >
                  <Ic n="close" />
                </span>
              )}
            </div>
          ))}
          {pending.length > 0 && (
            <>
              <div className="gr" style={{ gridTemplateColumns: '1fr 1fr', padding: '14px 18px 0' }}>
                <Field label="How did they give consent?">
                  <Select value={source} onChange={setSource} ariaLabel="Consent source" placeholder="Choose one" options={CONSENT_SOURCES} />
                </Field>
                <Field label="Proof of consent">
                  <div className="row" style={{ gap: 8 }}>
                    <Btn icon="folder" onClick={() => proofInput.current?.click()}>
                      {proof ? 'Change file' : 'Attach a file'}
                    </Btn>
                    <span className="grow nw t2" style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {proof?.name}
                    </span>
                    <input
                      ref={proofInput}
                      type="file"
                      hidden
                      accept={PROOF_TYPES}
                      onChange={e => {
                        setProof(e.target.files?.[0] ?? null)
                        e.target.value = ''
                      }}
                    />
                  </div>
                </Field>
              </div>
              <div style={{ padding: '14px 18px 0' }}>
                <CheckLine on={agreed} onChange={setAgreed}>
                  The ticked candidates were told that AI helps read their CVs, and agreed.
                </CheckLine>
              </div>
              <div className="row" style={{ padding: '13px 18px 15px', justifyContent: 'flex-end' }}>
                <Btn
                  kind="p"
                  arrow
                  busy={busy}
                  busyLabel="Working"
                  disabled={!chosen.length || !source || !agreed}
                  why={!chosen.length ? 'Tick at least one CV' : !source ? 'Choose how they gave consent' : 'Tick the statement first'}
                  onClick={() => void confirm()}
                >
                  Confirm and read {chosen.length || ''} CV{chosen.length === 1 ? '' : 's'}
                </Btn>
              </div>
            </>
          )}
        </div>
      )}

      {removing && (
        <Dialog
          icon="close"
          tone="red"
          title={`Remove ${removing.file_name}?`}
          sub="The uploaded file and its record are deleted. This cannot be undone."
          onClose={() => setRemoving(null)}
          footer={
            <>
              <Btn onClick={() => setRemoving(null)}>Cancel</Btn>
              <Btn kind="p" busy={busy} onClick={() => void remove(removing)}>
                Remove CV
              </Btn>
            </>
          }
        >
          <div className="sub">You can upload the file again if you need it.</div>
        </Dialog>
      )}
    </>
  )
}
