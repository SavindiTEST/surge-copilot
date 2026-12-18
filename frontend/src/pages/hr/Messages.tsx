import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import api, { errorMessage } from '../../api'
import { useLoad, useSync, useToast } from '../../ui'
import { TellDialog } from '../../ui/told'
import { Av, Bl, Btn, Ck, Dialog, Hd, Ic, Note, PageError, PageLoading, Panel, Shimmer, Tag } from '../../ui/kit'

interface ListItem {
  id: string
  application_id: string
  to: string
  initials: string | null
  revealed: boolean
  kind_label: string
  status: 'draft' | 'approved' | 'pending' | 'sent'
}

interface List {
  to_approve: ListItem[]
  sent: { label: string; count: number }[]
  items: ListItem[]
}

interface Message {
  id: string
  application_id: string
  kind: string | null
  kind_label: string
  tone: 'warm' | 'formal' | 'short'
  to: string
  initials: string | null
  email: string | null
  subject: string
  body: string
  subject_filled: string
  body_filled: string
  status: 'draft' | 'approved' | 'pending' | 'sent'
  undo_until: string | null
  ai_drafted: boolean
  edited: boolean
  quality: { key: string; label: string; ok: boolean }[]
  move: { to: string; label: string } | null
  managers: { id: string; name: string }[]
  approved_by: string | null
  sent_at: string | null
}

const TONES: { value: Message['tone']; label: string }[] = [
  { value: 'warm', label: 'Warm' },
  { value: 'formal', label: 'Formal' },
  { value: 'short', label: 'Short' },
]

/** Screen 28: respectful outcome messages that HR always checks first. */
export default function Messages() {
  const [templates, setTemplates] = useState(false)
  const [params, setParams] = useSearchParams()
  const { data, error, reload } = useLoad<List>('/messages/drafts')
  const wanted = params.get('message')
  const forCandidate = params.get('candidate')

  if (error) return <PageError message={error} onRetry={reload} />
  if (!data) return <PageLoading />

  const list = data.to_approve
  const fromCandidate = forCandidate ? data.items.find(i => i.application_id === forCandidate && i.status !== 'sent') ?? data.items.find(i => i.application_id === forCandidate) : undefined
  const selected = (wanted && data.items.find(i => i.id === wanted)) || fromCandidate || list[0]

  return (
    <>
      <Hd title="Messages" ds="AI writes a first draft. You change it, pass it on yourself and confirm here.">
        <Btn icon="pencil" onClick={() => setTemplates(true)}>
          Edit templates
        </Btn>
      </Hd>
      <div className="gr" style={{ gridTemplateColumns: '276px 1fr 246px', alignItems: 'start' }}>
        <div style={{ alignSelf: 'stretch', display: 'flex' }}>
          <Panel title="To approve" right={<span className="ver">{list.length}</span>} style={{ flex: 1 }}>
            {list.length === 0 && <div className="sub">Nothing waiting. Drafts appear here when a candidate is closed or chosen.</div>}
            {list.map(m => (
              <div
                key={m.id}
                className={`in c${selected?.id === m.id ? ' sel' : ''}`}
                style={{ padding: '11px 12px' }}
                onClick={() => setParams({ message: m.id })}
              >
                {m.revealed && m.initials ? <Av name={m.to} initials={m.initials} size={30} /> : <Bl size={30} />}
                <div className="grow">
                  <div className="ttl">{m.to}</div>
                  <div className="sub">{m.status === 'pending' ? 'Recording…' : m.kind_label}</div>
                </div>
              </div>
            ))}
            {data.sent.length > 0 && (
              <>
                <div className="hr" style={{ margin: '6px 0 2px' }} />
                <div className="sub">Told</div>
                {data.sent.map(g => (
                  <div key={g.label} className="row s13">
                    <Ic n="check" />
                    <span className="grow nw">{g.label}</span>
                    <span className="sub nw">
                      {g.count} {g.count === 1 ? 'person' : 'people'}
                    </span>
                  </div>
                ))}
              </>
            )}
          </Panel>
        </div>
        {selected ? (
          <Editor key={selected.id} id={selected.id} onChanged={reload} />
        ) : (
          <>
            <Panel title="No message open">
              <div className="sub">Choose a message on the left.</div>
            </Panel>
            <div />
          </>
        )}
      </div>
      {templates && <TemplatesDialog onClose={() => setTemplates(false)} />}
    </>
  )
}

