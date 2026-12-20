import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import api, { MAX_REQUEST_BYTES, MAX_UPLOAD_BYTES, MAX_UPLOAD_FILES, MAX_UPLOAD_LABEL, UPLOAD_BATCH_FILES, errorMessage } from '../../api'
import type { PositionSummary } from '../../lib/types'
import { useLoad, useToast } from '../../ui'
import { CONSENT_SOURCES, PROOF_TYPES } from '../../lib/consent'
import { Btn, CheckLine, Chip, Field, Ic, Input, Note, Select, Tag, Hd, type IconName } from '../../ui/kit'

type Check = 'ready' | 'ocr' | 'duplicate' | 'rejected'

interface Entry {
  key: string
  file: File
  email: string
  check: Check
  reason?: string
  fresh: boolean
  /** HR-11: no consent yet. Stored, but never read by the AI. */
  pending?: boolean
  /** Looking for the email inside the CV. */
  reading?: boolean
  /** Where the email box's value came from. */
  from?: 'cv' | 'none' | 'typed'
}

const ACCEPT = ['pdf', 'docx', 'txt', 'jpg', 'jpeg', 'png']
const IMAGE = ['jpg', 'jpeg', 'png']
const SOURCES = [
  { value: 'linkedin', label: 'LinkedIn advert' },
  { value: 'careers_page', label: 'Careers page' },
  { value: 'referral', label: 'Referral' },
  { value: 'job_board', label: 'Job board' },
  { value: 'agency', label: 'Agency' },
  { value: 'other', label: 'Other' },
]
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

