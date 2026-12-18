import { useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import api, { errorMessage } from '../../api'
import { downloadFile } from '../../lib/download'
import { useLoad, useSync, useToast } from '../../ui'
import { TellDialog } from '../../ui/told'
import { Btn, Chip, Ck, Dialog, Field, Hd, Input, Note, PageError, PageLoading, Panel, Seg, Select, TextArea } from '../../ui/kit'

interface Step {
  key: string
  title: string
  sub: string
  final?: boolean
  done: boolean
  done_at: string | null
}

interface Request {
  id: string
  reference: string
  application_id: string | null
  code: string
  label: string
  position: string
  type: 'copy' | 'deletion' | 'withdrawal'
  type_label: string
  received: string
  due: string
  status: 'new' | 'in_progress' | 'done'
  notes: string | null
  outcome: string | null
  completed_by: string | null
  completed_at: string | null
  steps: Step[]
  can_close: boolean
  contact: string | null
  told_text: string | null
}

interface Data {
  items: Request[]
  counts: { open: number; completed: number; all: number }
  types: { value: Request['type']; label: string }[]
  candidates: { application_id: string; code: string; name: string; position: string }[]
}

type Filter = 'open' | 'completed' | 'all'

const day = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })

const ORDER: Record<Request['status'], number> = { in_progress: 0, new: 1, done: 2 }

const STATUS: Record<Request['status'], { tone: 'a' | 'b' | 'g'; icon: 'alertCircle' | 'info' | 'checkCircle'; text: string }> = {
  in_progress: { tone: 'a', icon: 'alertCircle', text: 'In progress' },
  new: { tone: 'b', icon: 'info', text: 'New' },
  done: { tone: 'g', icon: 'checkCircle', text: 'Done' },
}

/** What a step that cannot be undone will do, said before it runs. */
const FINAL_WARNING: Record<string, string> = {
  cv: 'The original CV file, the profile read from it and its scores are deleted now. This cannot be undone.',
  notes: 'Scorecards, interview notes, summaries and question packs are deleted now. This cannot be undone.',
  consent: 'The CV is removed from ranking and AI checks straight away. This cannot be undone.',
  closed: 'The application moves to Closed with the reason "Candidate withdrew consent".',
}

const FINAL_ACTION: Record<string, string> = {
  cv: 'Delete CV and profile',
  notes: 'Delete interview notes',
  consent: 'Withdraw consent',
  closed: 'Close application',
}