function Editor({ id, onChanged }: { id: string; onChanged: () => void }) {
  const toast = useToast()
  const { data, setData, error } = useLoad<Message>(`/messages/drafts/${id}`)
  const [subject, setSubject] = useState('')
  const [body, setBody] = useState('')
  const [busy, setBusy] = useState<'save' | 'tone' | null>(null)
  const [sending, setSending] = useState(false)

  useSync(data, next => {
    if (!next) return
    setSubject(next.subject)
    setBody(next.body)
  })

  if (error) return <PageError message={error} />
  if (!data) return <PageLoading />

  const locked = data.status !== 'draft'
  const dirty = subject !== data.subject || body !== data.body
  const name = data.to

  const save = async () => {
    setBusy('save')
    try {
      const r = await api.patch<Message>(`/messages/drafts/${id}`, { subject, body })
      setData(r.data)
      toast('Saved')
      return r.data
    } catch (e) {
      toast(errorMessage(e), true)
      return null
    } finally {
      setBusy(null)
    }
  }

  const tone = async (t: Message['tone']) => {
    setBusy('tone')
    try {
      const [r] = await Promise.all([api.post<Message>(`/messages/drafts/${id}/tone`, { tone: t }), new Promise(res => setTimeout(res, 500))])
      setData(r.data)
    } catch (e) {
      toast(errorMessage(e), true)
    } finally {
      setBusy(null)
    }
  }

  const review = async () => {
    if (dirty && !(await save())) return
    setSending(true)
  }

  return (
    <>
      <Panel
        title={`${data.kind_label === 'Offer' ? 'Offer' : data.kind_label} for ${name}`}
        right={
          data.edited || dirty ? (
            <span className="tag">Edited</span>
          ) : data.ai_drafted ? (
            <Tag tone="v" icon="sparkle">
              AI draft
            </Tag>
          ) : (
            <span className="tag" title="Written from the built-in text because AI is not switched on">
              Draft
            </span>
          )
        }
      >
        {busy === 'tone' ? (
          <div style={{ padding: '8px 0' }}>
            <Shimmer lines={9} />
          </div>
        ) : (
          <div className="col fadein" style={{ gap: 10 }}>
            <div className="fld">
              <span className="t3">Subject</span>
              <input value={subject} readOnly={locked} onChange={e => setSubject(e.target.value)} aria-label="Subject" />
            </div>
            <textarea
              className="fld ta"
              style={{ height: 372, lineHeight: 1.6, width: '100%', resize: 'vertical', color: 'inherit', font: 'inherit' }}
              value={body}
              readOnly={locked}
              onChange={e => setBody(e.target.value)}
              aria-label="Message"
            />
            {/\{\{\w+\}\}/.test(body + subject) && (
            <div className="sub">
              {'{{first_name}}'}, {'{{candidate_name}}'} and {'{{position}}'} are filled in when you copy it.
            </div>
            )}
          </div>
        )}
        {data.status === 'sent' ? (
          <Note tone="g">
            {data.approved_by ?? 'HR'} confirmed that {name} was told
            {data.sent_at ? `, ${new Date(data.sent_at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}` : ''}.
          </Note>
        ) : data.status === 'pending' ? (
          <Note tone="b" icon="history">
            Recording your confirmation. You can still undo from the message toast.
          </Note>
        ) : (
          <div className="row" style={{ justifyContent: 'flex-end', marginTop: 4 }}>
            <Btn icon="refresh" disabled={!!busy} onClick={() => void tone(data.tone)}>
              Write again
            </Btn>
            <Btn disabled={!dirty} why="Nothing changed" busy={busy === 'save'} onClick={() => void save()}>
              Save
            </Btn>
            <Btn kind="p" icon="checkCircle" disabled={!!busy} onClick={() => void review()}>
              Review and confirm
            </Btn>
          </div>
        )}
      </Panel>

      <div className="col" style={{ gap: 13 }}>
        <Panel title="Before you share it">
          {data.quality.map((q, i) => (
            <div key={q.key} className="row s13 fadein" style={{ padding: '3px 0', gap: 8, animationDelay: `${i * 120}ms` }}>
              <Ic n={q.ok ? 'checkCircle' : 'alertCircle'} style={{ color: q.ok ? '#3fcf8e' : '#f3b544' }} />
              <span>{q.label}</span>
            </div>
          ))}
        </Panel>
        <Panel title="Tone">
          {TONES.map(t => (
            <div
              key={t.value}
              role="radio"
              aria-checked={data.tone === t.value}
              tabIndex={0}
              className={`in c${data.tone === t.value ? ' sel' : ''}`}
              style={{ padding: '10px 14px', opacity: locked ? 0.6 : 1 }}
              onClick={() => !locked && !busy && data.tone !== t.value && void tone(t.value)}
              onKeyDown={e => e.key === 'Enter' && !locked && void tone(t.value)}
            >
              {t.label}
            </div>
          ))}
        </Panel>
      </div>

      {sending && (
        <SendDialog
          message={data}
          onClose={() => setSending(false)}
          onSent={r => {
            setSending(false)
            setData({ ...data, status: 'pending', undo_until: r.undo_until })
            onChanged()
            toast(`Recorded that ${name} was told${r.moved_to ? `. Moved to ${r.moved_to}` : ''}.`, {
              ms: Math.max(1000, Date.parse(r.undo_until) - Date.now()),
              undo: async () => {
                try {
                  const back = await api.post<Message>(`/messages/drafts/${id}/undo`)
                  setData(back.data)
                  onChanged()
                  toast('Taken back. Nothing was recorded.')
                } catch (e) {
                  toast(errorMessage(e), true)
                }
              },
            })
          }}
        />
      )}
    </>
  )
}

