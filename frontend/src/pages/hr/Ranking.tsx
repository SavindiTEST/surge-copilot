import { useMemo, useState } from 'react'
import { Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import api, { errorMessage } from '../../api'
import type { PositionSummary } from '../../lib/types'
import { useLoad, useSync, useToast } from '../../ui'
import { Bar, Bl, Btn, Chip, Ck, Dialog, Field, Hd, Ic, Input, Meter, Note, PageError, PageLoading, Seg, Tag } from '../../ui/kit'

interface Candidate {
  application_id: string
  rank: number
  code: string
  score: number
  must: string[]
  nice: string[]
  flags: string[]
  evidence: string | null
  hidden_text: boolean
  list_version: number | null
  document_id: string | null
  stage: string
  stage_label: string
  can_shortlist: boolean
}

interface RankingData {
  position: { id: string; title: string; status: string; requirements_version: number }
  total_scored: number
  processing: number
  attention: number
  candidates: Candidate[]
}

type Filter = 'all' | 'top' | 'flagged' | 'rescore'

const meter = (list: string[]) => list.map(s => (s === 'strong' || s === 'met' ? 'y' : s === 'partial' ? 'h' : ''))

/** /hr/rankings: open the ranking of the newest open position. */
export function RankingIndex() {
  const { data, error } = useLoad<PositionSummary[]>('/positions')
  if (error) return <PageError message={error} />
  if (!data) return <PageLoading />
  const pick = data.find(p => p.status === 'approved' && p.is_owner && p.cv_count > 0) ?? data.find(p => p.is_owner) ?? data[0]
  if (!pick)
    return (
      <>
        <Hd title="Rankings" ds="Create a position to start ranking CVs." />
        <div>
          <Btn kind="p" icon="plus" to="/hr/positions/new">
            New position
          </Btn>
        </div>
      </>
    )
  return <Navigate to={`/hr/positions/${pick.id}/ranking`} replace />
}

function EmptyCards() {
  const card = (left: number, top: number, rot: number, delay: number) => (
    <div
      className="float"
      style={{
        position: 'absolute',
        width: 132,
        height: 104,
        borderRadius: 12,
        border: '1px solid rgba(255,255,255,.15)',
        background: '#2d1a1c',
        padding: '17px 15px',
        boxShadow: '0 10px 24px rgba(0,0,0,.5)',
        left,
        top,
        transform: `rotate(${rot}deg)`,
        ['--r' as string]: `${rot}deg`,
        animationDelay: `${delay}s`,
      }}
    >
      <div style={{ height: 9, width: '60%', borderRadius: 5, background: '#d8323b', marginBottom: 9 }} />
      {[90, 78, 84].map(w => (
        <div key={w} className="shim" style={{ height: 6, width: `${w}%`, borderRadius: 5, background: '#94686d', marginBottom: 9 }} />
      ))}
    </div>
  )
  return (
    <div style={{ position: 'relative', width: 230, height: 140, marginBottom: 20 }}>
      {card(18, 2, -8, 0)}
      {card(46, 12, -1, -2)}
      {card(74, 20, 7, -4)}
      <span className="tile red" style={{ position: 'absolute', right: 12, bottom: -6, width: 42, height: 42, fontSize: 21, boxShadow: '0 0 22px rgba(240,47,66,.45),inset 0 0 0 1px rgba(255,90,108,.5)' }}>
        <Ic n="lock" />
      </span>
    </div>
  )
}

export default function Ranking() {
  const { id = '' } = useParams()
  const navigate = useNavigate()
  const toast = useToast()
  const [params, setParams] = useSearchParams()
  const { data: position } = useLoad<PositionSummary>(`/positions/${id}`)
  const approved = position?.status === 'approved'
  const { data, error, loading, reload } = useLoad<RankingData>(approved ? `/intake/positions/${id}/ranking` : null)
  const [sel, setSel] = useState<Set<string>>(new Set())
  const [confirm, setConfirm] = useState(false)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [rescoring, setRescoring] = useState(false)
  const filter = (params.get('filter') as Filter) || 'all'

  useSync(id, () => setSel(new Set()))

  const list = useMemo(() => data?.candidates ?? [], [data])
  const counts = {
    all: list.length,
    top: list.filter(c => c.score >= 80).length,
    flagged: list.filter(c => c.hidden_text).length,
    rescore: list.filter(c => c.flags.includes('outdated_score')).length,
  }
  const rows = list.filter(c => filter === 'all' || (filter === 'top' ? c.score >= 80 : filter === 'flagged' ? c.hidden_text : c.flags.includes('outdated_score')))
  const picked = list.filter(c => sel.has(c.application_id))

  const toggle = (c: Candidate) => {
    if (!c.can_shortlist) return
    setSel(s => {
      const n = new Set(s)
      if (n.has(c.application_id)) n.delete(c.application_id)
      else n.add(c.application_id)
      return n
    })
  }

  const open = (c: Candidate) => navigate(c.hidden_text && c.flags.includes('hidden_text') ? `/hr/candidates/${c.application_id}/hidden-text` : `/hr/candidates/${c.application_id}/evidence`)

  // HR-13: re-scoring only happens when HR asks for it.
  const rescore = async () => {
    setRescoring(true)
    try {
      const { data: r } = await api.post<{ message: string; count: number }>(`/intake/positions/${id}/rescore`)
      toast(r.message)
      if (r.count) navigate(`/hr/progress?position=${id}`)
      else reload()
    } catch (err) {
      toast(errorMessage(err, 'Unable to re-score the CVs'), true)
    } finally {
      setRescoring(false)
    }
  }

  const exportCsv = () => {
    const head = ['Rank', 'Candidate', 'Score', 'Must have met', 'Nice to have met', 'Strongest evidence', 'List version', 'Stage']
    const lines = rows.map(c => [c.rank, c.code, c.score, c.must.filter(s => s !== 'missing').length + '/' + c.must.length, c.nice.filter(s => s !== 'missing').length + '/' + c.nice.length, c.evidence ?? '', c.list_version ? `v${c.list_version}` : '', c.stage_label])
    const csv = [head, ...lines].map(l => l.map(v => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n')
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }))
    const a = document.createElement('a')
    a.href = url
    a.download = `ranking-${(data?.position.title ?? 'position').toLowerCase().replace(/\W+/g, '-')}.csv`
    a.click()
    URL.revokeObjectURL(url)
    toast('Ranking exported')
  }

  const shortlist = async () => {
    setBusy(true)
    try {
      const { data: res } = await api.post<{ message: string; moved: string[]; skipped: { reason: string }[] }>(`/intake/positions/${id}/shortlist`, {
        application_ids: picked.map(c => c.application_id),
        reason: reason.trim() || undefined,
      })
      setConfirm(false)
      setSel(new Set())
      setReason('')
      toast(res.skipped.length ? `${res.message}. ${res.skipped[0].reason}` : `${res.moved.length} candidate${res.moved.length === 1 ? '' : 's'} shortlisted`, !!res.skipped.length && !res.moved.length)
      // Next step: book an interview, starting with the highest ranked.
      const first = picked.find(c => res.moved.includes(c.application_id))
      if (first) navigate(`/hr/interviews/${first.application_id}`)
      else reload()
    } catch (err) {
      toast(errorMessage(err, 'Unable to shortlist'), true)
    } finally {
      setBusy(false)
    }
  }

  if (!position) return <PageLoading />

  const place = [position.department, position.location].filter(Boolean).join(', ')

  // Screen 11: the skills list is not approved, so nothing can be ranked.
  if (!approved || (data && !list.length && !data.processing)) {
    const locked = !approved
    return (
      <>
        <Hd
          back={{ label: 'Positions', to: '/hr/positions' }}
          title={position.title}
          ds={
            <span className="row" style={{ marginTop: 4 }}>
              {place}
              {place && ' · '}
              {locked ? <Chip tone="a">Skills list waiting for approval</Chip> : <Chip tone="g">Skills list v{position.requirements_version} approved</Chip>}
            </span>
          }
        />
        <div className="panel" style={{ flex: 1, alignItems: 'center', justifyContent: 'center', textAlign: 'center' }}>
          <EmptyCards />
          <div style={{ fontSize: 21, fontWeight: 700 }}>No CVs to rank yet</div>
          <div className="t2" style={{ width: 430, margin: '7px 0 18px' }}>
            {locked
              ? 'CVs can be uploaded once the skills list is approved. That way every candidate is scored against the same list.'
              : 'The skills list is approved. Upload CVs, and they are ranked here as soon as they are read.'}
          </div>
          <div className="row">
            {locked ? (
              <>
                <Btn kind="p" icon="checklist" to={`/hr/positions/${id}/skills`}>
                  Check the skills list
                </Btn>
                <Btn icon="lock" disabled why="Approve the skills list first">
                  Upload CVs
                </Btn>
              </>
            ) : (
              <Btn kind="p" icon="upload" to={`/hr/upload?position=${id}`}>
                Upload CVs
              </Btn>
            )}
          </div>
          {locked && (
            <div className="row sub" style={{ marginTop: 17, gap: 6 }}>
              <Ic n="info" />
              Upload unlocks as soon as the list is approved.
            </div>
          )}
        </div>
      </>
    )
  }

  if (loading && !data) return <PageLoading />
  if (error || !data) return <PageError message={error ?? 'Unable to load the ranking'} onRetry={reload} />

  return (
    <>
      <Hd
        back={{ label: position.title, to: '/hr/positions' }}
        title="Ranking"
        ds={`${data.total_scored} consented CVs, scored against skills list v${data.position.requirements_version}. Names are hidden.${data.processing ? ` ${data.processing} still being read.` : ''}`}
      >
        <Btn icon="scale" to={`/hr/positions/${id}/check`}>
          Check against recruiters
        </Btn>
        <Btn icon="download" onClick={exportCsv}>
          Export
        </Btn>
      </Hd>
      {counts.rescore > 0 && (
        <Note tone="a" icon="refresh">
          <b>This ranking is out of date.</b> {counts.rescore} score{counts.rescore === 1 ? ' was' : 's were'} made with an older skills list. Nothing changes until you re-score.{' '}
          <Btn sm busy={rescoring} busyLabel="Starting" onClick={() => void rescore()}>
            Re-score CVs
          </Btn>
        </Note>
      )}
      <div className="row">
        <Seg<Filter>
          label="Filter candidates"
          value={filter}
          onChange={v => setParams(v === 'all' ? {} : { filter: v })}
          options={[
            { value: 'all', label: 'All ', count: counts.all },
            { value: 'top', label: '80 and above ', count: counts.top },
            { value: 'flagged', label: 'Flagged ', count: counts.flagged },
            { value: 'rescore', label: 'Needs re-scoring ', count: counts.rescore },
          ]}
        />
        <span className="sp" />
        <span className="row s13 t2" style={{ gap: 7 }}>
          <Meter values={['y']} />
          Met&nbsp;&nbsp;
          <Meter values={['h']} />
          Partly&nbsp;&nbsp;
          <Meter values={['']} />
          Not met
        </span>
      </div>
      <div className="panel" style={{ overflow: 'hidden' }}>
        <table>
          <thead>
            <tr>
              <th />
              <th>Rank</th>
              <th>Candidate</th>
              <th>Score</th>
              <th>Must have</th>
              <th>Nice to have</th>
              <th>Strongest evidence</th>
              <th>List</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(c => (
              <tr key={c.application_id} className={`c${sel.has(c.application_id) ? ' sel' : ''}`} onClick={() => open(c)}>
                <td style={{ height: 52 }} onClick={e => e.stopPropagation()}>
                  <span title={c.can_shortlist ? undefined : `Already ${c.stage_label.toLowerCase()}`} style={c.can_shortlist ? undefined : { opacity: 0.35, pointerEvents: 'none' }}>
                    <Ck on={sel.has(c.application_id)} label={`Select ${c.code}`} onChange={() => toggle(c)} />
                  </span>
                </td>
                <td style={{ height: 52 }}>
                  <span className="t2">{c.rank}</span>
                </td>
                <td style={{ height: 52 }}>
                  <div className="row">
                    <Bl size={26} />
                    <b>{c.code}</b>
                  </div>
                </td>
                <td style={{ height: 52 }}>
                  <div className="row">
                    <b style={{ width: 20 }}>{c.score}</b>
                    <span style={{ width: 92, display: 'flex' }}>
                      <Bar value={c.score} thin />
                    </span>
                  </div>
                </td>
                <td style={{ height: 52 }}>
                  <Meter values={meter(c.must)} />
                </td>
                <td style={{ height: 52 }}>
                  <Meter values={meter(c.nice)} />
                </td>
                <td style={{ height: 52 }}>
                  {c.hidden_text ? (
                    <span className="t2">
                      <Tag tone="a" icon="shieldAlert">
                        Hidden text removed
                      </Tag>
                    </span>
                  ) : c.flags.includes('outdated_score') ? (
                    <span className="t2">
                      <Tag tone="b" icon="refresh">
                        Re-scoring required
                      </Tag>
                    </span>
                  ) : (
                    <span className="t2">{c.evidence ?? 'No direct evidence quoted'}</span>
                  )}
                </td>
                <td style={{ height: 52 }}>
                  <span className="ver">v{c.list_version ?? data.position.requirements_version}</span>
                </td>
              </tr>
            ))}
            {!rows.length && (
              <tr>
                <td colSpan={8} className="t2" style={{ height: 52, textAlign: 'center' }}>
                  No candidates match this filter.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <div className="panel" style={{ flexDirection: 'row', alignItems: 'center', padding: '12px 18px', gap: 14, borderColor: '#d8323b' }}>
        <b className="nw">{picked.length} selected</b>
        <span className="s13 t2">The AI only ranks. Shortlisting is your decision. Ties are ordered by must-have score, then upload time.</span>
        <span className="sp" />
        <Btn kind="q" disabled={!picked.length} why="Nothing selected" onClick={() => setSel(new Set())}>
          Clear
        </Btn>
        <Btn kind="p" disabled={!picked.length} why="Tick at least one candidate" onClick={() => setConfirm(true)}>
          Shortlist {picked.length} candidate{picked.length === 1 ? '' : 's'}
        </Btn>
      </div>

      {confirm && (
        <Dialog
          width={540}
          icon="personAdd"
          title={`Shortlist ${picked.length} candidate${picked.length === 1 ? '' : 's'}?`}
          sub={data.position.title}
          onClose={() => setConfirm(false)}
          footer={
            <>
              <Btn onClick={() => setConfirm(false)}>Cancel</Btn>
              <Btn kind="p" busy={busy} busyLabel="Shortlisting" onClick={() => void shortlist()}>
                Shortlist {picked.length} candidate{picked.length === 1 ? '' : 's'}
              </Btn>
            </>
          }
        >
          {picked.map(c => (
            <div key={c.application_id} className="in">
              <Bl size={28} />
              <b>{c.code}</b>
              <span className="sub grow">{c.evidence ?? ''}</span>
              <b>{c.score}</b>
            </div>
          ))}
          <Field label="Reason" optional>
            <Input value={reason} onChange={setReason} placeholder="Why these candidates?" />
          </Field>
          <Note tone="b" icon="eye">
            Names are revealed to you after shortlisting. Each reveal is recorded in the audit log.
          </Note>
        </Dialog>
      )}
    </>
  )
}
