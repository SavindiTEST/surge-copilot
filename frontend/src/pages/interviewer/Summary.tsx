import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react'
import { useParams } from 'react-router-dom'
import api, { errorMessage } from '../../api'
import { useLoad, useToast } from '../../ui'
import { Btn, Chip, Field, Hd, Ic, Note, PageError, PageLoading, Panel, Shimmer, Tag, TextArea } from '../../ui/kit'

interface SummaryData {
  application_id: string
  candidate: { code: string; name: string | null }
  hiring_managers?: string[]
  max_total?: number
  position: { id: string; title: string }
  submitted: boolean
  scores: { criterion: string; score: number }[]
  notes: { criterion: string; note: string }[]
  summary: {
    overall_impression: string
    strengths: string[]
    concerns: string[]
    evidence: string[]
    status: 'draft' | 'approved'
    method: string
    approved_at: string | null
    flags: string | null
    edit_count: number
  } | null
  ai_enabled: boolean
}

/** Wrap each phrase found in the text so hovering one lights up its twin in the other column. */
function marked(text: string, phrases: string[], lit: number | null, setLit: (i: number | null) => void): ReactNode {
  const hits: { start: number; end: number; k: number }[] = []
  const lower = text.toLowerCase()
  phrases.forEach((p, k) => {
    if (p.length < 4) return
    const at = lower.indexOf(p.toLowerCase())
    if (at >= 0 && !hits.some(h => at < h.end && at + p.length > h.start)) hits.push({ start: at, end: at + p.length, k })
  })
  if (!hits.length) return text
  hits.sort((a, b) => a.start - b.start)
  const out: ReactNode[] = []
  let pos = 0
  for (const h of hits) {
    out.push(text.slice(pos, h.start))
    out.push(
      <span key={`${h.k}-${h.start}`} className={`hl${lit === h.k ? ' lit' : ''}`} onMouseEnter={() => setLit(h.k)} onMouseLeave={() => setLit(null)}>
        {text.slice(h.start, h.end)}
      </span>,
    )
    pos = h.end
  }
  out.push(text.slice(pos))
  return out
}

