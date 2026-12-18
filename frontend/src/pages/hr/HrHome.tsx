import { useNavigate } from 'react-router-dom'
import { useLoad } from '../../ui'
import { Bar, Bl, Btn, Chip, Ic, Kpi, PageError, PageLoading, Panel, type IconName } from '../../ui/kit'

interface Action {
  key: string
  title: string
  detail: string
  priority: 'high' | 'normal'
  link: string
  count: number
}

interface HomeData {
  user: { first_name: string }
  design: {
    kpis: {
      open_positions: number
      drafts: number
      cvs_ranked: number
      unreadable: number
      consent_pending: number
      avg_time_to_hire: number | null
      faster_by: number | null
      compared_with: string
    }
    main: { id: string; title: string; status: string; funnel: { label: string; count: number }[] } | null
    next_interviews: { application_id: string; at: string; code: string; name: string | null; interviewer: string }[]
  }
  actions: Action[]
}

const LOOK: Record<string, { tone: string; icon: IconName; button: string }> = {
  flagged: { tone: 'red', icon: 'shieldAlert', button: 'Review' },
  notice: { tone: 'a', icon: 'hourglass', button: 'Confirm' },
  skills: { tone: 'b', icon: 'checklist', button: 'Open list' },
  messages: { tone: 'v', icon: 'mail', button: 'Read drafts' },
  attention: { tone: 'red', icon: 'alertCircle', button: 'Fix' },
  rescore: { tone: 'a', icon: 'refresh', button: 'Re-score' },
  stalled: { tone: 'b', icon: 'board', button: 'Open' },
}

const NUMBER_WORDS = ['Nothing', 'One thing', 'Two things', 'Three things', 'Four things', 'Five things', 'Six things', 'Seven things', 'Eight things', 'Nine things']

function greeting() {
  const h = new Date().getHours()
  return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'
}

const time = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })

/** Screen 2. One start page for HR that says what needs attention first. */
export default function HrHome() {
  const navigate = useNavigate()
  const { data, error, loading, reload } = useLoad<HomeData>('/home')

  if (loading && !data) return <PageLoading />
  if (error || !data) return <PageError message={error ?? 'Unable to load your home page'} onRetry={reload} />

  const { kpis, main, next_interviews } = data.design
  const n = data.actions.length
  const urgent = data.actions[0]
  const summary =
    n === 0
      ? 'Nothing needs you today.'
      : `${NUMBER_WORDS[n] ?? `${n} things`} need${n === 1 ? 's' : ''} you today.${urgent?.key === 'flagged' ? ' The hidden-text check is the most urgent.' : ''}`
  const max = Math.max(1, ...(main?.funnel.map(f => f.count) ?? [1]))

  return (
    <>
      <div className="hd">
        <div className="grow">
          <h1>
            {greeting()}, {data.user.first_name}
          </h1>
          <div className="ds">{summary}</div>
        </div>
        <Btn icon="upload" to="/hr/upload">
          Upload CVs
        </Btn>
        <Btn kind="p" icon="plus" to="/hr/positions/new">
          New position
        </Btn>
      </div>
      <div className="kpis stagger">
        <Kpi k="Open positions" n={kpis.open_positions} d={kpis.drafts ? `${kpis.drafts} more in draft` : 'None in draft'} icon="work" />
        <Kpi k="CVs ranked" n={kpis.cvs_ranked} d={kpis.unreadable ? `${kpis.unreadable} could not be read` : 'All CVs could be read'} icon="doc" />
        {kpis.consent_pending > 0 && <Kpi k="Consent not confirmed" n={kpis.consent_pending} d="Not read until confirmed" icon="hourglass" tone="a" />}
        <Kpi
          k="Average time to hire"
          n={kpis.avg_time_to_hire === null ? '—' : `${kpis.avg_time_to_hire} days`}
          d={
            kpis.faster_by === null
              ? 'No hires to compare yet'
              : kpis.faster_by >= 0
                ? `${kpis.faster_by} days faster than ${kpis.compared_with}`
                : `${-kpis.faster_by} days slower than ${kpis.compared_with}`
          }
          icon="timer"
          tone="g"
        />
      </div>
      <div className="gr" style={{ gridTemplateColumns: '1.34fr 1fr', minHeight: 442 }}>
        <Panel title="To do next" right={<span className="s13 t2">{n} task{n === 1 ? '' : 's'}</span>} bodyStyle={{ gap: 11 }}>
          {n === 0 && (
            <div className="in" style={{ flex: 1, justifyContent: 'center' }}>
              <span className="t2">You are all caught up.</span>
            </div>
          )}
          <div className="col stagger" style={{ gap: 11, flex: 1 }}>
            {data.actions.map(a => {
              const look = LOOK[a.key.startsWith('skills-') ? 'skills' : a.key] ?? LOOK.stalled
              return (
                <div
                  key={a.key}
                  className="in c"
                  role="link"
                  tabIndex={0}
                  style={{ padding: '11px 14px', flex: 1 }}
                  onClick={() => navigate(a.link)}
                  onKeyDown={e => e.key === 'Enter' && navigate(a.link)}
                >
                  <span className={`tile ${look.tone}`}>
                    <Ic n={look.icon} />
                  </span>
                  <div className="grow">
                    <div className="ttl">{a.title}</div>
                    <div className="sub">{a.detail}</div>
                  </div>
                  <Btn sm arrow onClick={e => (e.stopPropagation(), navigate(a.link))}>
                    {look.button}
                  </Btn>
                </div>
              )
            })}
          </div>
        </Panel>
        <div className="col" style={{ gap: 13 }}>
          <Panel
            style={{ flex: 1.25 }}
            title={main?.title ?? 'No open position'}
            right={main ? <Chip tone="g">Open</Chip> : undefined}
            bodyStyle={{ gap: 3 }}
          >
            {main?.funnel.map(f => (
              <div key={f.label} className="row" style={{ flex: 1 }}>
                <span style={{ width: 100 }}>{f.label}</span>
                <Bar value={Math.max(f.count ? 1 : 0, Math.round((f.count / max) * 100))} />
                <b style={{ width: 38, textAlign: 'right' }}>{f.count}</b>
              </div>
            ))}
            {!main && <div className="t2">Approve a skills list to open a position.</div>}
          </Panel>
          <Panel style={{ flex: 1 }} title="Next interviews" bodyStyle={{ gap: 6, paddingTop: 10 }}>
            {next_interviews.length === 0 && <div className="t2" style={{ flex: 1, display: 'flex', alignItems: 'center' }}>No interviews booked yet.</div>}
            {next_interviews.map((iv, i) => (
              <div key={iv.application_id} className="col" style={{ flex: 1, gap: 6 }}>
                {i > 0 && <div className="hr" />}
                <div className="row" style={{ flex: 1, gap: 16 }}>
                  <b style={{ width: 46 }}>{time(iv.at)}</b>
                  <Bl size={27} />
                  <span>
                    <b>{iv.code}</b> with {iv.interviewer}
                  </span>
                </div>
              </div>
            ))}
          </Panel>
        </div>
      </div>
    </>
  )
}
