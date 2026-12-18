import { useEffect, useRef, useState, type DragEvent } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import api, { errorMessage } from '../../api'
import { useLoad, useToast } from '../../ui'
import { Av, Bl, Btn, Dialog, Hd, Ic, Input, Note, PageError, PageLoading, Rd, Select } from '../../ui/kit'

interface Card {
  application_id: string
  code: string
  name: string | null
  initials: string | null
  stage: string
  status: string
  tone: 'n' | 'a' | 'g' | 'r'
  chosen: boolean
  allowed: string[]
}

interface Board {
  position: { id: string; title: string }
  positions: { id: string; title: string; count: number }[]
  columns: { stage: string; label: string; items: Card[] }[]
  close_reasons: string[]
}

const SHOWN = 2

/** /hr/pipeline: the board for the chosen (or first) position. */
export default function Pipeline() {
  const [params, setParams] = useSearchParams()
  const { data: positions, error } = useLoad<{ id: string; title: string; status: string; cv_count?: number }[] | { positions: { id: string; title: string; status: string; cv_count?: number }[] }>('/positions')
  const list = Array.isArray(positions) ? positions : positions?.positions
  if (error) return <PageError message={error} />
  if (!list) return <PageLoading />
  const id = params.get('position') ?? [...list].filter(p => p.status === 'approved').sort((a, b) => (b.cv_count ?? 0) - (a.cv_count ?? 0))[0]?.id ?? list[0]?.id
  if (!id) return <Hd title="Pipeline" ds="Create a position first." />
  return <PipelineBoard key={id} positionId={id} onSwitch={p => setParams({ position: p })} />
}

