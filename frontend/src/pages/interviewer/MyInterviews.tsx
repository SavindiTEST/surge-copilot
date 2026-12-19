import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../../lib/auth'
import { greeting } from '../../lib/greeting'
import { useLoad } from '../../ui'
import { Av, Bl, Btn, Chip, Hd, Ic, PageError, PageLoading, Panel, Tile } from '../../ui/kit'

export interface InterviewRow {
  application_id: string
  code: string
  name: string | null
  initials: string | null
  revealed: boolean
  minutes: number
  shortlisted_by: string | null
  meeting_url: string
  question_count: number
  position: { id: string; title: string; reference: string | null } | null
  stage: string
  stage_label: string
  interview_at: string | null
  pack: { status: 'shared' | 'draft'; method: string; updated_at: string } | null
  scorecard: { status: 'submitted' | 'draft' | 'not_started'; at: string | null; average: number | null }
  summary: { status: string; at: string } | null
  can_score: boolean
}

type View = 'all' | 'packs' | 'scorecards' | 'summaries'

const time = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' })

function dayLabel(iso: string, now: number) {
  const d = new Date(iso)
  const today = new Date(now)
  if (d.toDateString() === today.toDateString()) return 'Today'
  const tomorrow = new Date(now + 86400000)
  if (d.toDateString() === tomorrow.toDateString()) return 'Tomorrow'
  return d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric' })
}

function untilText(iso: string, now: number) {
  const mins = Math.round((Date.parse(iso) - now) / 60000)
  if (mins <= 0) return 'Now'
  if (mins < 60) return `Next, in ${mins} minute${mins === 1 ? '' : 's'}`
  const hours = Math.round(mins / 60)
  if (hours < 24) return `Next, in ${hours} hour${hours === 1 ? '' : 's'}`
  const days = Math.round(hours / 24)
  return `Next, in ${days} day${days === 1 ? '' : 's'}`
}

/** Screen 18: the interviewer's start page. */
export default function MyInterviews({ view = 'all' }: { view?: View }) {
  const navigate = useNavigate()
  const { user } = useAuth()
  const { data, error, reload } = useLoad<InterviewRow[]>('/interviews/mine')
  const [now, setNow] = useState(() => Date.now())

  // Keep the countdown live.
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 30000)
    return () => window.clearInterval(t)
  }, [])

  if (error) return <PageError message={error} onRetry={reload} />
  if (!data) return <PageLoading />

  if (view !== 'all') return <ListView view={view} rows={data} now={now} />

  // An interview stays "next" until 45 minutes after it starts.
  const upcoming = data
    .filter(r => r.interview_at && Date.parse(r.interview_at) + r.minutes * 60000 > now && r.scorecard.status !== 'submitted')
    .sort((a, b) => Date.parse(a.interview_at!) - Date.parse(b.interview_at!))
  const next = upcoming[0]
  const comingUp = upcoming.slice(1)
  const toFinish = data.filter(
    r =>
      (r.can_score && r.scorecard.status !== 'submitted' && r.interview_at && Date.parse(r.interview_at) + r.minutes * 60000 <= now),
  )
  const dueToday = toFinish.filter(r => r.interview_at && new Date(r.interview_at).toDateString() === new Date(now).toDateString()).length || toFinish.length
  const month = new Date(now)
  const approved = data.filter(r => {
    if (r.summary?.status !== 'approved') return false
    const d = new Date(r.summary.at)
    return d.getMonth() === month.getMonth() && d.getFullYear() === month.getFullYear()
  }).length

  return (
    <>
      <Hd title={greeting(user?.full_name)} ds={`Your interviews for ${new Date(now).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })}.`} />

      {next ? (
        <div
          className="kpi"
          style={{ alignItems: 'center', padding: '20px 22px', gap: 18, background: 'linear-gradient(180deg,#47161b,#321014)', borderColor: '#8f3239', flexDirection: 'row', display: 'flex' }}
        >
          {next.revealed && next.name ? <Av name={next.name} initials={next.initials ?? undefined} size={54} /> : <Bl size={54} />}
          <div className="grow">
            <span className="chip r pulse">
              <Ic n="timer" />
              {untilText(next.interview_at!, now)}
            </span>
            <div style={{ fontSize: 22, fontWeight: 700, margin: '5px 0 1px' }}>
              {next.revealed && next.name ? next.name : next.code}, {time(next.interview_at!)}
            </div>
            <div className="s13 t2">
              {next.position?.title ?? 'Position'} · {next.minutes} minute video call
              {next.shortlisted_by ? ` · shortlisted by ${next.shortlisted_by}` : ''}
            </div>
          </div>
          <Btn icon="video" onClick={() => window.open(next.meeting_url, '_blank', 'noopener')}>
            Join call
          </Btn>
          <Btn kind="p" arrow onClick={() => navigate(`/interviews/${next.application_id}/pack`)}>
            Open question pack
          </Btn>
        </div>
      ) : (
        <div className="kpi" style={{ alignItems: 'center', padding: '20px 22px', gap: 18, flexDirection: 'row', display: 'flex' }}>
          <Tile icon="calendar" />
          <div className="grow">
            <div style={{ fontSize: 18, fontWeight: 700 }}>No interviews booked</div>
            <div className="s13 t2">HR books interviews with you once candidates are shortlisted.</div>
          </div>
        </div>
      )}

      <div className="gr" style={{ gridTemplateColumns: '1fr 1fr' }}>
        <Panel title="Coming up">
          {comingUp.length === 0 && <div className="sub">Nothing else booked yet.</div>}
          {comingUp.map((r, i) => (
            <div
              key={r.application_id}
              className="in c fadein"
              style={{ padding: '12px 14px', gap: 15, animationDelay: `${i * 70}ms` }}
              onClick={() => navigate(`/interviews/${r.application_id}/pack`)}
            >
              <div style={{ width: 52 }}>
                <b>{time(r.interview_at!)}</b>
                <div className="sub">{dayLabel(r.interview_at!, now)}</div>
              </div>
              {r.revealed && r.name ? <Av name={r.name} initials={r.initials ?? undefined} size={32} /> : <Bl size={32} />}
              <div className="grow">
                <b>{r.revealed && r.name ? r.name : r.code}</b>
                <div style={{ marginTop: 3 }}>
                  {r.pack ? (
                    <Chip tone="g" icon="checkCircle">
                      {r.question_count} questions ready
                    </Chip>
                  ) : (
                    <Chip tone="b" icon="info">
                      Pack is being written
                    </Chip>
                  )}
                </div>
              </div>
              <Ic n="chevronRight" className="t3" />
            </div>
          ))}
          <div className="sub">Names appear one hour before each interview.</div>
        </Panel>

        <Panel
          title="Feedback to finish"
          right={
            toFinish.length > 0 ? (
              <Chip tone="a" icon="alertCircle">
                {dueToday} due today
              </Chip>
            ) : undefined
          }
        >
          {toFinish.map(r => {
            return (
              <div key={r.application_id} className="in" style={{ padding: '13px 14px' }}>
                {r.revealed && r.name ? <Av name={r.name} initials={r.initials ?? undefined} size={34} /> : <Bl size={34} />}
                <div className="grow">
                  <div className="ttl">{r.revealed && r.name ? r.name : r.code}</div>
                  <div className="sub">
                    {r.scorecard.status === 'draft' ? 'Score sheet started, not saved yet.' : 'Interview done. Score sheet not started.'}
                  </div>
                </div>
                <Btn sm onClick={() => navigate(`/interviews/${r.application_id}/scorecard`)}>
                  Finish
                </Btn>
              </div>
            )
          })}
          <div className="in" style={{ padding: '13px 14px' }}>
            <Tile tone="g" icon="check" style={{ width: 34, height: 34 }} />
            <div className="grow">
              <div className="ttl">
                {approved} approved this month
              </div>
              <div className="sub">Usually sent within 3 hours</div>
            </div>
          </div>
        </Panel>
      </div>
    </>
  )
}

