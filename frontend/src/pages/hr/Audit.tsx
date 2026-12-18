import { useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useLoad } from '../../ui'
import { Av, Btn, Hd, Ic, PageError, Seg, Select, Shimmer } from '../../ui/kit'
import { ExportDialog } from '../shared/ExportDialog'

interface Event {
  id: string
  created_at: string
  actor: { name: string; initials: string; is_ai: boolean }
  label: string
  target: string | null
  detail: string
}

interface Data {
  total: number
  events: Event[]
  actors: { id: string; name: string }[]
}

type Kind = 'all' | 'people' | 'ai'
type Range = 'week' | 'month' | '30' | '180' | 'all'

const iso = (d: Date) => d.toISOString().slice(0, 10)
const short = (d: Date, withMonth = true) => d.toLocaleDateString('en-GB', { day: 'numeric', ...(withMonth ? { month: 'short' } : {}) })

/** The dates each choice covers, and how the choice reads in the field. */
function rangeOf(range: Range): { from?: string; label: string } {
  const today = new Date()
  const days = (n: number) => new Date(today.getTime() - (n - 1) * 864e5)

  if (range === 'all') return { label: 'All time' }
  if (range === 'month') {
    const first = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1))
    return { from: iso(first), label: `1 to ${short(today)}` }
  }
  const start = days(range === 'week' ? 7 : Number(range))
  const sameMonth = start.getUTCMonth() === today.getUTCMonth()
  return { from: iso(start), label: `${short(start, !sameMonth)} to ${short(today)}` }
}

