import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { useParams } from 'react-router-dom'
import api, { errorMessage } from '../../api'
import { useLoad, useToast } from '../../ui'
import { Av, Bl, Btn, Chip, Dialog, Hd, Ic, Note, PageError, PageLoading, Panel, Tag } from '../../ui/kit'

interface Question {
  id: string
  type: 'gap' | 'custom'
  kind: 'missing' | 'partial' | 'years' | 'verify' | 'general' | 'custom'
  skill: string | null
  ai: boolean
  edited: boolean
  hint: string | null
  title: string
  gap_label: string | null
  question: string
  minutes: number
  follow_ups: string[]
}

export interface Pack {
  application_id: string
  candidate: { code: string; name: string | null; initials: string; interview_at: string | null; score: number | null; stage: string; stage_label: string }
  position: { id: string; title: string; reference: string | null }
  gaps: { key: string; label: string; kind: string; detail: string; skill?: string }[]
  pack: { id: string; status: 'shared' | 'draft'; method: string; outdated: boolean; updated_at: string } | null
  questions: Question[]
  core: { id: string; question: string; minutes: number }[]
  timing: { planned: number; used: number }
  question_count: { min: number; max: number; default: number; more_max: number; pack_max: number }
  can_edit: boolean
  ai_enabled: boolean
}

const SCORING_STAGES = ['interview', 'manager_review', 'offer']

function when(iso: string | null) {
  if (!iso) return 'interview not booked yet'
  const d = new Date(iso)
  const t = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' })
  const today = new Date()
  if (d.toDateString() === today.toDateString()) return `today at ${t}`
  if (d.toDateString() === new Date(Date.now() + 86400000).toDateString()) return `tomorrow at ${t}`
  return `${d.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })} at ${t}`
}

/** A short topic tag for a core question. */
function coreTopic(text: string) {
  if (/disagree|teammate|team|conflict/i.test(text)) return 'Teamwork'
  if (/bug|problem|debug|not seen before/i.test(text)) return 'Problem solving'
  if (/proud|project|own/i.test(text)) return 'Ownership'
  if (/learn/i.test(text)) return 'Learning'
  return 'Core'
}

function StatusChip({ kind }: { kind: Question['kind'] }) {
  if (kind === 'missing') return <Chip tone="r" icon="xCircle">Not found in CV</Chip>
  if (kind === 'partial' || kind === 'years') return <Chip tone="a" icon="alertCircle">Some evidence</Chip>
  if (kind === 'verify') return <Chip tone="g" icon="checkCircle">Shown in CV</Chip>
  return null
}