/** Screen 21: the interviewer checks the AI summary against their notes, then approves it. */
export default function Summary() {
  const { id = '' } = useParams()
  const toast = useToast()
  const { data, setData, error, reload } = useLoad<SummaryData>(`/interviews/${id}/summary`)
  const [busy, setBusy] = useState<'write' | 'approve' | null>(null)
  const [lit, setLit] = useState<number | null>(null)
  const started = useRef(false)
  // INT-03: the interviewer's own changes, one point per line.
  const [form, setForm] = useState<{ overall: string; strengths: string; concerns: string; evidence: string } | null>(null)
  const [saving, setSaving] = useState(false)

  const write = async () => {
    setBusy('write')
    try {
      const [r] = await Promise.all([api.post<SummaryData>(`/interviews/${id}/summary/generate`), new Promise(res => setTimeout(res, 700))])
      setData(r.data)
    } catch (e) {
      toast(errorMessage(e), true)
    } finally {
      setBusy(null)
    }
  }

  // Scores sent but no summary yet: write one straight away.
  useEffect(() => {
    if (data && data.submitted && !data.summary && !started.current) {
      started.current = true
      void write()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data])

  if (error) return <PageError message={error} onRetry={reload} />
  if (!data) return <PageLoading />

  const name = data.candidate.name ?? data.candidate.code

  if (!data.submitted) {
    return (
      <>
        <Hd back={{ label: 'Score sheet', to: `/interviews/${id}/scorecard` }} title="Check the summary" ds={`Save your scores for ${name} first. The summary is written from your scores and notes.`} />
        <div>
          <Btn kind="p" icon="edit" to={`/interviews/${id}/scorecard`}>
            Open the score sheet
          </Btn>
        </div>
      </>
    )
  }

  const s = data.summary
  const approved = s?.status === 'approved'
  const total = data.scores.reduce((sum, x) => sum + x.score, 0)
  const max = data.max_total ?? data.scores.length * 5
  // Only phrases that appear in the notes are linked across the two columns.
  const notesText = data.notes.map(n => n.note.toLowerCase()).join(' ')
  const phrases = (s?.evidence ?? []).filter(p => notesText.includes(p.toLowerCase()))
  const recipients = data.hiring_managers?.length ? `HR and ${data.hiring_managers.join(' and ')}` : 'HR and the hiring manager'

  const approve = async () => {
    setBusy('approve')
    try {
      await api.post(`/interviews/${id}/summary/approve`)
      setData({ ...data, summary: s ? { ...s, status: 'approved', approved_at: new Date().toISOString() } : s })
      toast(`Shared with ${recipients}. Scores are now locked.`)
    } catch (e) {
      toast(errorMessage(e), true)
    } finally {
      setBusy(null)
    }
  }

  const startEdit = () => {
    if (s) setForm({ overall: s.overall_impression, strengths: s.strengths.join('\n'), concerns: s.concerns.join('\n'), evidence: s.evidence.join('\n') })
  }

  const save = async () => {
    if (!form) return
    setSaving(true)
    const lines = (text: string) => text.split('\n').map(l => l.trim()).filter(Boolean)
    try {
      const r = await api.put<SummaryData>(`/interviews/${id}/summary`, {
        overall_impression: form.overall,
        strengths: lines(form.strengths),
        concerns: lines(form.concerns),
        evidence: lines(form.evidence),
      })
      setData(r.data)
      setForm(null)
      toast('Changes saved')
    } catch (e) {
      toast(errorMessage(e), true)
    } finally {
      setSaving(false)
    }
  }

  const field = (key: 'overall' | 'strengths' | 'concerns' | 'evidence', label: string) => (
    <Field label={label}>
      <TextArea value={form?.[key] ?? ''} onChange={v => setForm(f => (f ? { ...f, [key]: v } : f))} ariaLabel={label} height={key === 'overall' ? 84 : 96} />
    </Field>
  )

  const section = (title: string, text: string) => (
    <div className="in fadein" style={{ display: 'block', padding: '12px 15px' }}>
      <b>{title}</b>
      <div style={{ marginTop: 3, color: '#fff' }}>{text ? marked(text, phrases, lit, setLit) : <span className="t3">Nothing noted</span>}</div>
    </div>
  )

  return (
    <>
      <Hd
        back={{ label: 'Score sheet', to: `/interviews/${id}/scorecard` }}
        title="Check the summary"
        ds={approved ? `Approved and shared with ${recipients}.` : `Optional. ${s?.method === 'ai' ? 'AI wrote this from your notes' : 'HireLens wrote this from your scores and notes'} on ${name}. The summary is shared only if you approve it.`}
      >
        {approved ? (
          <Chip tone="g" icon="checkCircle">
            Approved and shared
          </Chip>
        ) : form ? (
          <>
            <Btn disabled={saving} onClick={() => setForm(null)}>
              Cancel
            </Btn>
            <Btn kind="p" icon="check" busy={saving} busyLabel="Saving" onClick={() => void save()}>
              Save changes
            </Btn>
          </>
        ) : (
          <>
            <Btn icon="pencil" disabled={!s || busy !== null} why="Wait for the summary to be written" onClick={startEdit}>
              Edit
            </Btn>
            <Btn icon="refresh" busy={busy === 'write'} busyLabel="Writing…" disabled={busy === 'approve' || !!s?.edit_count} why="This replaces your edits, so it is off once you have edited" onClick={() => void write()}>
              Write again
            </Btn>
            <Btn kind="p" icon="check" busy={busy === 'approve'} disabled={!s || busy === 'write'} why="Wait for the summary to be written" onClick={() => void approve()}>
              Approve and share
            </Btn>
          </>
        )}
      </Hd>

      <div className="gr" style={{ gridTemplateColumns: '300px 1fr' }}>
        <div className="col" style={{ gap: 13 }}>
          <Panel title="Your scores" right={<b>{total} of {max}</b>} bodyStyle={{ gap: 1 }}>
            {data.scores.map(x => (
              <div key={x.criterion} className="kv">
                {x.criterion}
                <b>{x.score}</b>
              </div>
            ))}
            <div className="row sub">
              <Ic n="lock" />
              The AI cannot change these
            </div>
          </Panel>
          <Panel title="Your notes">
            <div style={{ lineHeight: 1.6, color: '#fff', fontSize: 13.5 }}>
              {!data.notes.some(n => n.note) && <span className="t3">No notes written</span>}
              {data.notes.filter(n => n.note).map((n, i) => (
                <Fragment key={n.criterion}>
                  {i > 0 && (
                    <>
                      <br />
                      <br />
                    </>
                  )}
                  {marked(n.note, phrases, lit, setLit)}
                </Fragment>
              ))}
            </div>
          </Panel>
        </div>

        <Panel
          title={`Summary for ${recipients}`}
          right={
            s?.method === 'ai' ? (
              <Tag tone="v" icon="sparkle">
                AI draft
              </Tag>
            ) : (
              <span className="tag" title="Put together from your scores and notes by fixed rules, not AI">
                Draft from your scores
              </span>
            )
          }
          bodyStyle={{ gap: 11 }}
        >
          {s?.flags && !approved && (
            <Note tone="a" icon="warning">
              Please review before sharing. This mentions personal characteristics: {s.flags}. Edit it out.
            </Note>
          )}
          {form ? (
            <>
              {field('overall', 'Overall impression')}
              {field('strengths', 'Strengths, one per line')}
              {field('concerns', 'Concerns, one per line')}
              {field('evidence', 'Evidence, one per line')}
            </>
          ) : busy === 'write' || !s ? (
            <>
              {[0, 1, 2, 3].map(i => (
                <div key={i} className="in" style={{ display: 'block', padding: '12px 15px' }}>
                  <Shimmer lines={2} />
                </div>
              ))}
            </>
          ) : (
            <>
              {section('Overall impression', s.overall_impression)}
              {section('Strengths', s.strengths.join(' '))}
              {section('Concerns', s.concerns.join(' '))}
              {section('Evidence', s.evidence.join(', '))}
            </>
          )}
          <Note tone="v" icon="info">
            The AI only rewrites what you wrote. It never adds opinions, changes scores or suggests hire or reject.
          </Note>
        </Panel>
      </div>
    </>
  )
}
