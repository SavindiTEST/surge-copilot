import { useRef, useState } from 'react'
import api, { errorMessage } from '../../api'
import { useLoad, useToast } from '../../ui'
import { TellDialog } from '../../ui/told'
import { Btn, Chip, CountUp, Dialog, Field, Hd, Ic, Input, Kpi, Note, PageError, PageLoading, Seg, TextArea } from '../../ui/kit'
import type { IconName } from '../../ui/icons'
import { downloadFile } from '../../lib/download'

interface Row {
  application_id: string
  code: string
  name: string
  position: string
  rule: string
  delete_on: string
  days: number | null
  hold: boolean
  hold_reason: string | null
  pending: boolean
  extended_months: number
  months_total: number
  can_extend: boolean
  proof: { kind: string; name: string; note: string; received_on: string; months: number } | null
  state: { text: string; tone: 'a' | 'b' | 'g' | 'n'; icon: IconName }
  action: 'release' | 'remind' | 'view' | 'extend'
}

interface Data {
  totals: { deleting_30: number; on_hold: number; pending: number; deleted_year: number }
  rows: Row[]
  hold_reasons: string[]
  pending_days: number
  max_total_months: number
}

const longDate = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })

function addMonths(iso: string, months: number) {
  const date = new Date(iso)
  const d = date.getUTCDate()
  date.setUTCDate(1)
  date.setUTCMonth(date.getUTCMonth() + months)
  date.setUTCDate(Math.min(d, new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate()))
  return date.toISOString()
}