const VIEW_TEXT: Record<Exclude<View, 'all'>, { title: string; ds: string; empty: string }> = {
  packs: { title: 'Question packs', ds: 'One pack per candidate: questions aimed at CV gaps, plus the shared core.', empty: 'No candidates are booked with you yet.' },
  scorecards: { title: 'Score sheets', ds: 'Score each interview against the same scale. A summary is optional.', empty: 'Nothing to score yet.' },
  summaries: { title: 'AI summaries', ds: 'Optional. A summary you approve goes to the hiring manager with your scores.', empty: 'No summaries yet.' },
}

/** Question packs and score sheets: one row per candidate. */
function ListView({ view, rows, now }: { view: Exclude<View, 'all'>; rows: InterviewRow[]; now: number }) {
  const navigate = useNavigate()
  const text = VIEW_TEXT[view]
  const list = (view === 'packs' ? rows : rows.filter(r => r.can_score || r.scorecard.status === 'submitted')).sort(
    (a, b) => (a.interview_at ?? '9999').localeCompare(b.interview_at ?? '9999'),
  )

  const open = (r: InterviewRow) => {
    if (view === 'packs') return navigate(`/interviews/${r.application_id}/pack`)
    // Opening the summary page writes one, so only go there if there is one or it was asked for.
    if (r.scorecard.status === 'submitted' && (view === 'summaries' || r.summary)) return navigate(`/interviews/${r.application_id}/summary`)
    navigate(`/interviews/${r.application_id}/scorecard`)
  }

  return (
    <>
      <Hd title={text.title} ds={text.ds} />
      <Panel>
        {list.length === 0 && <div className="sub">{text.empty}</div>}
        {list.map((r, i) => (
          <div key={r.application_id} className="in c fadein" style={{ padding: '12px 14px', gap: 15, animationDelay: `${i * 50}ms` }} onClick={() => open(r)}>
            <div style={{ width: 64 }}>
              <b>{r.interview_at ? time(r.interview_at) : '—'}</b>
              <div className="sub">{r.interview_at ? dayLabel(r.interview_at, now) : 'Not booked'}</div>
            </div>
            {r.revealed && r.name ? <Av name={r.name} initials={r.initials ?? undefined} size={32} /> : <Bl size={32} />}
            <div className="grow">
              <b>{r.revealed && r.name ? r.name : r.code}</b>
              <div className="sub">{r.position?.title ?? 'Position'}</div>
            </div>
            {view === 'packs' ? (
              r.pack ? (
                <Chip tone="g" icon="checkCircle">
                  {r.question_count} questions ready
                </Chip>
              ) : (
                <Chip tone="b" icon="info">
                  Pack not written yet
                </Chip>
              )
            ) : r.scorecard.status === 'submitted' ? (
              <Chip tone="g" icon="checkCircle">
                {r.summary?.status === 'approved' ? 'Summary shared' : r.summary ? 'Scores saved · summary draft' : 'Scores saved'}
              </Chip>
            ) : r.scorecard.status === 'draft' ? (
              <Chip tone="a" icon="edit">
                Draft
              </Chip>
            ) : (
              <Chip tone="n" icon="minusCircle">
                Not started
              </Chip>
            )}
            <Ic n="chevronRight" />
          </div>
        ))}
      </Panel>
    </>
  )
}