/** Screen 19: questions aimed at this candidate's CV gaps, plus the shared core. */
export default function QuestionPack() {
  const { id = '' } = useParams()
  const { data, setData, error, reload } = useLoad<Pack>(`/interviews/${id}/pack`)
  const toast = useToast()
  const [editing, setEditing] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [count, setCount] = useState(5)
  const [confirmRegen, setConfirmRegen] = useState(false)
  const started = useRef(false)

  // A pack is written the first time it is opened.
  useEffect(() => {
    if (!data || data.pack || !data.can_edit || started.current) return
    started.current = true
    setBusy('first')
    api
      .post<Pack>(`/interviews/${id}/pack/generate`, {})
      .then(r => setData(r.data))
      .catch(e => toast(errorMessage(e), true))
      .finally(() => setBusy(null))
  }, [data, id, setData, toast])

  if (error) return <PageError message={error} onRetry={reload} />
  if (!data) return <PageLoading />

  const name = data.candidate.name ?? data.candidate.code
  const gapQs = data.questions.filter(q => q.type === 'gap')
  const ownQs = data.questions.filter(q => q.type === 'custom')
  const total = data.questions.length + data.core.length
  const limits = data.question_count
  const moreMax = limits.more_max
  const chosen = Math.max(1, Math.min(count, Math.max(1, moreMax)))

  const run = async (key: string, call: () => Promise<{ data: Pack }>, ok?: string) => {
    setBusy(key)
    try {
      const r = await call()
      setData(r.data)
      if (ok) toast(ok)
      return true
    } catch (e) {
      toast(errorMessage(e), true)
      return false
    } finally {
      setBusy(null)
    }
  }

  const save = (q: Question, text: string) => {
    setEditing(null)
    if (text.trim() === q.question.trim()) return
    void run(`save-${q.id}`, () => api.patch<Pack>(`/interviews/questions/${q.id}`, { question: text }), 'Question saved')
  }

  const remove = async (q: Question) => {
    const before = data
    setData({ ...data, questions: data.questions.filter(x => x.id !== q.id) })
    try {
      const r = await api.delete<Pack>(`/interviews/questions/${q.id}`)
      setData(r.data)
      toast('Question removed')
    } catch (e) {
      setData(before)
      toast(errorMessage(e), true)
    }
  }

  const generate = (mode: 'more' | 'replace', n: number) =>
    run(
      mode,
      () => api.post<Pack>(`/interviews/${id}/pack/generate`, { count: n, mode }),
      mode === 'more' ? `${n} more question${n === 1 ? '' : 's'} added` : `${n} new question${n === 1 ? '' : 's'} written`,
    )

  const aiNumbers = gapQs.map((q, i) => (q.ai && !q.edited ? i + 1 : 0)).filter(Boolean)
  const met = data.gaps.filter(g => g.kind === 'verify').map(g => g.skill || g.label)
  const partly = data.gaps.filter(g => g.kind === 'partial' || g.kind === 'years').map(g => g.skill || g.label)
  const missing = data.gaps.filter(g => g.kind === 'missing').map(g => g.skill || g.label)
  const canScore = SCORING_STAGES.includes(data.candidate.stage)

  const card = (q: Question, number: number) => {
    const isEditing = editing === q.id
    return (
      <div key={q.id} className="panel" style={{ padding: '13px 17px' }}>
        <div className="row" style={{ gap: 9 }}>
          <span className="t3 s13">{number}</span>
          <span className="tag">{q.type === 'custom' ? 'Your question' : q.skill || q.title}</span>
          {q.type === 'gap' && <StatusChip kind={q.kind} />}
          <span className="sp" />
          {q.type === 'gap' &&
            (q.edited ? (
              <span className="tag">Edited</span>
            ) : q.ai ? (
              <Tag tone="v" icon="sparkle">
                AI draft
              </Tag>
            ) : (
              <span className="tag" title="Written from a template because AI is not switched on">
                Template
              </span>
            ))}
          {data.can_edit && (
            <span className="noprint row" style={{ gap: 2 }}>
              <span className="pen" role="button" tabIndex={0} title="Edit" aria-label="Edit question" onClick={() => setEditing(isEditing ? null : q.id)}>
                <Ic n="pencil" />
              </span>
              {q.type === 'gap' && (
                <span
                  className="pen"
                  role="button"
                  tabIndex={0}
                  title="Write a different question for this gap"
                  aria-label="Regenerate this question"
                  onClick={() => busy || run(`swap-${q.id}`, () => api.post<Pack>(`/interviews/questions/${q.id}/swap`), 'New question written')}
                >
                  <Ic n={busy === `swap-${q.id}` ? 'spinner' : 'refresh'} className={busy === `swap-${q.id}` ? 'spin' : undefined} />
                </span>
              )}
              <span className="pen" role="button" tabIndex={0} title="Remove" aria-label="Remove question" onClick={() => void remove(q)}>
                <Ic n="bin" />
              </span>
            </span>
          )}
        </div>
        {isEditing ? (
          <EditBox initial={q.question} onSave={text => save(q, text)} onCancel={() => setEditing(null)} />
        ) : (
          <div style={{ fontWeight: 600, fontSize: 15, marginTop: 8 }}>{q.question}</div>
        )}
        {q.hint && <div className="sub">{q.hint}</div>}
      </div>
    )
  }

  return (
    <>
      <Hd
        lead={
          <span style={{ alignSelf: 'center', marginTop: 16 }}>
            {data.candidate.name ? <Av name={data.candidate.name} initials={data.candidate.initials} size={44} /> : <Bl size={44} />}
          </span>
        }
        back={{ label: 'My interviews', to: '/interviews' }}
        title={`Questions for ${name}`}
        ds={`${data.position.title}, ${when(data.candidate.interview_at)}`}
      >
        <Btn icon="print" onClick={() => window.print()}>
          Print
        </Btn>
        <Btn kind="p" icon="edit" to={`/interviews/${id}/scorecard`} disabled={!canScore} why="Scoring opens once the interview is booked">
          Start scoring
        </Btn>
      </Hd>

      {data.pack?.outdated && (
        <Note tone="a" icon="warning">
          <b>This pack was built on an older version of the skills list.</b> Write new questions so every candidate is assessed on the current list.
        </Note>
      )}

      <div className="gr" style={{ gridTemplateColumns: '1fr 292px' }}>
        <div className="col" style={{ gap: 11 }}>
          <div className="s13" style={{ color: '#ff9298', fontWeight: 600 }}>
            Aimed at gaps in this CV
          </div>
          {(busy === 'first' || busy === 'replace') && (
            <div className="panel" style={{ padding: '13px 17px' }}>
              <div className="row s13 t2" style={{ gap: 8 }}>
                <Ic n="spinner" className="spin" />
                Writing questions from the CV gaps…
              </div>
            </div>
          )}
          {busy !== 'replace' && gapQs.map((q, i) => card(q, i + 1))}
          {!busy && gapQs.length === 0 && (
            <div className="panel sub" style={{ padding: '13px 17px' }}>
              {data.can_edit ? 'No gap questions yet. Generate some on the right.' : 'The interviewer has not written this pack yet.'}
            </div>
          )}
          {busy === 'more' && (
            <div className="panel" style={{ padding: '13px 17px' }}>
              <div className="row s13 t2" style={{ gap: 8 }}>
                <Ic n="spinner" className="spin" />
                Writing {chosen} more…
              </div>
            </div>
          )}

          <div className="s13" style={{ color: '#ff9298', fontWeight: 600, marginTop: 5 }}>
            Shared core, asked to everyone
          </div>
          {data.core.map((c, i) => (
            <div key={c.id} className="panel" style={{ padding: '13px 17px' }}>
              <div className="row" style={{ gap: 9 }}>
                <span className="t3 s13">{gapQs.length + i + 1}</span>
                <span className="tag">{coreTopic(c.question)}</span>
                <Tag tone="b" icon="lock">
                  Core
                </Tag>
                <span className="sp" />
              </div>
              <div style={{ fontWeight: 600, fontSize: 15, marginTop: 8 }}>{c.question}</div>
            </div>
          ))}

          {ownQs.map((q, i) => card(q, gapQs.length + data.core.length + i + 1))}

          {adding && (
            <div className="panel" style={{ padding: '13px 17px' }}>
              <div className="row" style={{ gap: 9 }}>
                <span className="t3 s13">{total + 1}</span>
                <span className="tag">Your question</span>
              </div>
              <EditBox
                initial=""
                placeholder="Type your question. Ask about skills and experience only."
                onCancel={() => setAdding(false)}
                onSave={async text => {
                  if (text.trim().length < 10) {
                    toast('Write a question of at least 10 characters', true)
                    return
                  }
                  const ok = await run('add', () => api.post<Pack>(`/interviews/${id}/pack/questions`, { question: text, title: 'Your question' }), 'Question added')
                  if (ok) setAdding(false)
                }}
              />
            </div>
          )}

          {data.can_edit && !adding && (
            <div
              className="dash noprint"
              style={{ height: 42 }}
              role="button"
              tabIndex={0}
              onClick={() => (data.pack ? setAdding(true) : toast('The pack is still being written', true))}
              onKeyDown={e => e.key === 'Enter' && setAdding(true)}
            >
              <Ic n="plus" className="float" />
              Add my own question
            </div>
          )}
        </div>

        <div className="col" style={{ gap: 13 }}>
          <Panel title="Where the gaps are">
            <div style={{ padding: '4px 0' }}>
              <Chip tone="g" icon="checkCircle">
                Met
              </Chip>
              <div className="sub" style={{ margin: '5px 0 0 3px' }}>
                {met.length ? met.join(', ') : 'None confirmed yet'}
              </div>
            </div>
            <div style={{ padding: '4px 0' }}>
              <Chip tone="a" icon="alertCircle">
                Partly met
              </Chip>
              <div className="sub" style={{ margin: '5px 0 0 3px' }}>
                {partly.length ? partly.join(', ') : 'None'}
              </div>
            </div>
            <div style={{ padding: '4px 0' }}>
              <Chip tone="n" icon="minusCircle">
                Not found
              </Chip>
              <div className="sub" style={{ margin: '5px 0 0 3px' }}>
                {missing.length ? missing.join(', ') : 'None'}
              </div>
            </div>
          </Panel>

          {data.can_edit && data.pack && (
            <Panel title="More questions" className="noprint">
              <div className="sub" style={{ marginBottom: 10 }}>
                Add as many as you need. New ones come from different angles and never repeat a question already in the pack.
              </div>
              <div className="row" style={{ gap: 10, marginBottom: 12 }}>
                <Btn sm disabled={chosen <= 1} onClick={() => setCount(Math.max(1, chosen - 1))} title="Fewer">
                  −
                </Btn>
                <b style={{ fontSize: 18, minWidth: 26, textAlign: 'center' }} aria-live="polite">
                  {chosen}
                </b>
                <Btn sm disabled={chosen >= Math.max(1, moreMax)} onClick={() => setCount(chosen + 1)} title="More">
                  +
                </Btn>
                <span className="s13 t2">question{chosen === 1 ? '' : 's'}</span>
              </div>
              <div className="col" style={{ gap: 8 }}>
                <Btn
                  kind="p"
                  icon="sparkle"
                  full
                  busy={busy === 'more'}
                  busyLabel="Writing…"
                  disabled={moreMax < 1 || !!busy}
                  why={`A pack holds up to ${limits.pack_max} questions. Remove some first.`}
                  onClick={() => void generate('more', chosen)}
                >
                  Generate {chosen} more
                </Btn>
                <Btn icon="refresh" full disabled={!!busy || gapQs.length === 0} onClick={() => setConfirmRegen(true)}>
                  Regenerate all gap questions
                </Btn>
              </div>
              <div className="sub" style={{ marginTop: 9 }}>
                {data.questions.length + data.core.length} questions in this pack · about {data.timing.used} of {data.timing.planned} minutes
              </div>
            </Panel>
          )}

          <Note tone="v" icon="sparkle">
            {aiNumbers.length
              ? `AI wrote question${aiNumbers.length === 1 ? '' : 's'} ${listNumbers(aiNumbers)} from the CV gaps. Edit anything before you start. Core questions stay the same for every candidate.`
              : gapQs.length
                ? `${gapQs.length > 1 ? `Questions 1–${gapQs.length} were` : 'Question 1 was'} drafted from the CV gaps${data.ai_enabled ? '' : ' using templates, because AI is not switched on'}. Edit anything before you start. Core questions stay the same for every candidate.`
                : 'Gap questions are written from what is missing or weak in the CV. Core questions stay the same for every candidate.'}
          </Note>
        </div>
      </div>

      {confirmRegen && (
        <Dialog
          icon="refresh"
          tone="a"
          title={`Regenerate ${gapQs.length} gap question${gapQs.length === 1 ? '' : 's'}?`}
          sub="Your own questions and the core questions are kept."
          onClose={() => setConfirmRegen(false)}
          footer={
            <>
              <span className="sp" />
              <Btn kind="g" onClick={() => setConfirmRegen(false)}>
                Cancel
              </Btn>
              <Btn
                kind="p"
                icon="refresh"
                onClick={() => {
                  setConfirmRegen(false)
                  void generate('replace', Math.min(limits.max, gapQs.length))
                }}
              >
                Regenerate
              </Btn>
            </>
          }
        >
          <div className="s13 t2">Every gap question, and any edits you made to them, is replaced with a new set of the same size.</div>
        </Dialog>
      )}
    </>
  )
}

