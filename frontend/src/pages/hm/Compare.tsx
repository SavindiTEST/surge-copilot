import { useState } from 'react'
import { Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import api, { errorMessage } from '../../api'
import { useLoad, useToast } from '../../ui'
import { Av, Bar, Btn, Dialog, Hd, Ic, Note, PageError, PageLoading, TextArea } from '../../ui/kit'
import type { HmPosition } from './Decisions'

interface Column {
  application_id: string
  code: string
  name: string
  initials: string
  stage: string
  ai_score: number | null
  interviewers: { id: string; name: string; initials: string }[]
  total: number
  max_total: number
  scores: { criterion_id: string; criterion: string; by_interviewer: (number | null)[]; notes_by_interviewer: string[]; disagree: boolean }[]
  cv_evidence: { skill: string; must: boolean; strength: string; quote: string | null }[]
  unfinished: boolean
  outdated_score: boolean
  strengths: string[]
  concerns: string[]
  overall: string[]
  summary_status: string
}

interface CompareData {
  position: { id: string; title: string; reference: string | null }
  criteria: { id: string; name: string }[]
  columns: Column[]
  decided: { application_id: string; at: string; name: string; can_change: boolean; at_offer_stage: boolean } | null
  /** Everyone on this position who can be compared. */
  available: { application_id: string; name: string; stage_label: string }[]
}

/** The server compares at most this many at once. */
const MAX_COMPARED = 4

/** Stages at which a decision can be recorded. */
const DECIDABLE = ['interview', 'manager_review', 'offer']
/** The shortest reason the server accepts. */
const MIN_WORDS_LENGTH = 10
const REASONS = ['Best interview score', 'Strongest project', 'Best fit for the team']
const CELL = { padding: '13px 14px', borderLeft: '1px solid var(--line)', borderTop: '1px solid var(--line)', fontSize: 13.5 } as const
const SECTION = { padding: '13px 17px', borderTop: '1px solid var(--line)' } as const

const firstName = (n: string) => n.split(' ')[0]
const shortName = (n: string) => {
  const [f, ...rest] = n.split(' ')
  return rest.length ? `${f} ${rest[rest.length - 1][0]}.` : f
}
/** "Technical knowledge" → "Technical", "Learning mindset" → "Learning", as in the design. */
const rowLabel = (c: string) => (/^(technical|learning)/i.test(c) ? c.split(' ')[0] : c)

/** /hm/compare: the first position that is ready. */
export function CompareIndex() {
  const { data, error } = useLoad<{ positions: HmPosition[] }>('/hiring/overview')
  if (error) return <PageError message={error} />
  if (!data) return <PageLoading />
  const target = data.positions.find(p => p.ready) ?? data.positions.find(p => p.finalists.length > 0) ?? data.positions[0]
  if (!target) return <Hd title="Compare candidates" ds="You are not on any position yet." />
  return <Navigate to={`/hm/positions/${target.id}/compare`} replace />
}

/** Screen 23: finalists side by side on the same rubric; screen 24 records the decision. */
export default function Compare() {
  const { id = '' } = useParams()
  const navigate = useNavigate()
  const toast = useToast()
  // The picked candidates live in the address, so a refresh keeps them.
  const [search, setSearch] = useSearchParams()
  const picked = search.get('ids')
  const { data, error, loading, reload } = useLoad<CompareData>(`/hiring/positions/${id}/compare`, picked ? { ids: picked } : undefined)
  const [hover, setHover] = useState<string | null>(null)
  const [choosing, setChoosing] = useState<Column | null>(null)
  const [exporting, setExporting] = useState(false)
  const [note, setNote] = useState<OpenNote | null>(null)
  const [quotes, setQuotes] = useState<Column | null>(null)

  if (error) return <PageError message={error} onRetry={reload} />
  if (!data) return <PageLoading />

  const cols = data.columns
  const interviewerCount = Math.max(0, ...cols.map(c => c.interviewers.length))
  // Everyone who interviewed anyone shown here, each listed once.
  const people = [...new Map(cols.flatMap(c => c.interviewers).map(p => [p.id, p])).values()]
  const each = interviewerCount === 1 ? 'one interviewer' : interviewerCount === 2 ? 'two interviewers each' : `${interviewerCount} interviewers each`

  const exportPdf = async () => {
    setExporting(true)
    try {
      const ids = cols.map(c => c.application_id).join(',')
      const r = await api.get(`/hiring/positions/${id}/compare/pdf`, { params: { ids }, responseType: 'blob' })
      const url = URL.createObjectURL(r.data as Blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `comparison-${data.position.title.replace(/\W+/g, '-')}.pdf`
      a.click()
      URL.revokeObjectURL(url)
      toast('Comparison downloaded. The export is in the audit log.')
    } catch (e) {
      toast(errorMessage(e), true)
    } finally {
      setExporting(false)
    }
  }

  const shown = cols.map(c => c.application_id)
  // While the new comparison loads, the ticks already show what was just picked.
  const ticked = loading && picked ? picked.split(',') : shown
  const toggle = (applicationId: string) => {
    const next = shown.includes(applicationId) ? shown.filter(x => x !== applicationId) : [...shown, applicationId]
    setSearch({ ids: next.join(',') }, { replace: true })
  }

  const grid = { display: 'grid', gridTemplateColumns: `200px repeat(${Math.max(1, cols.length)},minmax(190px,1fr))`, overflowX: 'auto', flexShrink: 0 } as const

  return (
    <>
      <Hd title="Compare candidates" ds={`${data.position.title}. Same skills list, same rubric${interviewerCount ? `, ${each}` : ''}.`}>
        <Btn icon="pdf" busy={exporting} onClick={() => void exportPdf()} disabled={cols.length === 0} why="No candidates to compare yet">
          Export PDF
        </Btn>
      </Hd>

      {data.available.length > 0 && (
        <div role="group" aria-label="Candidates to compare">
          <div className="s13 t2" style={{ marginBottom: 6 }}>
            Candidates to compare (up to {MAX_COMPARED}){loading && <span role="status"> · Updating…</span>}
          </div>
          <div className="row" style={{ flexWrap: 'wrap' }}>
            {data.available.map(a => {
              const on = ticked.includes(a.application_id)
              // One candidate always stays, and no more than the maximum can be added.
              const locked = on ? ticked.length === 1 : ticked.length >= MAX_COMPARED
              return (
                <button
                  key={a.application_id}
                  type="button"
                  role="checkbox"
                  aria-checked={on}
                  className={`in c${on ? ' sel' : ''}`}
                  style={{ padding: '8px 14px', borderRadius: 99, fontSize: 13.5, color: 'inherit', fontFamily: 'inherit', opacity: locked && !on ? 0.5 : 1 }}
                  disabled={loading || locked}
                  title={locked ? (on ? 'Keep at least one candidate' : `Remove one first. You can compare ${MAX_COMPARED} at a time`) : a.stage_label}
                  onClick={() => toggle(a.application_id)}
                >
                  {on && <Ic n="check" />}
                  {a.name}
                </button>
              )
            })}
          </div>
        </div>
      )}

      {data.decided && (
        <Note tone="b" icon="checkCircle">
          <b>{data.decided.name}</b> is the current choice for this position.{' '}
          {data.decided.can_change ? 'You can change it to another candidate below.' : 'They have been hired, so the choice can no longer be changed.'}
        </Note>
      )}

      {cols.length === 0 ? (
        <Note tone="b">There are no candidates to compare for this position yet.</Note>
      ) : (
        <div className="panel" style={grid}>
          <div />
          {cols.map(c => (
            <div key={c.application_id} style={{ ...CELL, borderTop: 0 }}>
              <div className="row" style={{ gap: 12 }}>
                <Av name={c.name} initials={c.initials} size={38} />
                <div className="grow">
                  <div className="ttl">{c.name}</div>
                  <div className="sub">CV score {c.ai_score ?? '—'}</div>
                  {c.ai_score !== null && <Bar value={c.ai_score} thin style={{ display: 'block', margin: '5px 0 3px', maxWidth: 140 }} />}
                  {c.unfinished && <span className="tag a">Interview incomplete</span>}
                  {c.outdated_score && <span className="tag a">Score uses an older skills list</span>}
                </div>
              </div>
            </div>
          ))}

          <div style={SECTION}>
            <div className="s13 t2">CV evidence</div>
          </div>
          {cols.map(c => (
            <div key={c.application_id} style={CELL}>
              {c.cv_evidence.length ? (
                <>
                  <div>
                    Meets {c.cv_evidence.filter(e => e.must && ['strong', 'met'].includes(e.strength)).length} of {c.cv_evidence.filter(e => e.must).length} must-have skills
                  </div>
                  <Btn sm icon="doc" onClick={() => setQuotes(c)}>
                    See evidence
                  </Btn>
                </>
              ) : (
                <span className="t3">No CV evidence yet</span>
              )}
            </div>
          ))}

          <div style={SECTION}>
            <div className="s13 t2" style={{ marginBottom: 6 }}>
              Interview, by criterion
            </div>
            <div className="t3" style={{ fontSize: 12.5 }}>
              Click a score to read the note
            </div>
            <div className="row" style={{ marginTop: 8, gap: 6, flexWrap: 'wrap' }}>
              {people.map((p, i) => (
                <span key={p.id} className="row" style={{ gap: 6 }}>
                  <Av name={p.name} initials={p.initials} size={20} />
                  <span className="nw">{i === 0 ? firstName(p.name) : shortName(p.name)}</span>
                </span>
              ))}
            </div>
          </div>
          {cols.map(c => (
            <div key={c.application_id} style={CELL}>
              {c.interviewers.length === 0 ? (
                <span className="t3">Not interviewed yet</span>
              ) : (
                <Scores column={c} hover={hover} onHover={setHover} onNote={setNote} />
              )}
            </div>
          ))}

          {(['Overall', 'Strengths', 'Concerns'] as const).map(kind => (
            <Section key={kind} kind={kind} cols={cols} />
          ))}

          <div style={SECTION}>
            <div className="s13 t2" style={{ marginBottom: 6 }}>
              Your decision
            </div>
          </div>
          {cols.map(c => {
            const chosen = data.decided?.application_id === c.application_id
            const blocked = blockedReason(c, data.decided)
            return (
              <div key={c.application_id} style={CELL}>
                {chosen ? (
                  <Btn full kind="p" icon="checkCircle">
                    {firstName(c.name)} chosen
                  </Btn>
                ) : (
                  <>
                    <Btn full kind={!data.decided && c === cols[0] ? 'p' : ''} disabled={blocked !== null} why={blocked ?? undefined} onClick={() => setChoosing(c)}>
                      {data.decided ? 'Change to' : 'Choose'} {firstName(c.name)}
                    </Btn>
                    {blocked && (
                      <div className="t3" style={{ marginTop: 6, fontSize: 12.5 }}>
                        {blocked}
                      </div>
                    )}
                  </>
                )}
              </div>
            )
          })}
        </div>
      )}

      <Note tone="b" icon="scale">
        Shown in alphabetical order. The AI does not recommend anyone. <b>Disagree</b> marks a gap of 2 or more between interviewers.
      </Note>

      {note && (
        <Dialog icon="edit" tone="b" title={`${note.criterion}: ${note.score} of 5`} sub={`${note.interviewer} on ${note.candidate}`} onClose={() => setNote(null)} footer={<Btn onClick={() => setNote(null)}>Close</Btn>}>
          <div style={{ whiteSpace: 'pre-wrap' }}>{note.text || <span className="t3">No note was written for this score.</span>}</div>
        </Dialog>
      )}

      {quotes && (
        <Dialog width={620} icon="doc" tone="b" title={`CV evidence for ${quotes.name}`} sub={data.position.title} onClose={() => setQuotes(null)} footer={<Btn onClick={() => setQuotes(null)}>Close</Btn>}>
          <div style={{ maxHeight: '50vh', overflowY: 'auto' }}>
            {quotes.cv_evidence.map(e => (
              <div key={e.skill} style={{ padding: '8px 0', borderTop: '1px solid var(--line)' }}>
                <b>{e.skill}</b>{' '}
                <span className={`tag ${e.strength === 'missing' ? 'r' : e.strength === 'partial' ? 'a' : 'g'}`}>
                  {e.strength === 'missing' ? 'Not met' : e.strength === 'partial' ? 'Partly met' : 'Met'}
                </span>
                <span className="t3"> {e.must ? 'Must have' : 'Nice to have'}</span>
                <div className="t2" style={{ marginTop: 3 }}>{e.quote ? `“${e.quote}”` : 'Nothing found in the CV'}</div>
              </div>
            ))}
          </div>
        </Dialog>
      )}

      {choosing && (
        <DecisionDialog
          column={choosing}
          position={data.position}
          replacing={data.decided}
          compared={cols.map(c => c.application_id)}
          onClose={() => setChoosing(null)}
          onDone={() => {
            setChoosing(null)
            toast(`Decision recorded for ${choosing.name}. HR has been told.`)
            navigate('/hm')
          }}
        />
      )}
    </>
  )
}

/** Why this candidate cannot be chosen, or null when they can. */
function blockedReason(c: Column, decided: CompareData['decided']) {
  if (decided && !decided.can_change) return 'The choice can no longer be changed'
  if (c.summary_status === 'not_interviewed') return 'Not interviewed yet'
  if (!DECIDABLE.includes(c.stage)) return 'Not at the interview stage'
  return null
}

function Section({ kind, cols }: { kind: 'Overall' | 'Strengths' | 'Concerns'; cols: Column[] }) {
  return (
    <>
      <div style={SECTION}>
        <div className="s13 t2" style={{ marginBottom: 6 }}>
          {kind}
          <div style={{ marginTop: 6 }}>
            <span className="tag g">
              <Ic n="check" />
              Approved summary
            </span>
          </div>
        </div>
      </div>
      {cols.map(c => {
        const items = kind === 'Strengths' ? c.strengths : kind === 'Overall' ? c.overall : c.concerns
        return (
          <div key={c.application_id} style={CELL}>
            {items.length ? items.join(' ') : <span className="t3">{c.summary_status === 'not_interviewed' ? 'Not interviewed yet' : c.summary_status === 'approved' ? 'None noted' : 'No summary shared'}</span>}
          </div>
        )
      })}
    </>
  )
}

interface OpenNote {
  candidate: string
  interviewer: string
  criterion: string
  score: number
  text: string
}

/** One candidate's scores: a column per interviewer, headed by their initials. */
function Scores({ column, hover, onHover, onNote }: { column: Column; hover: string | null; onHover: (id: string | null) => void; onNote: (note: OpenNote) => void }) {
  const disagreements = column.scores.filter(s => s.disagree)
  return (
    <>
      <div className="row" style={{ gap: 0, marginBottom: 4 }}>
        <span style={{ width: 111, flex: 'none' }} />
        {column.interviewers.map(p => (
          <span key={p.id} title={p.name} style={{ width: 24, flex: 'none' }}>
            <Av name={p.name} initials={p.initials} size={20} />
          </span>
        ))}
      </div>
      {column.scores.map(s => (
        <div
          key={s.criterion_id}
          className="row"
          style={{ height: 26, gap: 0, fontSize: 13.5, borderRadius: 6, background: hover === s.criterion_id ? 'rgba(255,255,255,.06)' : undefined, transition: 'background .15s' }}
          onMouseEnter={() => onHover(s.criterion_id)}
          onMouseLeave={() => onHover(null)}
        >
          <span className="t2" style={{ width: 111, flex: 'none', fontSize: 13.5 }}>
            {rowLabel(s.criterion)}
          </span>
          {s.by_interviewer.map((v, i) => (
            <button
              key={i}
              type="button"
              disabled={v === null}
              title={v === null ? 'No score' : `Read ${column.interviewers[i]?.name}'s note`}
              onClick={() => onNote({ candidate: column.name, interviewer: column.interviewers[i]?.name ?? 'Interviewer', criterion: s.criterion, score: v as number, text: s.notes_by_interviewer[i] ?? '' })}
              style={{ width: 24, flex: 'none', padding: 0, background: 'none', border: 0, font: 'inherit', fontWeight: 700, textDecoration: v === null ? undefined : 'underline', cursor: v === null ? 'default' : 'pointer', color: s.disagree ? 'var(--a)' : 'inherit' }}
            >
              {v ?? '—'}
            </button>
          ))}
        </div>
      ))}
      <div className="row" style={{ borderTop: '1px solid var(--line)', marginTop: 5, paddingTop: 7 }}>
        <span className="t2">Total</span>
        <span className="sp" />
        <b>
          {column.total} of {column.max_total}
        </b>
      </div>
      {disagreements.map(s => {
        const given = s.by_interviewer.filter((v): v is number => v !== null)
        return (
          <div key={s.criterion_id} className="row" style={{ marginTop: 8, gap: 6, color: 'var(--a)', fontSize: 13 }}>
            <Ic n="warning" />
            <span>
              Disagree on {rowLabel(s.criterion)}: {Math.max(...given)} vs {Math.min(...given)}
            </span>
          </div>
        )
      })}
    </>
  )
}

/** Screen 24: record the decision with a main reason, the manager's own words and a snapshot. */
function DecisionDialog({
  column,
  position,
  replacing,
  compared,
  onClose,
  onDone,
}: {
  column: Column
  position: { title: string }
  replacing: CompareData['decided']
  compared: string[]
  onClose: () => void
  onDone: () => void
}) {
  const toast = useToast()
  const [reason, setReason] = useState(REASONS[0])
  const [words, setWords] = useState('')
  const [busy, setBusy] = useState(false)
  const missing = Math.max(0, MIN_WORDS_LENGTH - words.trim().length)
  const ok = missing === 0

  const confirm = async () => {
    setBusy(true)
    try {
      await api.post(`/hiring/decisions/${column.application_id}`, {
        decision: 'hire',
        main_reason: reason,
        rationale: words.trim(),
        snapshot: { compared },
        replaces: replacing?.application_id,
      })
      onDone()
    } catch (e) {
      toast(errorMessage(e), true)
      setBusy(false)
    }
  }

  return (
    <Dialog
      width={550}
      icon="gavel"
      tone="red"
      title={replacing ? `Change the choice to ${column.name}?` : `Choose ${column.name} for this position?`}
      sub={position.title}
      onClose={onClose}
      footer={
        <>
          <span className="sp" />
          <Btn onClick={onClose}>Back to comparison</Btn>
          <Btn kind="p" disabled={!ok} why="Write the reason in your own words first" busy={busy} onClick={() => void confirm()}>
            {replacing ? 'Confirm change' : 'Confirm decision'}
          </Btn>
        </>
      }
    >
      {replacing && (
        <Note tone="a" icon="warning">
          This replaces {replacing.name}, who is put on hold. Their earlier decision stays in the history, and any offer message not yet recorded as told is removed.
          {replacing.at_offer_stage && ` ${replacing.name} is already at the offer stage, so ask HR to contact them if an offer has gone out.`}
        </Note>
      )}
      <div className="row">
        <div className="in grow" style={{ display: 'block' }}>
          <div className="sub">CV score</div>
          <b>{column.ai_score === null ? '—' : `${column.ai_score} of 100`}</b>
        </div>
        <div className="in grow" style={{ display: 'block' }}>
          <div className="sub">Interview</div>
          <b>
            {column.total} of {column.max_total}
          </b>
        </div>
        <div className="in grow" style={{ display: 'block' }}>
          <div className="sub">Interviewed by</div>
          <b>{column.interviewers.map((p, i) => (i === 0 ? firstName(p.name) : shortName(p.name))).join(', ') || '—'}</b>
        </div>
      </div>
      <div style={{ minWidth: 0 }}>
        <div className="lab">Main reason</div>
        <div className="row" role="radiogroup" style={{ flexWrap: 'wrap' }}>
          {REASONS.map(r => (
            <span
              key={r}
              role="radio"
              aria-checked={reason === r}
              tabIndex={0}
              className={`in c${reason === r ? ' sel' : ''}`}
              style={{ padding: '8px 14px', borderRadius: 99, fontSize: 13.5 }}
              onClick={() => setReason(r)}
              onKeyDown={e => e.key === 'Enter' && setReason(r)}
            >
              {r}
            </span>
          ))}
        </div>
      </div>
      <div style={{ minWidth: 0 }}>
        <div className="lab">
          In your own words{' '}
          <span className="t3" style={{ fontWeight: 400, marginLeft: -4 }}>
            (required)
          </span>
        </div>
        <TextArea value={words} onChange={setWords} height={72} placeholder="Why this candidate, based on the interviews and evidence." ariaLabel="Reason in your own words" />
        {!ok && (
          <div className="t3" role="status" style={{ marginTop: 6, fontSize: 12.5 }}>
            Write {missing} more character{missing === 1 ? '' : 's'} to confirm.
          </div>
        )}
      </div>
      <Note tone="b" icon="camera">
        A snapshot of what you viewed (scores, summaries, list version) is saved with this decision.
      </Note>
    </Dialog>
  )
}
