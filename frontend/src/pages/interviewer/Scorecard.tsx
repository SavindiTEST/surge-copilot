import { useEffect, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import api, { errorMessage } from '../../api'
import { useLoad, useSync, useToast } from '../../ui'
import { Av, Bl, Btn, Hd, Ic, Input, Note, PageError, PageLoading } from '../../ui/kit'

interface Criterion {
  id: string
  name: string
  short: string
  description: string
  score: number | null
  note: string
}

interface Sheet {
  application_id: string
  candidate: { code: string; name: string | null; initials: string }
  position: { id: string; title: string }
  criteria: Criterion[]
  status: 'submitted' | 'draft' | 'not_started'
  summary_status: 'draft' | 'approved' | null
  locked: boolean
  can_score: boolean
}

type Entries = Record<string, { score: number | null; note: string }>

const BOX = { width: 37, height: 37, borderRadius: 9, display: 'grid', placeItems: 'center', fontWeight: 600 } as const

/** Screen 20: the shared rubric. Every score is required, notes are optional, drafts autosave. */
export default function Scorecard() {
  const { id = '' } = useParams()
  const navigate = useNavigate()
  const toast = useToast()
  const { data, setData, error, reload } = useLoad<Sheet>(`/interviews/${id}/scorecard`)
  const [entries, setEntries] = useState<Entries>({})
  const [saved, setSaved] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const [busy, setBusy] = useState<'save' | 'summary' | null>(null)
  const [changed, setChanged] = useState(false)
  const inFlight = useRef<Promise<void>>(Promise.resolve())
  const timer = useRef<number | undefined>(undefined)
  const reopened = useRef(false)

  // Fill the sheet once per candidate; saves must not overwrite what is being typed.
  useSync(data?.application_id, () => data && setEntries(Object.fromEntries(data.criteria.map(c => [c.id, { score: c.score, note: c.note }]))))

  useEffect(() => () => window.clearTimeout(timer.current), [])

  if (error) return <PageError message={error} onRetry={reload} />
  if (!data) return <PageLoading />

  const name = data.candidate.name ?? data.candidate.code
  const locked = data.locked
  const editable = data.can_score && !locked

  const persist = (next: Entries) => {
    window.clearTimeout(timer.current)
    setSaved('saving')
    timer.current = window.setTimeout(() => {
      inFlight.current = inFlight.current.then(async () => {
        try {
          await reopenIfSaved()
          await api.put(`/interviews/${id}/scorecard/draft`, { scores: next })
          setSaved('saved')
        } catch (e) {
          setSaved('error')
          toast(errorMessage(e), true)
        }
      })
    }, 600)
  }

  // Changing saved scores moves them back to a draft until they are saved again.
  const reopenIfSaved = async () => {
    if (data.status !== 'submitted' || reopened.current) return
    const r = await api.post<Sheet>(`/interviews/${id}/scorecard/reopen`)
    reopened.current = true
    setData(r.data)
  }

  const change = (criterionId: string, patch: Partial<{ score: number | null; note: string }>) => {
    if (!editable) return
    const next = { ...entries, [criterionId]: { ...(entries[criterionId] ?? { score: null, note: '' }), ...patch } }
    setEntries(next)
    setChanged(true)
    persist(next)
  }

  const rows = data.criteria.map(c => ({ ...c, score: entries[c.id]?.score ?? null, note: entries[c.id]?.note ?? '' }))
  const scored = rows.filter(r => r.score !== null)
  const total = scored.reduce((s, r) => s + (r.score ?? 0), 0)
  const left = rows.length - scored.length
  const ready = left === 0
  // True once the scores on screen are the ones the hiring manager can see.
  const isSaved = data.status === 'submitted' && !changed

  const saveScores = async () => {
    window.clearTimeout(timer.current)
    await inFlight.current
    if (isSaved) return
    await reopenIfSaved()
    await api.post(`/interviews/${id}/scorecard/submit`, { scores: entries })
    reopened.current = false
    setChanged(false)
    setSaved('idle')
    setData({ ...data, status: 'submitted', summary_status: null })
  }

  const save = async () => {
    setBusy('save')
    try {
      await saveScores()
      toast('Scores saved. The hiring manager can now see them.')
    } catch (e) {
      toast(errorMessage(e), true)
    } finally {
      setBusy(null)
    }
  }

  const writeSummary = async () => {
    setBusy('summary')
    try {
      await saveScores()
      // The summary page writes a draft if there is none yet.
      navigate(`/interviews/${id}/summary`)
    } catch (e) {
      toast(errorMessage(e), true)
    } finally {
      setBusy(null)
    }
  }

  return (
    <>
      <Hd
        lead={
          <span style={{ alignSelf: 'center', marginTop: 16 }}>
            {data.candidate.name ? <Av name={data.candidate.name} initials={data.candidate.initials} size={44} /> : <Bl size={44} />}
          </span>
        }
        back={{ label: 'Question pack', to: `/interviews/${id}/pack` }}
        title={`Score ${name}`}
        ds="1 is weak, 3 is what we expect, 5 is excellent. Score all of them. Notes are optional."
      >
        {saved !== 'idle' && (
          <span className="row t2 s13" style={{ height: 40, marginRight: 6, gap: 7 }}>
            <Ic n={saved === 'saving' ? 'spinner' : saved === 'error' ? 'alertCircle' : 'check'} className={saved === 'saving' ? 'spin' : undefined} />
            {saved === 'saving' ? 'Saving draft…' : saved === 'error' ? 'Draft not saved' : 'Draft saved'}
          </span>
        )}
        {locked ? (
          <Btn icon="sparkle" to={`/interviews/${id}/summary`}>
            Open summary
          </Btn>
        ) : (
          <>
            <Btn
              icon="sparkle"
              disabled={!ready || !data.can_score || busy === 'save'}
              why={data.can_score ? 'Give every criterion a score first' : 'Scoring opens once the interview is booked'}
              busy={busy === 'summary'}
              busyLabel="Opening…"
              onClick={() => void writeSummary()}
            >
              Write summary
            </Btn>
            <Btn
              kind="p"
              icon="check"
              disabled={!ready || !data.can_score || isSaved || busy === 'summary'}
              why={isSaved ? 'These scores are saved' : data.can_score ? 'Give every criterion a score first' : 'Scoring opens once the interview is booked'}
              busy={busy === 'save'}
              busyLabel="Saving…"
              onClick={() => void save()}
            >
              {isSaved ? 'Scores saved' : 'Save scores'}
            </Btn>
          </>
        )}
      </Hd>

      <div className="panel">
        {rows.map(c => {
          return (
            <div
              key={c.id}
              style={{ display: 'grid', gridTemplateColumns: '225px 225px minmax(0,1fr)', gap: 16, alignItems: 'center', padding: '13px 18px', borderBottom: '1px solid var(--line)' }}
            >
              <div>
                <b>{c.name}</b>
                <div className="sub">{c.description}</div>
              </div>
              <div className="row" style={{ gap: 7 }} role="radiogroup" aria-label={`${c.name} score`}>
                {[1, 2, 3, 4, 5].map(n => (
                  <span
                    key={n}
                    role="radio"
                    aria-checked={c.score === n}
                    tabIndex={editable ? 0 : -1}
                    className={`scb${c.score === n ? ' on' : ''}${editable ? '' : ' ro'}`}
                    style={c.score === n ? { ...BOX, background: '#d8323b' } : { ...BOX, border: '1px solid #6b474b', background: '#241416' }}
                    onClick={() => change(c.id, { score: n })}
                    onKeyDown={e => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), change(c.id, { score: n }))}
                  >
                    {n}
                  </span>
                ))}
              </div>
              <div>
                <Input
                  value={c.note}
                  readOnly={!editable}
                  placeholder="Add a note"
                  ariaLabel={`${c.name} note`}
                  style={{ fontSize: 13.4 }}
                  onChange={v => change(c.id, { note: v })}
                />
              </div>
            </div>
          )
        })}
        <div className="row" style={{ padding: '13px 18px', gap: 18 }}>
          <span className="t2">Total so far</span>
          <span className="sp" />
          <b style={{ fontSize: 21 }}>
            {total} of {scored.length * 5}
          </b>
          <span className="s13 t2">{left === 0 ? 'All scored' : `${left} score${left === 1 ? '' : 's'} left`}</span>
        </div>
      </div>

      <Note tone="b" icon={locked ? 'lock' : 'info'}>
        {locked
          ? data.summary_status === 'approved'
            ? 'These scores are locked because the summary is approved.'
            : 'These scores are locked because the candidate has moved past the interview stage.'
          : isSaved
            ? 'Saved. The hiring manager can see these scores. If you change one, press Save scores again.'
            : `Score all ${rows.length === 5 ? 'five' : rows.length} criteria, then press Save scores. Until then the hiring manager cannot see them.`}
      </Note>
    </>
  )
}
