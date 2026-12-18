import { useEffect, useMemo, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import api, { errorMessage } from '../../api'
import type { PositionSummary } from '../../lib/types'
import { useLoad, useToast } from '../../ui'
import { Bar, Btn, Chip, Hd, Ic, PageError, PageLoading, Select } from '../../ui/kit'

type Result = 'read' | 'scan' | 'hidden' | 'failed' | 'reading' | 'waiting'

interface Item {
  id: string
  application_id: string
  candidate_code: string | null
  file_name: string
  result: Result
  what: string
  review?: boolean
}

interface Queue {
  seconds_left: number
  items: Item[]
}

const DONE: Result[] = ['read', 'scan', 'hidden']

function left(seconds: number) {
  if (seconds <= 0) return ''
  if (seconds < 60) return 'Less than a minute left'
  const m = Math.round(seconds / 60)
  return `About ${m} minute${m === 1 ? '' : 's'} left`
}

export default function Progress() {
  const navigate = useNavigate()
  const toast = useToast()
  const [params, setParams] = useSearchParams()
  const batch = params.get('batch')
  const { data: positions } = useLoad<PositionSummary[]>('/positions')
  const owned = useMemo(() => (positions ?? []).filter(p => p.status === 'approved' && p.is_owner), [positions])
  const positionId = params.get('position') || owned[0]?.id || ''
  const position = positions?.find(p => p.id === positionId)
  const [queue, setQueue] = useState<Queue | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [retrying, setRetrying] = useState<Set<string>>(new Set())
  const [onlyReview, setOnlyReview] = useState(false)

  useEffect(() => {
    if (!positionId) return
    let alive = true
    let timer: ReturnType<typeof setTimeout>
    const load = async () => {
      try {
        const { data } = await api.get<Queue>(`/intake/positions/${positionId}/queue`, { params: batch ? { batch } : undefined })
        if (!alive) return
        setQueue(data)
        setError(null)
        const busy = data.items.some(i => i.result === 'reading' || (i.result === 'waiting' && i.what !== 'Waiting for consent'))
        timer = setTimeout(load, busy ? 1500 : 6000)
      } catch (err) {
        if (alive) setError(errorMessage(err, 'Unable to load progress'))
      }
    }
    void load()
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [positionId, batch])

  const retry = async (item: Item) => {
    setRetrying(s => new Set(s).add(item.id))
    try {
      await api.post(`/intake/documents/${item.id}/retry`)
      setTimeout(() => {
        setQueue(q => (q ? { ...q, items: q.items.map(i => (i.id === item.id ? { ...i, result: 'reading', what: 'Reading now' } : i)) } : q))
        setRetrying(s => {
          const n = new Set(s)
          n.delete(item.id)
          return n
        })
      }, 600)
    } catch (err) {
      toast(errorMessage(err, 'Unable to retry'), true)
      setRetrying(s => {
        const n = new Set(s)
        n.delete(item.id)
        return n
      })
    }
  }

  if (positions && !positionId)
    return (
      <>
        <Hd title="Reading CVs" ds="Nothing is being read yet. Upload CVs to a position first." />
        <div>
          <Btn kind="p" icon="upload" to="/hr/upload">
            Upload CVs
          </Btn>
        </div>
      </>
    )
  if (error && !queue) return <PageError message={error} />
  if (!queue) return <PageLoading />

  const items = queue.items
  const n = (r: Result) => items.filter(i => i.result === r).length
  const done = items.filter(i => DONE.includes(i.result)).length
  const review = items.filter(i => i.review).length
  const shown = onlyReview && review ? items.filter(i => i.review) : items
  const total = items.length
  const pct = total ? Math.round((done / total) * 100) : 0
  const active = items.some(i => i.result === 'reading')

  return (
    <>
      <Hd
        title={`Reading ${total} CV${total === 1 ? '' : 's'}`}
        ds={`${position?.title ?? ''}${position ? '. ' : ''}${done === total && total ? 'Everything has been read.' : 'You can leave this page. We will tell you when it is done.'}`}
      >
        {!batch && owned.length > 1 && (
          <Select
            value={positionId}
            onChange={v => setParams({ position: v })}
            ariaLabel="Position"
            icon="work"
            options={owned.map(p => ({ value: p.id, label: p.title }))}
            style={{ width: 260 }}
          />
        )}
        <Btn kind="p" icon="list" onClick={() => navigate(`/hr/positions/${positionId}/ranking`)}>
          See the ranking
        </Btn>
      </Hd>
      <div className="panel" style={{ padding: '17px 20px', gap: 13 }}>
        <div className="row">
          <b style={{ fontSize: 18 }}>
            {done} of {total} read
          </b>
          {active && <Ic n="spinner" className="spin" style={{ color: '#6fa8ff' }} />}
          <span className="sp" />
          <span className="s13 t2">{left(queue.seconds_left)}</span>
        </div>
        <div style={{ display: 'flex' }}>
          <Bar value={pct} />
        </div>
        <div className="row">
          <Chip tone="g">{done} processed</Chip>
          <Chip tone="r">{n('failed')} failed</Chip>
          <Chip tone="a">{review} need review</Chip>
          {n('waiting') + n('reading') > 0 && <Chip tone="n">{n('waiting') + n('reading')} waiting</Chip>}
        </div>
        {review > 0 && n('waiting') + n('reading') === 0 && (
          <div className="row">
            <span className="s13">
              {done} processed, {n('failed')} failed. {review} CV{review === 1 ? ' needs' : 's need'} a check against the original.
            </span>
            <Btn sm onClick={() => setOnlyReview(v => !v)}>
              {onlyReview ? 'Show all CVs' : 'Show the CVs that need review'}
            </Btn>
          </div>
        )}
      </div>
      <div className="panel">
        <table>
          <thead>
            <tr>
              <th>File</th>
              <th>Candidate ID</th>
              <th>What we did</th>
              <th>Result</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {shown.map(i => (
              <tr key={i.id}>
                <td style={{ height: 54 }}>
                  <div className="row">
                    <Ic n="doc" />
                    <b>{i.file_name}</b>
                  </div>
                </td>
                <td style={{ height: 54 }}>{i.candidate_code ?? 'None yet'}</td>
                <td style={{ height: 54 }}>
                  <span className="t2">{i.what}</span>
                </td>
                <td style={{ height: 54 }}>
                  {DONE.includes(i.result) && <Chip tone={i.review ? 'a' : 'g'}>{i.review ? 'Needs review' : 'Parsed'}</Chip>}
                  {i.result === 'failed' && <Chip tone="r">Failed</Chip>}
                  {i.result === 'reading' && (
                    <span className="chip b">
                      <Ic n="spinner" className="spin" />
                      Processing
                    </span>
                  )}
                  {i.result === 'waiting' && <Chip tone="n">{i.what === 'Waiting for consent' ? 'Needs consent' : 'Queued'}</Chip>}
                </td>
                <td style={{ height: 54 }}>
                  <div style={{ textAlign: 'right' }}>
                    {(i.result === 'hidden' || i.review) && (
                      <Btn sm onClick={() => navigate(`/hr/candidates/${i.application_id}/${i.result === 'hidden' ? 'hidden-text' : 'review'}`)}>
                        Review
                      </Btn>
                    )}
                    {i.result === 'failed' && (
                      <Btn sm icon="refresh" className={retrying.has(i.id) ? 'spin1' : ''} onClick={() => void retry(i)}>
                        Retry
                      </Btn>
                    )}
                    {i.result === 'waiting' && i.what === 'Waiting for consent' && (
                      <Btn sm onClick={() => navigate(`/hr/consent${batch ? `?batch=${batch}&position=${positionId}` : ''}`)}>
                        Confirm consent
                      </Btn>
                    )}
                  </div>
                </td>
              </tr>
            ))}
            {!items.length && (
              <tr>
                <td colSpan={5} className="t2" style={{ height: 54, textAlign: 'center' }}>
                  No CVs have been uploaded to this position yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </>
  )
}