/** Screen 29: HR passes the message on, then confirms the candidate was told. */
function SendDialog({ message, onClose, onSent }: { message: Message; onClose: () => void; onSent: (r: { undo_until: string; moved_to: string | null }) => void }) {
  const [move, setMove] = useState(Boolean(message.move))
  const offer = message.kind === 'offer'
  const first = message.to.split(' ')[0]

  return (
    <TellDialog
      title={`Have you told ${message.to} about this ${offer ? 'offer' : 'outcome'}?`}
      sub={message.email ?? 'No email address on file'}
      text={`${message.subject_filled}\n\n${message.body_filled}`}
      statement={`I have let ${first} know`}
      confirmLabel={offer ? 'Confirm offer told' : 'Confirm'}
      cancelLabel="Keep editing"
      onClose={onClose}
      onConfirm={async () => {
        const r = await api.post<{ undo_until: string; moved_to: string | null }>(`/messages/drafts/${message.id}/send`, { move_stage: move, told: true })
        onSent(r.data)
      }}
    >
      {message.move && (
        <div className="in c" style={{ fontSize: 13.5 }} onClick={() => setMove(!move)}>
          <Ck on={move} onChange={setMove} />
          Move {first} to {message.move.label} in the pipeline
        </div>
      )}
      <Note tone="b" icon="undo">
        You can undo for 30 seconds after confirming.
      </Note>
    </TellDialog>
  )
}