function listNumbers(n: number[]) {
  if (n.length === 1) return String(n[0])
  if (n.length > 3 && n[n.length - 1] - n[0] === n.length - 1) return `${n[0]}–${n[n.length - 1]}`
  return `${n.slice(0, -1).join(', ')} and ${n[n.length - 1]}`
}

/** The editable box with a red focus ring. Enter saves, Escape cancels. */
function EditBox({ initial, onSave, onCancel, placeholder }: { initial: string; onSave: (text: string) => void; onCancel: () => void; placeholder?: string }) {
  const [text, setText] = useState(initial)
  const ref = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    ref.current?.focus()
    ref.current?.setSelectionRange(text.length, text.length)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Escape') onCancel()
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      onSave(text)
    }
  }
  return (
    <div style={{ marginTop: 8 }}>
      <textarea ref={ref} className="qedit" rows={2} value={text} placeholder={placeholder} onChange={e => setText(e.target.value)} onKeyDown={onKey} />
      <div className="row" style={{ gap: 8, marginTop: 7 }}>
        <span className="sub">Enter to save, Esc to cancel</span>
        <span className="sp" />
        <Btn sm kind="g" onClick={onCancel}>
          Cancel
        </Btn>
        <Btn sm kind="p" onClick={() => onSave(text)}>
          Save
        </Btn>
      </div>
    </div>
  )
}