const ext = (name: string) => name.split('.').pop()?.toLowerCase() ?? ''
const size = (b: number) => (b >= 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1).replace(/\.0$/, '')} MB` : `${Math.max(1, Math.round(b / 1024))} KB`)

function kindOf(name: string): [string, IconName] {
  const e = ext(name)
  if (e === 'pdf') return ['PDF', 'doc']
  if (e === 'doc' || e === 'docx') return ['Word', 'article']
  if (e === 'txt') return ['Text', 'article']
  if (IMAGE.includes(e)) return ['Scanned image', 'image']
  if (['zip', 'rar', '7z'].includes(e)) return ['Archive', 'zip']
  return [e.toUpperCase() || 'File', 'doc']
}

/** Guesses the email from the file name when it contains one. */
function emailFrom(name: string) {
  const m = name.match(/[\w.+-]+@[\w-]+\.[\w.]+/)
  return m ? m[0].replace(/\.(pdf|docx?|txt|jpe?g|png)$/i, '').toLowerCase() : ''
}

// Splits the CVs into small groups. Each group is sent to the server as one request.
// A new group starts when the group has enough files, or the next file would make it too big.
// "extraBytes" is the proof file, which is sent again with every group.
function makeGroups(list: Entry[], extraBytes: number): Entry[][] {
  const groups: Entry[][] = []
  let group: Entry[] = []
  let bytes = extraBytes

  for (const entry of list) {
    const full = group.length === UPLOAD_BATCH_FILES
    const tooBig = bytes + entry.file.size > MAX_REQUEST_BYTES

    if (group.length > 0 && (full || tooBig)) {
      groups.push(group)
      group = []
      bytes = extraBytes
    }

    group.push(entry)
    bytes = bytes + entry.file.size
  }

  if (group.length > 0) groups.push(group)

  return groups
}

export default function Upload() {
  const navigate = useNavigate()
  const toast = useToast()
  const [params] = useSearchParams()
  const { data: positions } = useLoad<(PositionSummary & { retention_months?: number })[]>('/positions')
  const [chosenId, setPositionId] = useState(params.get('position') ?? '')
  const [source, setSource] = useState('linkedin')
  const [entries, setEntries] = useState<Entry[]>([])
  const [over, setOver] = useState(false)
  const [busy, setBusy] = useState(false)
  // HR emails candidates themselves; this tick records that they have.
  const [agreed, setAgreed] = useState(false)
  // HR-11: nothing can be added until HR says where consent came from.
  const [consent, setConsent] = useState('')
  const [proof, setProof] = useState<File | null>(null)
  const proofInput = useRef<HTMLInputElement>(null)
  const input = useRef<HTMLInputElement>(null)
  // How many CVs have been sent so far.
  const [sent, setSent] = useState(0)
  // Kept if an upload stops half way, so the rest joins the same batch.
  const unfinishedBatch = useRef<string | undefined>(undefined)

  const open = useMemo(() => (positions ?? []).filter(p => p.status === 'approved' && !p.closed_at && !p.draft_version), [positions])
  const positionId = chosenId || open[0]?.id || ''
  const position = open.find(p => p.id === positionId)

  const latest = useRef(entries)
  useEffect(() => {
    latest.current = entries
  }, [entries])

  // Fills each email box from the CV itself, two files at a time. HR types only the ones not found.
  const fillEmails = async (list: Entry[]) => {
    const queue = [...list]
    const worker = async () => {
      for (let e = queue.shift(); e; e = queue.shift()) {
        const key = e.key
        const form = new FormData()
        form.append('file', e.file)
        let email: string | null = null
        try {
          email = (await api.post<{ email: string | null }>('/intake/read-email', form)).data.email
        } catch {
          email = null
        }
        setEntries(cur =>
          cur.map(x => {
            if (x.key !== key) return x
            // Anything HR typed while we were reading stays.
            if (x.from === 'typed') return { ...x, reading: false }
            return { ...x, reading: false, email: email ?? x.email, from: email || x.email ? 'cv' : 'none' }
          }),
        )
      }
    }
    await Promise.all([worker(), worker()])
    // Duplicates can only be spotted once the emails are in.
    setTimeout(() => void recheck(latest.current), 0)
  }

  // Duplicate check: same email twice in the batch, or already applied.
  const recheck = async (list: Entry[], forPosition = positionId) => {
    const emails = list.filter(e => e.check !== 'rejected' && EMAIL.test(e.email)).map(e => e.email.toLowerCase())
    let existing: { email: string; candidate_code: string }[] = []
    if (forPosition && emails.length) {
      try {
        existing = (await api.post<{ matches: { email: string; candidate_code: string }[] }>(`/intake/positions/${forPosition}/check-emails`, { emails })).data.matches
      } catch {
        existing = []
      }
    }
    setEntries(cur =>
      cur.map(e => {
        if (e.check === 'rejected' || e.reason === 'kept') return e
        const base: Check = IMAGE.includes(ext(e.file.name)) ? 'ocr' : 'ready'
        const mail = e.email.toLowerCase()
        const first = cur.find(o => o !== e && o.check !== 'rejected' && o.email.toLowerCase() === mail && cur.indexOf(o) < cur.indexOf(e))
        const prior = existing.find(m => m.email === mail)
        if (mail && first) return { ...e, check: 'duplicate', reason: `Possible duplicate of ${first.file.name}` }
        if (mail && prior) return { ...e, check: 'duplicate', reason: `Possible duplicate of ${prior.candidate_code}` }
        return { ...e, check: base, reason: undefined }
      }),
    )
  }

  const add = (files: FileList | File[]) => {
    if (!consent) return toast('Choose how the candidates gave consent first', true)
    const list = [...files]
    if (!list.length) return
    setAgreed(false)
    const room = MAX_UPLOAD_FILES - entries.length
    if (list.length > room) toast(`Up to ${MAX_UPLOAD_FILES} files at a time. ${list.length - Math.max(room, 0)} were left out.`, true)
    const added: Entry[] = list.slice(0, Math.max(room, 0)).map(file => {
      const e = ext(file.name)
      const key = `${file.name}-${file.size}-${Math.random().toString(36).slice(2, 7)}`
      if (!ACCEPT.includes(e)) {
        const reason = e === 'doc' ? 'Old Word format. Save as .docx' : 'Not accepted. Use PDF, Word, text or image'
        return { key, file, email: '', check: 'rejected', reason, fresh: true }
      }
      if (file.size > MAX_UPLOAD_BYTES) return { key, file, email: '', check: 'rejected', reason: `Over ${MAX_UPLOAD_LABEL}. Use a smaller file`, fresh: true }
      return { key, file, email: emailFrom(file.name), check: IMAGE.includes(e) ? 'ocr' : 'ready', fresh: true, reading: true }
    })
    const next = [...added, ...entries]
    setEntries(next)
    void recheck(next)
    void fillEmails(added.filter(e => e.reading))
    setTimeout(() => setEntries(cur => cur.map(x => ({ ...x, fresh: false }))), 450)
  }

  // "Already applied" depends on the position, so a new choice checks the files again.
  const choosePosition = (next: string) => {
    setPositionId(next)
    if (entries.length) void recheck(entries, next)
  }

  const setEmail = (key: string, email: string) => setEntries(cur => cur.map(e => (e.key === key ? { ...e, email, from: 'typed', reason: e.reason === 'kept' ? undefined : e.reason } : e)))
  const togglePending = (key: string) => {
    setAgreed(false)
    setEntries(cur => cur.map(e => (e.key === key ? { ...e, pending: !e.pending } : e)))
  }
  const copyNotice = async () => {
    try {
      const { data } = await api.get<{ version: string; points: { title: string; text: string }[] }>('/notice')
      const text = [
        'How we use AI with your job application',
        ...data.points.map(p => `${p.title}\n${p.text}`),
        'Please reply to this email to say whether you agree.',
        `Notice version ${data.version}`,
      ].join('\n\n')
      await navigator.clipboard.writeText(text)
      toast('Notice copied. Paste it into your email.')
    } catch (err) {
      toast(errorMessage(err, 'Unable to copy the notice'), true)
    }
  }
  const remove = (key: string) => setEntries(cur => cur.filter(e => e.key !== key))
  const keepBoth = (key: string) => {
    setEntries(cur => cur.map(e => (e.key === key ? { ...e, check: IMAGE.includes(ext(e.file.name)) ? 'ocr' : 'ready', reason: 'kept' } : e)))
    toast('Both files kept')
  }

  const clearAll = () => {
    const before = entries
    setEntries([])
    unfinishedBatch.current = undefined
    // A read that finished while the list was empty is not repeated, so nothing is left spinning.
    toast('Files cleared', { undo: () => setEntries(before.map(e => ({ ...e, reading: false }))), ms: 6000 })
  }

  const accepted = entries.filter(e => e.check !== 'rejected')
  const counts = {
    ready: entries.filter(e => e.check === 'ready' || e.check === 'ocr').length,
    check: entries.filter(e => e.check === 'duplicate').length,
    rejected: entries.filter(e => e.check === 'rejected').length,
  }

  const confirmedCount = accepted.filter(e => !e.pending).length
  const reading = accepted.filter(e => e.reading).length

  const next = async () => {
    if (!position) return toast('Choose a position with an approved skills list', true)
    if (!accepted.length) return toast('Add at least one CV', true)
    if (reading) return toast('Still reading the emails from the CVs', true)
    if (!consent) return toast('Choose how the candidates gave consent first', true)
    if (accepted.some(e => !EMAIL.test(e.email.trim()))) return toast('Add a valid email for each candidate', true)
    if (counts.check) return toast('Check the possible duplicates first', true)
    if (confirmedCount && !agreed) return toast('Tick the consent box first', true)
    const proofBytes = proof?.size ?? 0
    if (accepted.some(e => e.file.size + proofBytes > MAX_REQUEST_BYTES)) return toast('The proof file is too large to send with these CVs. Attach a smaller proof file', true)
    setBusy(true)
    setSent(0)
    let batch = unfinishedBatch.current
    let refused = 0
    const done: string[] = []
    try {
      for (const part of makeGroups(accepted, proofBytes)) {
        const form = new FormData()
        part.forEach(e => form.append('files', e.file))
        form.append('emails', JSON.stringify(part.map(e => e.email.trim())))
        form.append('source', source)
        form.append('consent_source', consent)
        form.append('pending', JSON.stringify(part.map(e => Boolean(e.pending))))
        form.append('notice_confirmed', String(agreed))
        if (proof) form.append('proof', proof)
        if (batch) form.append('batch', batch)
        const { data } = await api.post<{ batch: string; failed: { file_name: string }[] }>(`/intake/positions/${position.id}/upload`, form)
        batch = data.batch
        refused += data.failed.length
        part.forEach(e => done.push(e.key))
        setSent(done.length)
      }
      unfinishedBatch.current = undefined
      // HR-10: say how many worked and how many did not, counting files refused before sending.
      const failed = refused + counts.rejected
      toast(`${accepted.length - refused} uploaded, ${failed} failed`, failed > 0)
      navigate(confirmedCount ? `/hr/progress?position=${position.id}&batch=${batch}` : `/hr/consent?batch=${batch}&position=${position.id}`)
    } catch (err) {
      // Take the CVs that did upload off the list, so pressing Upload again cannot add them twice.
      unfinishedBatch.current = batch
      setEntries(cur => cur.filter(e => !done.includes(e.key)))
      const why = errorMessage(err, 'Unable to upload the CVs')
      toast(done.length ? `${done.length} uploaded before it stopped. Press Upload again for the rest. ${why}` : why, true)
    } finally {
      setBusy(false)
    }
  }

  const onDrop = (e: DragEvent) => {
    e.preventDefault()
    setOver(false)
    add(e.dataTransfer.files)
  }

  return (
    <>
      <Hd title="Upload CVs" ds="Candidates email their CVs to HR. Add them here for the right position.">
        <Btn icon="list" to="/hr/consent">
          Consent records
        </Btn>
      </Hd>
      <div className="gr" style={{ gridTemplateColumns: '1.16fr 1fr 1fr' }}>
        <Field label="Position">
          <Select
            value={positionId}
            onChange={choosePosition}
            icon="work"
            ariaLabel="Position"
            placeholder={positions && !open.length ? 'No approved positions yet' : 'Choose a position'}
            options={open.map(p => ({ value: p.id, label: p.title }))}
            render={o =>
              o ? (
                <>
                  <span className="grow nw">{o.label}</span>
                  <Tag tone="g">Skills list v{position?.requirements_version}</Tag>
                </>
              ) : undefined
            }
          />
        </Field>
        <Field label="Where did they hear about it?">
          <Select value={source} onChange={setSource} icon="campaign" ariaLabel="Source" options={SOURCES} />
        </Field>
        <Field label="Retention, from the position">
          <div className="fld ro">
            <Ic n="clock" />
            <span className="grow nw">{position?.retention_months ?? 12} months after it closes</span>
            <Ic n="lock" />
          </div>
        </Field>
      </div>
      <div className="gr" style={{ gridTemplateColumns: '1.16fr 1fr 1fr' }}>
        <Field label="How did they give consent?">
          <Select value={consent} onChange={setConsent} icon="checkCircle" ariaLabel="Consent source" placeholder="Choose one before adding CVs" options={CONSENT_SOURCES} />
        </Field>
        <Field label="Proof of consent">
          <div className="row" style={{ gap: 8 }}>
            <Btn icon="folder" onClick={() => proofInput.current?.click()}>
              {proof ? 'Change file' : 'Attach a file'}
            </Btn>
            <span className="grow nw t2" style={{ overflow: 'hidden', textOverflow: 'ellipsis' }} title={proof?.name}>
              {proof?.name ?? 'For the whole batch'}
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
        <Field label="AI-use notice to send">
          <div>
            <Btn icon="doc" onClick={() => void copyNotice()}>
              Copy notice text
            </Btn>
          </div>
        </Field>
      </div>
      <div className="gr" style={{ gridTemplateColumns: '232px minmax(0, 1fr)', flex: 1 }}>
        <div
          className={`dash c${over ? ' over hov' : ''}`}
          style={{ height: 'auto', flexDirection: 'column', borderRadius: 13, textAlign: 'center', padding: 20, gap: 6, opacity: consent ? 1 : 0.5 }}
          role="button"
          tabIndex={0}
          aria-disabled={!consent}
          onClick={() => (consent ? input.current?.click() : toast('Choose how the candidates gave consent first', true))}
          onKeyDown={e => e.key === 'Enter' && (consent ? input.current?.click() : toast('Choose how the candidates gave consent first', true))}
          onDragOver={e => {
            e.preventDefault()
            setOver(true)
          }}
          onDragLeave={() => setOver(false)}
          onDrop={onDrop}
        >
          <span className="tile red l" style={{ marginBottom: 8 }}>
            <Ic n="cloudUpload" />
          </span>
          <b style={{ fontSize: 16.5, color: '#fff' }}>Drop CVs here</b>
          <span className="s13" style={{ marginBottom: 8 }}>
            PDF, Word, text or a scanned image. Up to {MAX_UPLOAD_FILES} files, {MAX_UPLOAD_LABEL} each.
          </span>
          <Btn
            icon="folder"
            disabled={!consent}
            why="Choose how they gave consent first"
            onClick={e => {
              e.stopPropagation()
              input.current?.click()
            }}
          >
            Choose files
          </Btn>
          <input
            ref={input}
            type="file"
            multiple
            hidden
            onChange={e => {
              if (e.target.files) add(e.target.files)
              e.target.value = ''
            }}
          />
        </div>
        <div className="panel">
          <div className="ph">
            <span className="tile s">
              <Ic n="files" />
            </span>
            <h3>
              {entries.length} file{entries.length === 1 ? '' : 's'} added
            </h3>
            <span className="sp" />
            {counts.ready > 0 && <Chip tone="g">{counts.ready} ready</Chip>}
            {counts.check > 0 && <Chip tone="a">{counts.check} to check</Chip>}
            {counts.rejected > 0 && <Chip tone="r">{counts.rejected} rejected</Chip>}
          </div>
          <table style={{ tableLayout: 'fixed', width: '100%' }}>
            <colgroup>
              <col style={{ width: '23%' }} />
              <col style={{ width: '26%' }} />
              <col />
              <col style={{ width: 140 }} />
              <col style={{ width: 62 }} />
            </colgroup>
            <thead>
              <tr>
                <th>File</th>
                <th>Email</th>
                <th>Check</th>
                <th>Consent</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {entries.map(e => {
                const [label, icon] = kindOf(e.file.name)
                return (
                  <tr key={e.key} className={e.fresh ? (e.check === 'rejected' ? 'newrow shake' : 'newrow') : ''}>
                    <td style={{ height: 58 }}>
                      <div className="row">
                        <Ic n={icon} />
                        <div className="grow" style={{ minWidth: 0 }}>
                          <div className="ttl nw" style={{ overflow: 'hidden', textOverflow: 'ellipsis' }} title={e.file.name}>
                            {e.file.name}
                          </div>
                          <div className="sub">
                            {label}, {size(e.file.size)}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td style={{ height: 58 }}>
                      {e.check === 'rejected' ? (
                        <span className="t3">None</span>
                      ) : (
                        <>
                          <Input
                            value={e.email}
                            onChange={v => setEmail(e.key, v)}
                            onBlur={() => void recheck(entries)}
                            placeholder={e.reading ? 'Reading the CV…' : 'name@example.com'}
                            ariaLabel={`Email for ${e.file.name}`}
                            error={!e.reading && !EMAIL.test(e.email.trim())}
                            style={{ height: 35, fontSize: 13 }}
                          />
                          {!e.reading && e.from === 'cv' && (
                            <div className="sub" style={{ color: 'var(--g)' }}>
                              Filled from the CV
                            </div>
                          )}
                          {!e.reading && e.from === 'none' && (
                            <div className="sub" style={{ color: 'var(--a)' }}>
                              None found. Type it in
                            </div>
                          )}
                        </>
                      )}
                    </td>
                    <td style={{ height: 58 }}>
                      {e.check === 'ready' && <Chip tone="g">Ready</Chip>}
                      {e.check === 'ocr' && <Chip tone="b">Will use text recognition</Chip>}
                      {e.check === 'duplicate' && (
                        <div title={e.reason} style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 6, padding: '6px 0' }}>
                          <Chip tone="a" style={{ height: 'auto', maxWidth: '100%', textAlign: 'left', borderRadius: 10, padding: '7px 10px', lineHeight: 1.35 }}>
                            <span style={{ minWidth: 0 }}>
                              <span style={{ display: 'block' }}>Same email as</span>
                              <b style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis' }}>{e.reason?.replace('Possible duplicate of ', '')}</b>
                            </span>
                          </Chip>
                          <Btn sm onClick={() => keepBoth(e.key)}>
                            Keep both
                          </Btn>
                        </div>
                      )}
                      {e.check === 'rejected' && (
                        <Chip tone="r" style={{ marginRight: -140, fontSize: 12.8 }}>
                          {e.reason}
                        </Chip>
                      )}
                    </td>
                    <td style={{ height: 58 }}>
                      {e.check !== 'rejected' && (
                        <Btn sm icon={e.pending ? 'clock' : 'check'} onClick={() => togglePending(e.key)}>
                          {e.pending ? 'Pending' : 'Confirmed'}
                        </Btn>
                      )}
                    </td>
                    <td style={{ height: 58 }}>
                      <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
                        <span
                          className="ib"
                          role="button"
                          tabIndex={0}
                          aria-label={`Remove ${e.file.name}`}
                          title="Remove this CV"
                          style={{ width: 30, height: 30, fontSize: 19 }}
                          onClick={() => remove(e.key)}
                          onKeyDown={k => k.key === 'Enter' && remove(e.key)}
                        >
                          <Ic n="close" />
                        </span>
                      </div>
                    </td>
                  </tr>
                )
              })}
              {!entries.length && (
                <tr>
                  <td colSpan={5} className="t2" style={{ height: 58, textAlign: 'center' }}>
                    No files yet. Drop CVs on the left or choose files.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
          <div style={{ padding: '12px 18px 0', marginTop: 'auto' }}>
            <Note tone="b" icon="info">
              Emails are filled in from each CV, so check them. HireLens sends nothing. Click Confirmed to mark a CV as Pending: it is kept, but not scored.
            </Note>
          </div>
          <div style={{ padding: '12px 18px 0' }}>
            <CheckLine on={agreed} onChange={setAgreed}>
              Everyone marked Confirmed was told that AI helps read their CV, and agreed.
            </CheckLine>
          </div>
          <div className="row" style={{ padding: '13px 18px 15px', justifyContent: 'flex-end' }}>
            <Btn kind="q" disabled={!entries.length} why="No files to clear" onClick={clearAll}>
              Clear all
            </Btn>
            <Btn kind="p" arrow busy={busy} busyLabel={`Uploading ${sent} of ${accepted.length}`} disabled={reading > 0 || !accepted.length || !position || !consent || (confirmedCount > 0 && !agreed)} why={reading ? 'Reading emails from the CVs' : !position ? 'Choose a position first' : !accepted.length ? 'Add at least one CV' : !consent ? 'Choose how they gave consent first' : 'Tick the consent box first'} onClick={() => void next()}>
              {reading ? 'Reading emails…' : accepted.length && !confirmedCount ? 'Upload without reading' : 'Upload and read CVs'}
            </Btn>
          </div>
        </div>
      </div>
    </>
  )
}