/** Screen 25: where everyone is, from Applied to Hired or Closed. */
function PipelineBoard({ positionId, onSwitch }: { positionId: string; onSwitch: (id: string) => void }) {
  const navigate = useNavigate()
  const toast = useToast()
  const { data, setData, error, reload } = useLoad<Board>(`/pipeline/positions/${positionId}`)
  const [dragging, setDragging] = useState<Card | null>(null)
  const [over, setOver] = useState<string | null>(null)
  const [closing, setClosing] = useState<Card | null>(null)
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const [settled, setSettled] = useState<string | null>(null)
  const [menuFor, setMenuFor] = useState<string | null>(null)

  if (error) return <PageError message={error} onRetry={reload} />
  if (!data) return <PageLoading />

  const fromLabel = (card: Card) => data.columns.find(c => c.items.some(i => i.application_id === card.application_id))?.label ?? ''

  // Move the card on screen first, then save; put it back if the save fails.
  const move = async (card: Card, to: string) => {
    const before = data
    const columns = data.columns.map(c => ({
      ...c,
      items: c.stage === to ? [{ ...card, stage: to }, ...c.items.filter(i => i.application_id !== card.application_id)] : c.items.filter(i => i.application_id !== card.application_id),
    }))
    setData({ ...data, columns })
    setSettled(card.application_id)
    try {
      await api.post(`/pipeline/applications/${card.application_id}/move`, { to_stage: to })
      toast(`${card.name ?? card.code} moved to ${data.columns.find(c => c.stage === to)?.label}`)
      reload()
    } catch (e) {
      setData(before)
      toast(errorMessage(e), true)
    }
  }

  // Closing asks for a reason first; every other move saves straight away.
  const send = (card: Card, to: string) => {
    if (to === 'closed') setClosing(card)
    else void move(card, to)
  }

  const drop = (e: DragEvent, to: string) => {
    e.preventDefault()
    setOver(null)
    const card = dragging
    setDragging(null)
    if (card?.allowed.includes(to)) send(card, to)
  }

  return (
    <>
      <Hd title="Pipeline" ds={`${data.position.title}. Move each person to the next stage. Closing needs a reason.`}>
        <Select
          value={positionId}
          icon="work"
          style={{ width: 280 }}
          ariaLabel="Position"
          options={data.positions.map(p => ({ value: p.id, label: p.title, hint: `${p.count}` }))}
          onChange={onSwitch}
        />
      </Hd>

      <div className="gr" style={{ gridTemplateColumns: 'repeat(7,minmax(0,1fr))', gap: 8, flex: 1, minHeight: 'calc(100vh - 166px)' }}>
        {data.columns.map(col => {
          const allowed = dragging ? dragging.allowed.includes(col.stage) : false
          const open = expanded[col.stage]
          const items = open ? col.items : col.items.slice(0, SHOWN)
          return (
            <div
              key={col.stage}
              className="panel"
              style={{
                borderColor: allowed ? '#d8323b' : col.stage === 'offer' && col.items.length ? '#d8323b' : undefined,
                boxShadow: allowed && over === col.stage ? '0 0 0 3px rgba(216,50,59,.35)' : undefined,
                transition: 'border-color .15s, box-shadow .15s',
              }}
              onDragOver={e => {
                if (allowed) {
                  e.preventDefault()
                  setOver(col.stage)
                }
              }}
              onDragLeave={() => setOver(o => (o === col.stage ? null : o))}
              onDrop={e => drop(e, col.stage)}
            >
              <div className="row" style={{ padding: '11px 11px', borderBottom: '1px solid var(--line)', fontSize: 13.5 }}>
                <b className="grow">{col.label}</b>
                <span className="ver">{col.items.length}</span>
              </div>
              <div className="col" style={{ gap: 8, padding: 7 }}>
                {items.map(card => (
                  <div
                    key={card.application_id}
                    className={`in c pcard${dragging?.application_id === card.application_id ? ' dragging' : ''}${settled === card.application_id ? ' settle' : ''}${col.stage === 'closed' ? ' muted' : ''}`}
                    style={{ display: 'block', padding: '10px 8px', zIndex: menuFor === card.application_id ? 5 : undefined }}
                    draggable={card.allowed.length > 0}
                    onDragStart={e => {
                      e.dataTransfer.effectAllowed = 'move'
                      e.dataTransfer.setData('text/plain', card.application_id)
                      setDragging(card)
                    }}
                    onDragEnd={() => {
                      setDragging(null)
                      setOver(null)
                    }}
                    onAnimationEnd={() => setSettled(null)}
                    onClick={() => navigate(`/hr/candidates/${card.application_id}`)}
                    title="Click to open the record. Drag to move."
                  >
                    <div className="row" style={{ gap: 5, marginBottom: 6 }}>
                      {card.name ? <Av name={card.name} initials={card.initials ?? undefined} size={23} /> : <Bl size={23} />}
                      <b className="nw s13 grow" style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {card.name ?? card.code}
                      </b>
                      {card.allowed.length > 0 && (
                        <MoveMenu
                          label={card.name ?? card.code}
                          options={data.columns.filter(c => card.allowed.includes(c.stage))}
                          open={menuFor === card.application_id}
                          onToggle={show => setMenuFor(show ? card.application_id : null)}
                          onPick={to => send(card, to)}
                        />
                      )}
                    </div>
                    {card.tone === 'n' ? (
                      <div className="sub">{card.status}</div>
                    ) : (
                      <span
                        className={`chip ${card.tone}`}
                        style={{ height: 'auto', padding: '4px 7px', whiteSpace: 'normal', fontSize: 12, lineHeight: 1.3, display: 'flex' }}
                      >
                        <Ic n={card.tone === 'g' ? 'checkCircle' : 'alertCircle'} />
                        {card.status}
                      </span>
                    )}
                  </div>
                ))}
                {col.items.length === 0 && (
                  <div className="dash" style={{ height: 78, fontSize: 12.5, textAlign: 'center', padding: '0 12px' }}>
                    {col.stage === 'hired' ? 'Drop here when hired' : 'Nobody here'}
                  </div>
                )}
                {col.items.length > SHOWN && (
                  <div
                    className="sub c"
                    role="button"
                    tabIndex={0}
                    style={{ textAlign: 'center', cursor: 'pointer' }}
                    onClick={() => setExpanded(x => ({ ...x, [col.stage]: !open }))}
                    onKeyDown={e => e.key === 'Enter' && setExpanded(x => ({ ...x, [col.stage]: !open }))}
                  >
                    {open ? 'Show fewer' : `See ${col.items.length - SHOWN} more`}
                  </div>
                )}
              </div>
            </div>
          )
        })}
      </div>

      {closing && (
        <CloseDialog
          card={closing}
          from={fromLabel(closing)}
          position={data.position.title}
          reasons={data.close_reasons}
          onClose={() => setClosing(null)}
          onDone={messageId => {
            setClosing(null)
            reload()
            toast(`${closing.name ?? closing.code} closed. A message is drafted for you to check.`)
            void messageId
          }}
        />
      )}
    </>
  )
}