/** Screen 34: append-only record of every key action, searchable by candidate ID. HR, hiring managers and management share it. */
export default function Audit() {
  const [params] = useSearchParams()
  const [search, setSearch] = useState(params.get('q') ?? '')
  const [query, setQuery] = useState(search)
  const [actor, setActor] = useState('all')
  const [range, setRange] = useState<Range>('month')
  const [kind, setKind] = useState<Kind>('all')
  const [exporting, setExporting] = useState(false)
  // Rows newer than the moment the page opened slide in at the top.
  const [openedAt] = useState(() => new Date().toISOString())

  // Results filter while typing.
  useEffect(() => {
    const t = setTimeout(() => setQuery(search.trim()), 220)
    return () => clearTimeout(t)
  }, [search])

  const { from } = rangeOf(range)
  const filters = useMemo(
    () => ({ q: query || undefined, actor: kind !== 'all' ? kind : actor, from, days: from ? undefined : 'all' }),
    [query, actor, kind, from],
  )
  const { data, error, reload } = useLoad<Data>('/audit', filters)
  // The "Who" list comes from the whole log, so it stays the same while filtering.
  const { data: all } = useLoad<Data>('/audit', { days: 'all' })
  const actors = all?.actors ?? data?.actors ?? []

  // Look for new actions while the page is open.
  useEffect(() => {
    const t = setInterval(reload, 20000)
    return () => clearInterval(t)
  }, [reload])

  const fresh = new Set((data?.events ?? []).filter(e => e.created_at > openedAt).map(e => e.id))

  const exportUrl = (format: string) => {
    const p = new URLSearchParams({ format })
    Object.entries(filters).forEach(([k, v]) => v && p.set(k, String(v)))
    return `/audit/export?${p}`
  }

  const needle = query.toLowerCase()

  return (
    <>
      <Hd title="Audit log" ds="Every key action by a person or by the AI. Nobody can edit or delete it.">
        <Btn icon="download" onClick={() => setExporting(true)}>
          Export
        </Btn>
      </Hd>

      <div className="row" style={{ flexWrap: 'wrap', gap: 10 }}>
        <div className="fld ed" style={{ width: 270 }}>
          <Ic n="search" />
          <input
            value={search}
            placeholder="Search by candidate ID"
            aria-label="Search by candidate ID"
            onChange={e => setSearch(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && setQuery(search.trim())}
          />
          <span className="key">Enter</span>
        </div>
        <Select
          value={actor}
          icon="person"
          ariaLabel="Who"
          style={{ width: 180 }}
          onChange={v => {
            setActor(v)
            if (v !== 'all') setKind('all')
          }}
          options={[{ value: 'all', label: 'Everyone' }, ...actors.map(a => ({ value: a.id, label: a.name }))]}
        />
        <Select<Range>
          value={range}
          icon="calendar"
          ariaLabel="When"
          style={{ width: 172 }}
          onChange={setRange}
          options={[
            { value: 'month', label: rangeOf('month').label, hint: 'This month' },
            { value: 'week', label: rangeOf('week').label, hint: 'Last 7 days' },
            { value: '30', label: rangeOf('30').label, hint: 'Last 30 days' },
            { value: '180', label: rangeOf('180').label, hint: 'Last 6 months' },
            { value: 'all', label: 'All time' },
          ]}
        />
        <span className="sp" />
        <Seg<Kind>
          label="People or AI"
          value={kind}
          onChange={v => {
            setKind(v)
            if (v !== 'all') setActor('all')
          }}
          options={[
            { value: 'all', label: 'All' },
            { value: 'people', label: <><Ic n="person" />People</> },
            { value: 'ai', label: <><Ic n="sparkle" />AI</> },
          ]}
        />
      </div>

      {error ? (
        <PageError message={error} onRetry={reload} />
      ) : (
        <div className="panel">
          <table>
            <thead>
              <tr>
                <th>When</th>
                <th>Who</th>
                <th>Action</th>
                <th>Target</th>
                <th>Detail</th>
              </tr>
            </thead>
            <tbody>
              {(data?.events ?? []).map(e => (
                <tr key={e.id} className={fresh.has(e.id) ? 'newrow' : undefined}>
                  <td style={{ height: 51 }}>
                    <span className="t2 nw">
                      {new Date(e.created_at).toLocaleString('en-GB', { day: 'numeric', month: 'short', timeZone: 'Europe/London' })},{' '}
                      {new Date(e.created_at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' })}
                    </span>
                  </td>
                  <td style={{ height: 51 }}>
                    <div className="row nw">
                      {e.actor.is_ai ? (
                        <span className="av" style={{ width: 26, height: 26, fontSize: 14, background: '#271d43', color: '#b49bff', border: '1px solid #8168c6' }}>
                          <Ic n="sparkle" />
                        </span>
                      ) : (
                        <Av name={e.actor.name} initials={e.actor.initials} size={26} />
                      )}
                      {e.actor.is_ai ? 'HireLens AI' : e.actor.name}
                    </div>
                  </td>
                  <td style={{ height: 51 }}>
                    <b>{e.label}</b>
                  </td>
                  <td style={{ height: 51 }}>
                    {e.target ? (
                      needle && e.target.toLowerCase().includes(needle) ? <span className="hl">{e.target}</span> : <span>{e.target}</span>
                    ) : (
                      <span className="t3">-</span>
                    )}
                  </td>
                  <td style={{ height: 51 }}>
                    <span className="t2">{e.detail || '-'}</span>
                  </td>
                </tr>
              ))}
              {data && data.events.length === 0 && (
                <tr>
                  <td colSpan={5} style={{ height: 51 }}>
                    <span className="t2">{query ? `Nothing found for ${query}. Check the ID or widen the dates.` : 'No actions in this period.'}</span>
                  </td>
                </tr>
              )}
              {!data && (
                <tr>
                  <td colSpan={5} style={{ padding: 16 }}>
                    <Shimmer lines={4} />
                  </td>
                </tr>
              )}
            </tbody>
          </table>
          {data && data.total > data.events.length && (
            <div className="sub" style={{ padding: '10px 14px' }}>
              Showing the latest {data.events.length} of {data.total}. Narrow the search or the dates, or export to see all.
            </div>
          )}
        </div>
      )}

      {exporting && (
        <ExportDialog
          title="Export the audit log"
          sub={`${rangeOf(range).label}${query ? `, ${query}` : ''}`}
          note="Exports what the filters show. The export itself is recorded in the audit log."
          url={format => exportUrl(format)}
          fallbackName={format => `audit-log.${format}`}
          onClose={() => setExporting(false)}
        />
      )}
    </>
  )
}
