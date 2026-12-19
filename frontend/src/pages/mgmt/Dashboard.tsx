import { useState } from 'react'
import { useAuth } from '../../lib/auth'
import { greeting } from '../../lib/greeting'
import { useLoad } from '../../ui'
import { Btn, Hd, Kpi, PageError, PageLoading, Panel, Select } from '../../ui/kit'
import { ExportDialog } from '../shared/ExportDialog'

interface Overview {
  range: { from: string; to: string; key: string }
  headline: {
    time_to_hire: number | null
    compared_with: { label: string; value: number } | null
    cvs: number
    positions: number
    hires: number
    offers: number
    replied_pct: number | null
    finished: number
  }
  time_to_hire_series: { label: string; value: number | null }[]
  funnel: { stage: string; label: string; count: number }[]
  hire_sources: { label: string; count: number }[]
  positions: { id: string; title: string }[]
}

type Range = '30d' | '3m' | '6m' | '12m'

const RANGES: { value: Range; label: string }[] = [
  { value: '30d', label: 'Last 30 days' },
  { value: '3m', label: 'Last 3 months' },
  { value: '6m', label: 'Last 6 months' },
  { value: '12m', label: 'Last 12 months' },
]

const MONTH_NAMES: Record<string, string> = {
  Jan: 'January', Feb: 'February', Mar: 'March', Apr: 'April', May: 'May', Jun: 'June',
  Jul: 'July', Aug: 'August', Sep: 'September', Oct: 'October', Nov: 'November', Dec: 'December',
}

const longDay = (iso: string, year = false) =>
  new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', ...(year ? { year: 'numeric' } : {}), timeZone: 'UTC' })

/** Screen 35: totals on speed and fairness of hiring. No person is ever shown. */
export default function MgmtDashboard() {
  const { user } = useAuth()
  const [range, setRange] = useState<Range>('6m')
  const [position, setPosition] = useState('all')
  const [exporting, setExporting] = useState(false)
  const { data, error, loading, reload } = useLoad<Overview>('/reports/dashboard', {
    range,
    department: position === 'all' ? undefined : `position:${position}`,
  })

  if (!data && loading) return <PageLoading />
  if (error || !data) return <PageError message={error ?? 'Unable to load the overview'} onRetry={reload} />

  const h = data.headline
  const scope = position === 'all' ? 'All positions' : data.positions.find(p => p.id === position)?.title ?? 'One position'
  const period = `${longDay(data.range.from)} to ${longDay(data.range.to, true)}`
  const faster = h.compared_with && h.time_to_hire !== null ? h.compared_with.value - h.time_to_hire : null
  const maxFunnel = Math.max(1, ...data.funnel.map(f => f.count))
  const maxSource = Math.max(1, ...data.hire_sources.map(s => s.count))
  // Every chart redraws with a fade when a filter changes.
  const redraw = `${range}-${position}`

  return (
    <>
      <Hd title={greeting(user?.full_name)} ds={`Hiring overview: ${scope}, ${period}. Totals only, no personal data.`}>
        <Select<Range> value={range} icon="calendar" ariaLabel="Period" style={{ width: 182, height: 42 }} onChange={setRange} options={RANGES} />
        <Select
          value={position}
          icon="work"
          ariaLabel="Position"
          style={{ width: 184, height: 42 }}
          onChange={setPosition}
          options={[{ value: 'all', label: 'All positions' }, ...data.positions.map(p => ({ value: p.id, label: p.title }))]}
        />
        <Btn kind="p" icon="download" onClick={() => setExporting(true)}>
          Export
        </Btn>
      </Hd>

      <div key={`k-${redraw}`} className="kpis fadeup" style={{ opacity: loading ? 0.6 : 1, transition: 'opacity .2s' }}>
        {[
          <Kpi
            key="tth"
            k="Average time to hire"
            n={h.time_to_hire === null ? 'No hires yet' : `${h.time_to_hire} days`}
            d={
              faster !== null && h.compared_with ? (
                faster >= 0 ? (
                  <>
                    <span style={{ color: 'var(--g)' }}>{faster} days faster</span> than {MONTH_NAMES[h.compared_with.label] ?? h.compared_with.label}
                  </>
                ) : (
                  <>
                    <span style={{ color: '#ffb35c' }}>{-faster} days slower</span> than {MONTH_NAMES[h.compared_with.label] ?? h.compared_with.label}
                  </>
                )
              ) : (
                'in this period'
              )
            }
          />,
          <Kpi key="cvs" k="CVs received" n={h.cvs} d={`across ${h.positions} position${h.positions === 1 ? '' : 's'}`} />,
          <Kpi key="hired" k="People hired" n={h.hires} d={`${h.offers} offer${h.offers === 1 ? '' : 's'} made`} />,
          <Kpi
            key="reply"
            k="Given a reply"
            n={h.replied_pct === null ? '-' : `${h.replied_pct}%`}
            d={h.replied_pct === 100 ? 'every person got an outcome' : h.finished ? `of ${h.finished} people whose application ended` : 'nobody has finished yet'}
          />,
        ]}
      </div>

      <div className="gr" style={{ gridTemplateColumns: '1fr 1fr' }}>
        <Panel title="Time to hire, in days">
          <LineChart key={`l-${redraw}`} points={data.time_to_hire_series} />
        </Panel>
        <Panel title="How many people reach each stage" bodyStyle={{ gap: 2 }}>
          {data.funnel.map((f, i) => (
            <div key={`${redraw}-${f.stage}`} className="row" style={{ flex: 1 }}>
              <span style={{ width: 92 }} className="t2">
                {f.label}
              </span>
              <span className="bar">
                <i className="grow0" style={{ width: `${f.count ? Math.max(1.2, (f.count / maxFunnel) * 100) : 0}%`, animationDelay: `${i * 70}ms` }} />
              </span>
              <b style={{ width: 40, textAlign: 'right' }}>{f.count}</b>
            </div>
          ))}
        </Panel>
      </div>

      <div className="panel" style={{ flexDirection: 'row', alignItems: 'center', gap: 26, padding: '17px 20px' }}>
        <b style={{ width: 130 }}>
          Where our {h.hires} hire{h.hires === 1 ? '' : 's'} came from
        </b>
        {data.hire_sources.length === 0 ? (
          <span className="t2">No hires in this period yet.</span>
        ) : (
          data.hire_sources.map(s => (
            <div key={`${redraw}-${s.label}`} className="grow">
              <div className="row s13" style={{ marginBottom: 8 }}>
                <span className="grow t2">{s.label}</span>
                <b>{s.count}</b>
              </div>
              <div style={{ display: 'flex' }}>
                <span className="bar t">
                  <i className="grow0" style={{ width: `${(s.count / maxSource) * 100}%` }} />
                </span>
              </div>
            </div>
          ))
        )}
      </div>

      {exporting && (
        <ExportDialog
          title="Export hiring report"
          sub={period}
          sections={[
            { key: 'time_to_hire', label: 'Time to hire' },
            { key: 'pipeline_funnel', label: 'People at each stage' },
            { key: 'source_of_hire', label: 'Source of hire' },
            { key: 'interviewer_consistency', label: 'Interviewer scoring' },
          ]}
          note="Totals only. No candidate names, emails or IDs are included. This export is recorded in the audit log."
          url={(format, sections) => {
            const p = new URLSearchParams({ format, reports: sections.join(','), from: data.range.from.slice(0, 10), to: data.range.to.slice(0, 10) })
            if (position !== 'all') p.set('position', position)
            return `/reports/download?${p}`
          }}
          fallbackName={format => `hiring-report.${format}`}
          onClose={() => setExporting(false)}
        />
      )}
    </>
  )
}