/** Moves a card without dragging, for keyboards and touch screens. */
function MoveMenu({
  label,
  options,
  open,
  onToggle,
  onPick,
}: {
  label: string
  options: { stage: string; label: string }[]
  open: boolean
  onToggle: (show: boolean) => void
  onPick: (stage: string) => void
}) {
  const box = useRef<HTMLSpanElement>(null)

  useEffect(() => {
    if (!open) return
    const away = (e: MouseEvent) => !box.current?.contains(e.target as Node) && onToggle(false)
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onToggle(false)
    document.addEventListener('mousedown', away)
    window.addEventListener('keydown', esc)
    return () => {
      document.removeEventListener('mousedown', away)
      window.removeEventListener('keydown', esc)
    }
  }, [open, onToggle])

  const pick = (stage: string) => {
    onToggle(false)
    onPick(stage)
  }

  return (
    // Clicks in the menu must not open the candidate record behind it.
    <span ref={box} style={{ position: 'relative', flex: 'none' }} onClick={e => e.stopPropagation()} onKeyDown={e => e.stopPropagation()}>
      <span className="pen" role="button" tabIndex={0} title="Move to another stage" aria-label={`Move ${label}`} aria-expanded={open} onClick={() => onToggle(!open)} onKeyDown={e => e.key === 'Enter' && onToggle(!open)}>
        <Ic n="chevronDown" />
      </span>
      {open && (
        <div className="pop" role="menu" style={{ right: 0, top: 26, minWidth: 138 }}>
          <div className="grp">Move to</div>
          {options.map(o => (
            <div key={o.stage} className="opt" role="menuitem" tabIndex={0} onClick={() => pick(o.stage)} onKeyDown={e => e.key === 'Enter' && pick(o.stage)}>
              {o.label}
            </div>
          ))}
        </div>
      )}
    </span>
  )
}

/** Screen 26: every closed candidate has a recorded reason. */
export function CloseDialog({
  card,
  from,
  position,
  reasons,
  onClose,
  onDone,
}: {
  card: { application_id: string; code: string; name: string | null }
  from: string
  position: string
  reasons: string[]
  onClose: () => void
  onDone: (messageId: string) => void
}) {
  const toast = useToast()
  const [reason, setReason] = useState(reasons[0])
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)

  const confirm = async () => {
    setBusy(true)
    try {
      const r = await api.post<{ message_id: string }>(`/pipeline/applications/${card.application_id}/close`, { reason, note })
      onDone(r.data.message_id)
    } catch (e) {
      toast(errorMessage(e), true)
      setBusy(false)
    }
  }

  return (
    <Dialog
      width={540}
      icon="archive"
      tone="n"
      title={`Close ${card.name ?? card.code}?`}
      sub={`${position} · moving from ${from} to Closed`}
      onClose={onClose}
      footer={
        <>
          <Btn onClick={onClose}>Cancel</Btn>
          <Btn kind="p" busy={busy} onClick={() => void confirm()}>
            Close and draft message
          </Btn>
        </>
      }
    >
      <div style={{ minWidth: 0 }}>
        <div className="lab">Reason for closing</div>
        <div className="col" role="radiogroup" style={{ gap: 7 }}>
          {reasons.map(r => (
            <div
              key={r}
              role="radio"
              aria-checked={reason === r}
              tabIndex={0}
              className={`in c${reason === r ? ' sel' : ''}`}
              style={{ padding: '11px 14px' }}
              onClick={() => setReason(r)}
              onKeyDown={e => e.key === 'Enter' && setReason(r)}
            >
              <Rd on={reason === r} />
              {r}
            </div>
          ))}
        </div>
      </div>
      <div style={{ minWidth: 0 }}>
        <div className="lab">
          Note{' '}
          <span className="t3" style={{ fontWeight: 400, marginLeft: -4 }}>
            (optional)
          </span>
        </div>
        <Input value={note} onChange={setNote} placeholder="Anything HR should remember" ariaLabel="Note" style={{ fontSize: 13.5 }} />
      </div>
      <Note tone="b" icon="mail">
        An outcome message is drafted for HR to check, pass on and confirm.
      </Note>
    </Dialog>
  )
}
