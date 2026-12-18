import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { PositionSummary } from '../../lib/types'
import { useLoad } from '../../ui'
import { Av, Btn, Chip, Hd, Ic, Input, Note, PageError, PageLoading, Seg } from '../../ui/kit'

type Filter = 'all' | 'open' | 'draft' | 'closed'
type Row = PositionSummary & { retention?: string; next_step?: string }

function kind(p: PositionSummary): Exclude<Filter, 'all'> {
  if (p.closed_at || p.stage.key === 'closed') return 'closed'
  return p.status === 'approved' && !p.draft_version ? 'open' : 'draft'
}

const TD = { height: 66, padding: '0 8px' }
const TH = { padding: '10px 8px' }

export default function Positions() {
  const navigate = useNavigate()
  const [filter, setFilter] = useState<Filter>('all')
  const [q, setQ] = useState('')
  const { data, error, loading, reload } = useLoad<Row[]>('/positions', { include_closed: 'true' })

  const counts = useMemo(() => {
    const list = data ?? []
    const n = (f: Filter) => list.filter(p => kind(p) === f).length
    return { all: list.length, open: n('open'), draft: n('draft'), closed: n('closed') }
  }, [data])

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase()
    return (data ?? []).filter(
      p =>
        (filter === 'all' || kind(p) === filter) &&
        (!needle || [p.title, p.reference, p.department, p.location, p.hiring_manager?.name].some(v => v?.toLowerCase().includes(needle))),
    )
  }, [data, filter, q])

  const open = (p: Row) => {
    if (p.status !== 'approved' && !p.closed_at) navigate(`/hr/positions/${p.id}/skills`)
    else navigate(`/hr/positions/${p.id}/ranking`)
  }

  return (
    <>
      <Hd title="Positions" ds="Every position you are hiring for, and what it needs next.">
        <Btn kind="p" icon="plus" to="/hr/positions/new">
          New position
        </Btn>
      </Hd>
      <div className="row">
        <Seg<Filter>
          label="Filter positions"
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'all', label: 'All ', count: counts.all },
            { value: 'open', label: 'Open ', count: counts.open },
            { value: 'draft', label: 'Draft ', count: counts.draft },
            { value: 'closed', label: 'Closed ', count: counts.closed },
          ]}
        />
        <span className="sp" />
        <Input icon="search" value={q} onChange={setQ} placeholder="Search positions" style={{ width: 250 }} />
      </div>

      {loading && !data ? (
        <PageLoading />
      ) : error ? (
        <PageError message={error} onRetry={reload} />
      ) : (
        <div className="panel">
          <table>
            <thead>
              <tr>
                <th style={TH}>Position</th>
                <th style={TH}>Hiring manager</th>
                <th style={TH}>Skills list</th>
                <th style={TH}>Status</th>
                <th style={TH}>CVs</th>
                <th style={TH}>Retention</th>
                <th style={TH}>Next step</th>
                <th style={TH} />
              </tr>
            </thead>
            <tbody>
              {rows.map(p => {
                const k = kind(p)
                return (
                  <tr key={p.id} className="c" tabIndex={0} onClick={() => open(p)} onKeyDown={e => e.key === 'Enter' && open(p)}>
                    <td style={TD}>
                      <div className="grow">
                        <div className="ttl">
                          <span className="nw">{p.title}</span>
                        </div>
                        <div className="sub">{[p.department, p.location].filter(Boolean).join(', ') || p.reference}</div>
                      </div>
                    </td>
                    <td style={TD}>
                      {p.hiring_manager ? (
                        <div className="row nw">
                          <Av name={p.hiring_manager.name} size={26} />
                          {p.hiring_manager.name}
                        </div>
                      ) : (
                        <span className="t3">Not assigned</span>
                      )}
                    </td>
                    <td style={TD}>
                      {p.draft_version || p.status !== 'approved' ? (
                        <Chip tone="a">Waiting for approval</Chip>
                      ) : (
                        <Chip tone="g">Approved v{p.requirements_version}</Chip>
                      )}
                    </td>
                    <td style={TD}>
                      {k === 'closed' ? <Chip tone="n">Closed</Chip> : k === 'draft' ? <Chip tone="a">Draft</Chip> : <Chip tone="g">Open</Chip>}
                    </td>
                    <td style={TD}>
                      <b>{p.cv_count}</b>
                    </td>
                    <td style={TD}>
                      <span className="t2 nw">{p.retention ?? '12 months'}</span>
                    </td>
                    <td style={TD}>
                      <span className="nw">{p.next_step ?? p.stage.label}</span>
                    </td>
                    <td style={TD}>
                      <Ic n="chevronRight" style={{ fontSize: 18, color: '#fff' }} />
                    </td>
                  </tr>
                )
              })}
              {!rows.length && (
                <tr>
                  <td colSpan={8} style={{ ...TD, textAlign: 'center' }} className="t2">
                    {data?.length ? 'No positions match.' : 'No positions yet. Create one to start hiring.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
      <Note tone="b" icon="info">
        CVs can only be uploaded once a position's skills list is approved, so every candidate is scored against the same list. The list version is shown on every score.
      </Note>
    </>
  )
}