interface OutcomeTemplate {
  kind: string
  label: string
  subject: string
  body: string
  custom: boolean
}

/** "Edit templates": the standard wording for each outcome. New Warm drafts start from it. */
function TemplatesDialog({ onClose }: { onClose: () => void }) {
  const { data, error, reload, setData } = useLoad<OutcomeTemplate[]>('/messages/outcome-templates')
  const [kind, setKind] = useState('offer')
  const [subject, setSubject] = useState('')
  const [body, setBody] = useState('')
  const [busy, setBusy] = useState<'save' | 'reset' | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const toast = useToast()
  const current = data?.find(t => t.kind === kind)

  useSync(current, next => {
    if (!next) return
    setSubject(next.subject)
    setBody(next.body)
    setErr(null)
  })

  const save = async () => {
    setBusy('save')
    try {
      const { data: r } = await api.put<{ message: string }>(`/messages/outcome-templates/${kind}`, { subject, body })
      toast(r.message)
      setData((data ?? []).map(t => (t.kind === kind ? { ...t, subject, body, custom: true } : t)))
    } catch (e) {
      setErr(errorMessage(e))
    } finally {
      setBusy(null)
    }
  }

  const reset = async () => {
    setBusy('reset')
    try {
      const { data: r } = await api.delete<{ message: string }>(`/messages/outcome-templates/${kind}`)
      toast(r.message)
      reload()
    } catch (e) {
      setErr(errorMessage(e))
    } finally {
      setBusy(null)
    }
  }

  const changed = current ? subject !== current.subject || body !== current.body : false

  return (
    <Dialog
      width={720}
      icon="pencil"
      tone="b"
      title="Edit templates"
      sub="New drafts start from this wording. You still read and change each message before you pass it on."
      onClose={onClose}
      footer={
        <>
          {current?.custom && (
            <Btn busy={busy === 'reset'} onClick={reset}>
              Use the standard wording
            </Btn>
          )}
          <span className="sp" />
          <Btn onClick={onClose}>Close</Btn>
          <Btn kind="p" disabled={!changed} why="Change the wording first" busy={busy === 'save'} busyLabel="Saving…" onClick={save}>
            Save template
          </Btn>
        </>
      }
    >
      {error && <PageError message={error} onRetry={reload} />}
      {!data && !error && <Shimmer lines={6} />}
      {data && (
        <div className="gr" style={{ gridTemplateColumns: '200px 1fr', gap: 14, alignItems: 'start' }}>
          <div className="col" style={{ gap: 6 }}>
            {data.map(t => (
              <div
                key={t.kind}
                className={`in c${t.kind === kind ? ' sel' : ''}`}
                style={{ padding: '9px 12px', cursor: 'pointer', fontSize: 13.5 }}
                tabIndex={0}
                onClick={() => setKind(t.kind)}
                onKeyDown={e => e.key === 'Enter' && setKind(t.kind)}
              >
                <span className="grow">{t.label}</span>
                {t.custom && <Tag tone="b">Edited</Tag>}
              </div>
            ))}
          </div>
          <div className="col" style={{ gap: 9 }}>
            <div className="fld">
              <span className="t2" style={{ marginRight: 6 }}>
                Subject
              </span>
              <input value={subject} onChange={e => setSubject(e.target.value)} aria-label="Subject" />
            </div>
            <textarea
              className="fld ta"
              style={{ height: 300, lineHeight: 1.55, width: '100%', resize: 'vertical', color: 'inherit', font: 'inherit' }}
              value={body}
              onChange={e => setBody(e.target.value)}
              aria-label="Template text"
            />
            <div className="sub">
              {'{{first_name}}'}, {'{{candidate_name}}'} and {'{{position}}'} are filled in when the message is confirmed.
            </div>
            {err && (
              <div className="errm">
                <Ic n="alertCircle" />
                {err}
              </div>
            )}
          </div>
        </div>
      )}
    </Dialog>
  )
}