export default function DataRequests() {
  const { data, error, loading, reload, setData } = useLoad<Data>('/privacy/requests')
  const [params, setParams] = useSearchParams()
  const [filter, setFilter] = useState<Filter>('all')
  const [selected, setSelected] = useState<string | null>(null)
  const [logOpen, setLogOpen] = useState(params.get('new') === '1')
  const [confirm, setConfirm] = useState<Step | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [telling, setTelling] = useState<Request | null>(null)
  const toast = useToast()

  const rows = useMemo(
    () =>
      (data?.items ?? [])
        .filter(r => filter === 'all' || (filter === 'open' ? r.status !== 'done' : r.status === 'done'))
        .sort((a, b) => ORDER[a.status] - ORDER[b.status] || b.received.localeCompare(a.received)),
    [data, filter],
  )
  const current = rows.find(r => r.id === selected) ?? rows[0] ?? null

  // Links such as notifications open a particular request.
  useSync(params.get('request'), wanted => wanted && setSelected(wanted))

  if (loading && !data) return <PageLoading />
  if (error || !data) return <PageError message={error ?? 'Unable to load data requests'} onRetry={reload} />

  const refresh = async (keep?: string) => {
    const { data: next } = await api.get<Data>('/privacy/requests')
    setData(next)
    if (keep) setSelected(keep)
  }

  const tick = async (request: Request, step: Step, done: boolean) => {
    if (request.status === 'done' || busy) return
    if (done && step.final) {
      setConfirm(step)
      return
    }
    await runStep(request, step, done)
  }

  const runStep = async (request: Request, step: Step, done: boolean) => {
    setBusy(step.key)
    // Ticks show straight away; the server confirms.
    setData({
      ...data,
      items: data.items.map(r =>
        r.id === request.id ? { ...r, status: 'in_progress', steps: r.steps.map(s => (s.key === step.key ? { ...s, done } : s)) } : r,
      ),
    })
    try {
      if (done && step.key === 'export' && request.application_id) {
        await downloadFile(`/privacy/applications/${request.application_id}/export`, `candidate-data-${request.code}.json`)
      }
      await api.post(`/privacy/requests/${request.id}/steps`, { step: step.key, done })
      await refresh(request.id)
    } catch (e) {
      toast(errorMessage(e), true)
      await refresh(request.id)
    } finally {
      setBusy(null)
    }
  }

  const close = async (request: Request) => {
    const { data: result } = await api.post<{ message: string }>(`/privacy/requests/${request.id}/complete`, { told: true })
    setTelling(null)
    toast(result.message)
    await refresh(request.id)
  }

  return (
    <>
      <Hd title="Data requests" ds="Log and complete requests for a copy of data, deletion, or consent withdrawal.">
        <Btn kind="p" icon="plus" onClick={() => setLogOpen(true)}>
          Log a request
        </Btn>
      </Hd>

      <div>
        <Seg<Filter>
          label="Show requests"
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'open', label: 'Open', count: data.counts.open },
            { value: 'completed', label: 'Completed', count: data.counts.completed },
            { value: 'all', label: 'All', count: data.counts.all },
          ]}
        />
      </div>

      <div className="gr" style={{ gridTemplateColumns: '1fr 318px' }}>
        <div className="panel" style={{ overflow: 'hidden' }}>
          <table>
            <thead>
              <tr>
                <th>Candidate</th>
                <th>Request</th>
                <th>Received</th>
                <th>Due</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(r => {
                const status = STATUS[r.status]
                return (
                  <tr
                    key={r.id}
                    className={current?.id === r.id ? 'sel' : 'c'}
                    style={{ cursor: 'pointer' }}
                    tabIndex={0}
                    onClick={() => setSelected(r.id)}
                    onKeyDown={e => e.key === 'Enter' && setSelected(r.id)}
                  >
                    <td style={{ height: 66 }}>
                      <div className="grow">
                        <div className="ttl">{r.code}</div>
                        <div className="sub">{r.label}</div>
                      </div>
                    </td>
                    <td style={{ height: 66 }}>{r.type_label}</td>
                    <td style={{ height: 66 }}>
                      <span className="t2">{day(r.received)}</span>
                    </td>
                    <td style={{ height: 66 }}>{day(r.due)}</td>
                    <td style={{ height: 66 }}>
                      <Chip tone={status.tone} icon={status.icon} style={{ transition: 'all .2s' }}>
                        {status.text}
                      </Chip>
                    </td>
                  </tr>
                )
              })}
              {rows.length === 0 && (
                <tr>
                  <td colSpan={5} style={{ height: 66 }}>
                    <span className="t2">{filter === 'open' ? 'No open requests. Everything is up to date.' : 'No requests yet.'}</span>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {current ? (
          <Panel title={`${current.type_label} · ${current.code}`} bodyStyle={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {current.steps.map(step => (
              <div
                key={step.key}
                className="row"
                style={{ gap: 13, padding: '5px 0', cursor: current.status === 'done' ? 'default' : 'pointer', opacity: busy === step.key ? 0.6 : 1 }}
                onClick={() => step.key !== 'told' && tick(current, step, !step.done)}
              >
                <Ck
                  on={step.done}
                  label={step.title}
                  onChange={v => step.key !== 'told' && tick(current, step, v)}
                  style={step.key === 'told' ? { cursor: 'default' } : undefined}
                />
                <div className="grow">
                  <div className="ttl">{step.title}</div>
                  <div className="sub">{step.sub}</div>
                </div>
              </div>
            ))}
            <Note tone="b" icon="history">
              The audit entry is kept, but anonymised: it shows the action, not the person.
            </Note>
            <div style={{ height: 2 }} />
            {current.status === 'done' ? (
              <Note tone="g" icon="checkCircle">
                {current.outcome ?? 'Completed'}
                {current.completed_at && ` Closed ${day(current.completed_at)}${current.completed_by ? ` by ${current.completed_by}` : ''}.`}
              </Note>
            ) : (
              <Btn
                kind="p"
                full
                disabled={!current.can_close}
                why="Tick every step first"
                onClick={() => setTelling(current)}
                style={current.can_close ? { filter: 'brightness(1.12)', transition: 'filter .3s' } : { transition: 'filter .3s' }}
              >
                Confirm they were told and close
              </Btn>
            )}
          </Panel>
        ) : (
          <Panel title="Checklist">
            <span className="t2">Choose a request to see its checklist.</span>
          </Panel>
        )}
      </div>

      {telling && (
        <TellDialog
          title={`Have you told ${telling.label}?`}
          sub={telling.contact ?? 'No email address on file'}
          text={telling.told_text ?? ''}
          statement={telling.type === 'copy' ? 'I have given them their copy and told them' : 'I have let them know'}
          confirmLabel="Confirm and close"
          onClose={() => setTelling(null)}
          onConfirm={() => close(telling)}
        />
      )}

      {confirm && current && (
        <Dialog
          width={460}
          icon="warning"
          tone="a"
          title={`${confirm.title}?`}
          sub={`${current.type_label} · ${current.code}`}
          onClose={() => setConfirm(null)}
          footer={
            <>
              <Btn onClick={() => setConfirm(null)}>Cancel</Btn>
              <Btn
                kind="p"
                onClick={() => {
                  const step = confirm
                  setConfirm(null)
                  runStep(current, step, true)
                }}
              >
                {FINAL_ACTION[confirm.key] ?? 'Confirm'}
              </Btn>
            </>
          }
        >
          <span className="t2">{FINAL_WARNING[confirm.key] ?? 'This cannot be undone.'}</span>
        </Dialog>
      )}

      {logOpen && (
        <LogDialog
          data={data}
          initialCandidate={params.get('candidate')}
          onClose={() => {
            setLogOpen(false)
            if (params.get('new')) {
              params.delete('new')
              setParams(params, { replace: true })
            }
          }}
          onDone={async (id, reference) => {
            setLogOpen(false)
            setFilter('all')
            toast(`Request ${reference} logged. Due in 30 days.`)
            await refresh(id)
          }}
        />
      )}
    </>
  )
}

function LogDialog({
  data,
  initialCandidate,
  onClose,
  onDone,
}: {
  data: Data
  initialCandidate: string | null
  onClose: () => void
  onDone: (id: string, reference: string) => void
}) {
  const [candidate, setCandidate] = useState(
    data.candidates.some(c => c.application_id === initialCandidate) ? initialCandidate! : '',
  )
  const [type, setType] = useState<Request['type']>('deletion')
  const [received, setReceived] = useState(new Date().toISOString().slice(0, 10))
  const [notes, setNotes] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const save = async () => {
    if (!candidate) {
      setErr('Choose the candidate')
      return
    }
    setBusy(true)
    try {
      const { data: result } = await api.post<{ id: string; reference: string }>('/privacy/requests', {
        application_id: candidate,
        request_type: type,
        received_on: received,
        notes: notes.trim() || undefined,
      })
      onDone(result.id, result.reference)
    } catch (e) {
      setErr(errorMessage(e))
      setBusy(false)
    }
  }

  return (
    <Dialog
      width={500}
      icon="hand"
      tone="b"
      title="Log a request"
      sub="The due date is set 30 days after the request was received."
      onClose={onClose}
      footer={
        <>
          <Btn onClick={onClose}>Cancel</Btn>
          <Btn kind="p" busy={busy} busyLabel="Logging…" onClick={save}>
            Log request
          </Btn>
        </>
      }
    >
      <Field label="Candidate" error={err}>
        <Select
          value={candidate}
          ariaLabel="Candidate"
          onChange={v => {
            setCandidate(v)
            setErr(null)
          }}
          options={[
            { value: '', label: 'Choose a candidate' },
            ...data.candidates.map(c => ({ value: c.application_id, label: `${c.code} · ${c.name}`, hint: c.position })),
          ]}
        />
      </Field>
      <Field label="Request">
        <Seg<Request['type']> label="Request type" value={type} onChange={setType} options={data.types} />
      </Field>
      <Field label="Received on">
        <Input type="date" value={received} onChange={setReceived} ariaLabel="Received on" />
      </Field>
      <Field label="How it arrived" optional>
        <TextArea value={notes} onChange={setNotes} height={64} placeholder="For example: email from the candidate, identity checked by reply." />
      </Field>
    </Dialog>
  )
}