/** The line draws itself from left to right; a point grows on hover and shows its month and value. */
function LineChart({ points }: { points: { label: string; value: number | null }[] }) {
  const [hover, setHover] = useState<number | null>(null)
  const values = points.map(p => p.value).filter((v): v is number => v !== null)

  if (values.length === 0) {
    return <div className="t2" style={{ padding: '60px 0', textAlign: 'center' }}>No hires in this period, so there is no time to hire yet.</div>
  }

  const top = Math.ceil((Math.max(...values) + 2) / 7) * 7
  const bottom = Math.max(0, Math.floor((Math.min(...values) - 2) / 7) * 7)
  const ticks = [0, 1, 2, 3].map(i => top - ((top - bottom) / 3) * i)
  const y = (v: number) => 12 + ((top - v) / Math.max(1, top - bottom)) * 152
  const step = points.length > 1 ? 400 / (points.length - 1) : 0
  const x = (i: number) => 52 + i * step
  const drawn = points.map((p, i) => ({ ...p, i })).filter(p => p.value !== null) as { label: string; value: number; i: number }[]
  const path = drawn.map((p, k) => `${k ? 'L' : 'M'}${x(p.i)} ${y(p.value)}`).join('')

  return (
    <svg viewBox="0 0 474 196" width="100%" style={{ fontSize: 12.5, display: 'block' }} role="img" aria-label="Time to hire by month">
      {ticks.map(t => (
        <g key={t}>
          <line x1={36} x2={468} y1={y(t)} y2={y(t)} stroke="#fff" strokeOpacity={0.12} />
          <text x={4} y={y(t) + 4} fill="#e6e1e3">
            {Math.round(t)}
          </text>
        </g>
      ))}
      <defs>
        <linearGradient id="ar" x1="0" y1="0" x2="0" y2="1">
          <stop stopColor="#d8323b" stopOpacity={0.34} />
          <stop offset="1" stopColor="#d8323b" stopOpacity={0} />
        </linearGradient>
      </defs>
      {drawn.length > 1 && (
        <path className="areafade" d={`${path}L${x(drawn[drawn.length - 1].i)} 164L${x(drawn[0].i)} 164Z`} fill="url(#ar)" />
      )}
      <path className="linedraw" d={path} fill="none" stroke="#d8323b" strokeWidth={2.6} pathLength={1} />
      {points.map((p, i) => (
        <text key={p.label + i} x={x(i)} y={187} textAnchor="middle" fill="#e6e1e3">
          {p.label}
        </text>
      ))}
      {drawn.map(p => (
        <g key={p.i} onMouseEnter={() => setHover(p.i)} onMouseLeave={() => setHover(null)} style={{ cursor: 'default' }}>
          <circle cx={x(p.i)} cy={y(p.value)} r={14} fill="transparent" />
          <circle
            cx={x(p.i)}
            cy={y(p.value)}
            r={hover === p.i ? 7 : 5}
            fill="#d8323b"
            stroke="#141213"
            strokeWidth={2}
            style={{ transition: 'r .15s' }}
          />
          <text x={x(p.i)} y={y(p.value) - 11} textAnchor="middle" fill="#fff" fontWeight={600}>
            {hover === p.i ? `${MONTH_NAMES[p.label] ?? p.label}: ${p.value} days` : p.value}
          </text>
        </g>
      ))}
    </svg>
  )
}