export default function Retention() {
  const { data, error, loading, reload, setData } = useLoad<Data>('/privacy/retention')
  const [busy, setBusy] = useState<string | null>(null)
  const [holdFor, setHoldFor] = useState<Row | null>(null)
  const [remindFor, setRemindFor] = useState<Row | null>(null)
  const [extendFor, setExtendFor] = useState<Row | null>(null)
  const [viewFor, setViewFor] = useState<Row | null>(null)
  const [flash, setFlash] = useState<string | null>(null)
  const toast = useToast()

  if (loading && !data) return <PageLoading />
  if (error || !data) return <PageError message={error ?? 'Unable to load retention'} onRetry={reload} />

  const refresh = async (changed?: string) => {
    const { data: next } = await api.get<Data>('/privacy/retention')
    setData(next)
    if (changed) {
      setFlash(changed)
      setTimeout(() => setFlash(null), 900)
    }
  }

  const release = async (row: Row) => {
    setBusy(`${row.application_id}:release`)
    try {
      const { data: result } = await api.post<{ message: string }>(`/privacy/retention/${row.application_id}/release`)
      toast(result.message)
      await refresh(row.application_id)
    } catch (e) {
      toast(errorMessage(e), true)
    } finally {
      setBusy(null)
    }
  }

  const exportList = async () => {
    setBusy('export')
    try {
      await downloadFile('/privacy/retention/export', 'retention.csv')
      toast('List downloaded. The export is logged.')
    } catch (e) {
      toast(errorMessage(e), true)
    } finally {
      setBusy(null)
    }
  }

  const t = data.totals

  return (
    <>
      <Hd title="Retention" ds="Each CV is deleted automatically when its position's retention period ends." />

      <div className="kpis">
        <Kpi k="Deleting in 30 days" n={<CountUp value={t.deleting_30} />} d="people" />
        <Kpi k="On hold" n={<CountUp value={t.on_hold} />} d="legal or dispute" />
        <Kpi k="Pending consent" n={<CountUp value={t.pending} />} d={`deleted after ${data.pending_days} days`} />
        <Kpi k="Deleted this year" n={<CountUp value={t.deleted_year} />} d="anonymised entries kept" />
      </div>

      <div className="panel">
        <div className="ph">
          <h3>Deleting soon</h3>
          <span className="sp" />
          <Btn sm icon="download" busy={busy === 'export'} busyLabel="Exporting…" onClick={exportList}>
            Export list
          </Btn>
        </div>
        <table>
          <thead>
            <tr>
              <th>Candidate</th>
              <th>Position</th>
              <th>Rule</th>
              <th>Delete on</th>
              <th>State</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {data.rows.map(row => (
              <tr key={row.application_id}>
                <td style={{ height: 52 }}>
                  <b>{row.code}</b>
                </td>
                <td style={{ height: 52 }}>
                  <span className="t2">{row.position}</span>
                </td>
                <td style={{ height: 52 }}>{row.rule}</td>
                <td style={{ height: 52 }}>{longDate(row.delete_on)}</td>
                <td style={{ height: 52 }}>
                  <span
                    key={row.state.text}
                    className={[flash === row.application_id && 'fadein', row.action === 'release' && 'holdstate'].filter(Boolean).join(' ')}
                    style={{ display: 'inline-flex' }}
                  >
                    <Chip tone={row.state.tone} icon={row.state.icon}>
                      {row.state.text}
                    </Chip>
                  </span>
                </td>
                <td style={{ height: 52 }}>
                  <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
                    {row.action === 'release' && (
                      <Btn sm busy={busy === `${row.application_id}:release`} onClick={() => release(row)}>
                        Release
                      </Btn>
                    )}
                    {row.action === 'remind' && (
                      <Btn sm onClick={() => setRemindFor(row)}>
                        Remind
                      </Btn>
                    )}
                    {row.action === 'view' && (
                      <Btn sm onClick={() => setViewFor(row)}>
                        View
                      </Btn>
                    )}
                    {row.action === 'extend' && (
                      <>
                        <Btn sm onClick={() => setHoldFor(row)}>
                          Hold
                        </Btn>
                        <Btn sm disabled={!row.can_extend} why={`The total can never pass ${data.max_total_months} months`} onClick={() => setExtendFor(row)}>
                          Extend
                        </Btn>
                      </>
                    )}
                  </div>
                </td>
              </tr>
            ))}
            {data.rows.length === 0 && (
              <tr>
                <td colSpan={6} style={{ height: 52 }}>
                  <span className="t2">Nothing is due for deletion in the next 60 days.</span>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <Note tone="b" icon="info">
        The retention rule comes from the position and is the same figure quoted in the AI-use notice. Bulk uploads inherit it automatically.
      </Note>

      {remindFor && (
        <RemindDialog
          row={remindFor}
          onClose={() => setRemindFor(null)}
          onDone={async message => {
            const id = remindFor.application_id
            setRemindFor(null)
            toast(message)
            await refresh(id)
          }}
        />
      )}

      {holdFor && (
        <HoldDialog
          row={holdFor}
          reasons={data.hold_reasons}
          onClose={() => setHoldFor(null)}
          onDone={async message => {
            const id = holdFor.application_id
            setHoldFor(null)
            toast(message)
            await refresh(id)
          }}
        />
      )}
      {extendFor && (
        <ExtendDialog
          applicationId={extendFor.application_id}
          name={extendFor.code}
          deleteOn={extendFor.delete_on}
          monthsTotal={extendFor.months_total}
          maxTotal={data.max_total_months}
          onClose={() => setExtendFor(null)}
          onDone={async message => {
            const id = extendFor.application_id
            setExtendFor(null)
            toast(message)
            await refresh(id)
          }}
        />
      )}
      {viewFor && (
        <Dialog
          width={460}
          icon="checkCircle"
          tone="g"
          title={`${viewFor.code}: kept for longer`}
          sub={`Deleted on ${longDate(viewFor.delete_on)}`}
          onClose={() => setViewFor(null)}
          footer={<Btn onClick={() => setViewFor(null)}>Close</Btn>}
        >
          <div className="in" style={{ padding: '11px 14px' }}>
            <Ic n="attach" />
            <div className="grow">
              <div className="ttl">
                {viewFor.proof?.name ?? 'Agreement'}
                {viewFor.proof?.received_on && `, ${longDate(viewFor.proof.received_on)}`}
              </div>
              {viewFor.proof?.note && <div className="sub">“{viewFor.proof.note}”</div>}
            </div>
            <Chip tone="g" icon="checkCircle">
              Attached
            </Chip>
          </div>
          <span className="t2">
            Agreed to {viewFor.extended_months} more months. {viewFor.months_total} of {data.max_total_months} months used in total.
          </span>
        </Dialog>
      )}
    </>
  )
}

function HoldDialog({ row, reasons, onClose, onDone }: { row: Row; reasons: string[]; onClose: () => void; onDone: (message: string) => void }) {
  const [reason, setReason] = useState(reasons[0])
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  const save = async () => {
    setBusy(true)
    try {
      const { data } = await api.post<{ message: string }>(`/privacy/retention/${row.application_id}/hold`, { reason })
      onDone(data.message)
    } catch (e) {
      setErr(errorMessage(e))
      setBusy(false)
    }
  }

  return (
    <Dialog
      width={460}
      icon="pauseCircle"
      tone="b"
      title={`Put ${row.code}'s CV on hold?`}
      sub={`Currently deleted on ${longDate(row.delete_on)}`}
      onClose={onClose}
      footer={
        <>
          <Btn onClick={onClose}>Cancel</Btn>
          <Btn kind="p" busy={busy} busyLabel="Saving…" onClick={save}>
            Put on hold
          </Btn>
        </>
      }
    >
      <Field label="Reason" error={err}>
        <Seg label="Reason" value={reason} onChange={setReason} options={reasons.map(r => ({ value: r, label: r }))} />
      </Field>
      <Note tone="b" icon="info">
        Deletion pauses until you release the hold. The hold is logged.
      </Note>
    </Dialog>
  )
}

/** Screen 32: extend retention, only with the candidate's recorded agreement. */
export function ExtendDialog({
  applicationId,
  name,
  deleteOn,
  monthsTotal,
  maxTotal = 24,
  onClose,
  onDone,
}: {
  applicationId: string
  name: string
  deleteOn: string
  monthsTotal: number
  maxTotal?: number
  onClose: () => void
  onDone: (message: string) => void
}) {
  const [months, setMonths] = useState<'6' | '12'>('6')
  const [fileName, setFileName] = useState('')
  const [note, setNote] = useState('')
  const [receivedOn, setReceivedOn] = useState(new Date().toISOString().slice(0, 10))
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const left = maxTotal - monthsTotal
  const n = Number(months)
  const newDate = addMonths(deleteOn, n)
  const tooLong = n > left
  const attached = Boolean(fileName || note.trim())

  const pick = async (file: File | undefined) => {
    if (!file) return
    setFileName(file.name)
    setErr(null)
    // Pull the quote out of a plain-text email so the record says what was agreed.
    if (!note && file.size < 200_000 && /\.(txt|eml)$/i.test(file.name)) {
      const text = await file.text()
      const line = text
        .split(/\r?\n/)
        .map(l => l.trim())
        .find(l => l && !/^(from|to|subject|date|cc|>)/i.test(l) && l.length > 8)
      if (line) setNote(line.slice(0, 300))
    }
  }

  const save = async () => {
    setBusy(true)
    try {
      const { data } = await api.post<{ message: string }>(`/privacy/retention/${applicationId}/extend`, {
        months: n,
        proof_name: fileName || undefined,
        proof_note: note.trim() || undefined,
        proof_kind: fileName ? 'email' : 'note',
        received_on: receivedOn,
      })
      onDone(data.message)
    } catch (e) {
      setErr(errorMessage(e))
      setBusy(false)
    }
  }

  return (
    <Dialog
      width={500}
      icon="clock"
      tone="b"
      title={`Keep ${name}'s CV for longer?`}
      sub={`Currently deleted on ${longDate(deleteOn)}`}
      onClose={onClose}
      footer={
        <>
          <Btn onClick={onClose}>Cancel</Btn>
          <Btn
            kind="p"
            disabled={!attached || tooLong}
            why={tooLong ? `Only ${left} months are left of the ${maxTotal}` : "Attach the candidate's agreement first"}
            busy={busy}
            busyLabel="Saving…"
            onClick={save}
          >
            Extend by {months} months
          </Btn>
        </>
      }
    >
      <Field label="Extra time">
        <Seg<'6' | '12'>
          label="Extra time"
          value={months}
          onChange={setMonths}
          options={[
            { value: '6', label: '6 months' },
            { value: '12', label: '12 months' },
          ]}
        />
        <div key={months} className="sub fadein" style={{ marginTop: 7 }}>
          {tooLong
            ? `Only ${Math.max(0, left)} months are left. The total can never pass ${maxTotal} months.`
            : `New delete date: ${longDate(newDate)}. The total can never pass ${maxTotal} months.`}
        </div>
      </Field>

      <Field label="Candidate's agreement" error={err}>
        <input
          ref={fileRef}
          type="file"
          hidden
          accept=".eml,.msg,.txt,.pdf,.png,.jpg,.jpeg"
          onChange={e => pick(e.target.files?.[0])}
        />
        <div
          className="in c"
          role="button"
          tabIndex={0}
          style={{ padding: '11px 14px' }}
          onClick={() => fileRef.current?.click()}
          onKeyDown={e => e.key === 'Enter' && fileRef.current?.click()}
        >
          <Ic n="attach" />
          <div className="grow">
            <div className="ttl">{fileName || 'Attach the email or note'}</div>
            <div className="sub">{note.trim() ? `“${note.trim()}”` : fileName ? 'Add what the candidate said below' : 'Email reply, letter or a note of a phone call'}</div>
          </div>
          {attached ? (
            <Chip tone="g" icon="checkCircle">
              Attached
            </Chip>
          ) : (
            <Chip tone="n" icon="upload">
              Required
            </Chip>
          )}
        </div>
        <div className="row" style={{ gap: 10, marginTop: 10, alignItems: 'flex-start' }}>
          <TextArea
            value={note}
            onChange={v => {
              setNote(v)
              setErr(null)
            }}
            height={56}
            ariaLabel="What the candidate said"
            placeholder="Or type what the candidate said, e.g. “Yes, please keep my CV for future roles.”"
            style={{ flex: 1 }}
          />
          <Input type="date" value={receivedOn} onChange={setReceivedOn} ariaLabel="Date the candidate agreed" style={{ width: 150 }} />
        </div>
      </Field>

      <Note tone="a" icon="warning">
        Without recorded agreement, retention cannot be extended.
      </Note>
    </Dialog>
  )
}

/** HR passes the reminder on, then confirms it. */
function RemindDialog({ row, onClose, onDone }: { row: Row; onClose: () => void; onDone: (message: string) => Promise<void> }) {
  const { data, error } = useLoad<{ name: string; contact: string | null; text: string }>(`/privacy/retention/${row.application_id}/reminder`)

  if (error || !data) {
    return (
      <Dialog width={500} title="Reminder" sub={row.code} onClose={onClose}>
        {error ? <Note tone="r" icon="alertCircle">{error}</Note> : <span className="t2">Loading…</span>}
      </Dialog>
    )
  }

  return (
    <TellDialog
      title={`Remind ${data.name}`}
      sub={data.contact ?? 'No email address on file'}
      text={data.text}
      statement="I have reminded them"
      onClose={onClose}
      onConfirm={async () => {
        const { data: result } = await api.post<{ message: string }>(`/privacy/retention/${row.application_id}/remind`, { told: true })
        await onDone(result.message)
      }}
    />
  )
}
