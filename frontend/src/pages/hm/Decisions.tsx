import { useAuth } from '../../lib/auth'
import { useLoad } from '../../ui'
import { Av, Btn, Chip, CountUp, Hd, Ic, PageError, PageLoading, Panel } from '../../ui/kit'

export interface HmPosition {
  id: string
  title: string
  ready: boolean
  decided: boolean
  status: string
  progress: number
  funnel: { cvs: number; shortlisted: number; interviewed: number; for_you: number }
  finalists: { application_id: string; name: string; initials: string; stage_label: string; total: number; max_total: number }[]
}

const NUMBER_WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten']

function greeting() {
  const h = Number(new Date().toLocaleString('en-GB', { hour: 'numeric', hour12: false, timeZone: 'Europe/London' }))
  return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'
}

/** Screen 22: positions ready for the hiring manager to decide. */
export default function Decisions() {
  const { user } = useAuth()
  const { data, error, reload } = useLoad<{ positions: HmPosition[] }>('/hiring/overview')

  if (error) return <PageError message={error} onRetry={reload} />
  if (!data) return <PageLoading />

  const ready = data.positions.filter(p => p.ready)
  const others = data.positions.filter(p => !p.ready)
  const first = (user?.full_name ?? '').split(' ')[0]
  const count = NUMBER_WORDS[ready.length] ?? String(ready.length)

  return (
    <>
      <Hd
        title="Decisions"
        ds={`${greeting()}${first ? `, ${first}` : ''}. ${ready.length === 0 ? 'No position is ready for you yet.' : `${count} position${ready.length === 1 ? ' is' : 's are'} ready for you.`}`}
      />

      {ready.map(p => (
        <div key={p.id} className="kpi" style={{ padding: '22px 22px 18px 26px', alignItems: 'center', gap: 30, flexDirection: 'row', display: 'flex' }}>
          <div className="grow">
            <Chip tone="g" icon="checkCircle">
              Ready to decide
            </Chip>
            <div style={{ fontSize: 23, fontWeight: 700, margin: '9px 0 3px' }}>{p.title}</div>
            <div className="s13 t2">
              {p.finalists.length} candidate{p.finalists.length === 1 ? '' : 's'} interviewed and scored.
            </div>
            <div className="row" style={{ gap: 40, margin: '16px 0 18px' }}>
              {[
                [p.funnel.cvs, 'CVs read'],
                [p.funnel.shortlisted, 'Shortlisted'],
                [p.funnel.interviewed, 'Interviewed'],
                [p.funnel.for_you, 'For you'],
              ].map(([n, label]) => (
                <div key={label}>
                  <div style={{ fontSize: 27, fontWeight: 700, lineHeight: 1.2 }}>
                    <CountUp value={Number(n)} />
                  </div>
                  <div className="sub">{label}</div>
                </div>
              ))}
            </div>
            <Btn kind="p" arrow to={`/hm/positions/${p.id}/compare`}>
              Compare {p.finalists.length} candidate{p.finalists.length === 1 ? '' : 's'}
            </Btn>
          </div>
          <div className="col" style={{ gap: 8, width: 350 }}>
            {p.finalists.map((f, i) => (
              <div key={f.application_id} className="in fadein" style={{ padding: '10px 14px', animationDelay: `${i * 90}ms` }}>
                <Av name={f.name} initials={f.initials} size={32} />
                <b className="grow">{f.name}</b>
                <span className="sub">{f.stage_label}</span>
                <b>
                  {f.total} of {f.max_total}
                </b>
              </div>
            ))}
            <div className="sub">Listed alphabetically by surname, not by score.</div>
          </div>
        </div>
      ))}

      <div className="gr" style={{ gridTemplateColumns: '1fr 1fr' }}>
        <Panel title="Not ready yet">
          {others.length === 0 && <div className="sub">Every position you are on is ready.</div>}
          {others.map(p => (
            <div key={p.id} className="in" style={{ padding: '13px 15px' }}>
              <div className="grow">
                <div className="ttl">{p.title}</div>
                <div className="sub">{p.status}</div>
              </div>
              <span style={{ width: 130, display: 'flex' }}>
                <span className="bar t">
                  <i className="grow0" style={{ width: `${p.progress}%` }} />
                </span>
              </span>
            </div>
          ))}
        </Panel>
        <Panel title="How this stays fair">
          {['Everyone was scored on the same rubric', 'Scores are exactly as the interviewers saved them', 'The AI does not recommend anyone'].map(t => (
            <div key={t} className="row" style={{ padding: '5px 0' }}>
              <Ic n="checkCircle" style={{ color: '#3fcf8e' }} />
              {t}
            </div>
          ))}
        </Panel>
      </div>
    </>
  )
}
