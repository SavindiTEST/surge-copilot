import { useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import api, { errorMessage } from '../../api'
import { useLoad, useToast } from '../../ui'
import { Btn, Chip, CountUp, Dialog, Field, Hd, Ic, Input, Note, PageError, PageLoading, Panel, Paper, Select, Shimmer } from '../../ui/kit'

interface Diff {
  code: string
  ai_rank: number
  consensus_rank: number
  gap: number
  reason: string | null
  action: string | null
  application_id: string | null
  /** The CV the AI put where the recruiters had this one. */
  versus: { code: string; application_id: string } | null
}

interface Run {
  id: string
  position: { id: string; title: string }
  created_at: string
  sample_size: number
  recruiters: { label: string }[]
  metrics: { spearman: number; overlap: number; k: number; overlap_target?: number; points: { code: string; ai_rank: number; consensus_rank: number }[]; requirements_version?: number }
  thresholds: { spearman: number }
  differences: Diff[]
}

interface Latest {
  current: Run | null
}

interface SampleItem {
  application_id: string
  code: string
  latest_role: string | null
  skills: string[]
}

const ACTIONS = ['Synonym added to the list', 'Weighting reviewed', 'Evidence check tightened', 'Noted, no change']

function TopList({ title, codes, other }: { title: string; codes: string[]; other: string[] }) {
  return (
    <Panel title={title}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
        {codes.map((code, i) => (
          <span key={code} className="in" style={{ padding: '7px 11px', gap: 8, fontSize: 13.5 }}>
            <span className="t3">{i + 1}</span>
            {code}
            <span style={{ color: other.includes(code) ? 'var(--g)' : 'var(--a)', fontSize: 16, display: 'flex' }}>
              <Ic n={other.includes(code) ? 'checkCircle' : 'alertCircle'} />
            </span>
          </span>
        ))}
      </div>
    </Panel>
  )
}

/** One side of the comparison: the ranks and the blinded CV. */
function CvColumn({ applicationId, code, ranks }: { applicationId: string; code: string; ranks?: { ai_rank: number; consensus_rank: number } }) {
  const navigate = useNavigate()
  const { data, error } = useLoad<{ pages: string[] }>(`/candidates/${applicationId}/blinded`)

  return (
    <div className="col" style={{ gap: 9, minWidth: 0 }}>
      <div className="row">
        <div className="grow">
          <div className="ttl">{code}</div>
          {ranks && (
            <div className="sub">
              Recruiters ranked it {ranks.consensus_rank}, HireLens {ranks.ai_rank}
            </div>
          )}
        </div>
        <Btn sm arrow onClick={() => navigate(`/hr/candidates/${applicationId}/evidence`)}>
          Evidence
        </Btn>
      </div>
      <div style={{ height: 360, overflowY: 'auto' }}>
        {error ? <Note tone="r">{error}</Note> : data ? <Paper text={data.pages.join('\n')} /> : <Shimmer lines={8} />}
      </div>
    </div>
  )
}

/** First comparison: two recruiters rank a sample of scored CVs. */
function StartDialog({ positionId, onClose, onDone }: { positionId: string; onClose: () => void; onDone: () => void }) {
  const toast = useToast()
  const { data, error } = useLoad<{ items: SampleItem[] }>(`/validation/positions/${positionId}/sample`, { size: 10 })
  const [names, setNames] = useState(['', ''])
  const [ranks, setRanks] = useState<Record<string, [string, string]>>({})
  const [busy, setBusy] = useState(false)
  const items = data?.items ?? []

  const valid = (r: 0 | 1) => {
    const values = items.map(i => Number(ranks[i.application_id]?.[r]))
    return values.every(v => Number.isInteger(v) && v >= 1 && v <= items.length) && new Set(values).size === items.length
  }

  const submit = async () => {
    setBusy(true)
    try {
      const order = (r: 0 | 1) => [...items].sort((a, b) => Number(ranks[a.application_id][r]) - Number(ranks[b.application_id][r])).map(i => i.application_id)
      await api.post('/validation', {
        position_id: positionId,
        sample: items.map(i => i.application_id),
        recruiters: [0, 1].map(r => ({ label: names[r].trim() || `Recruiter ${'AB'[r]}`, ranking: order(r as 0 | 1) })),
      })
      toast('Comparison saved')
      onDone()
    } catch (err) {
      toast(errorMessage(err, 'Unable to run the comparison'), true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      width={620}
      icon="scale"
      tone="b"
      title="Compare with two recruiters"
      sub="Each recruiter ranks the same sample of CVs, 1 being the best."
      onClose={onClose}
      footer={
        <>
          <Btn onClick={onClose}>Cancel</Btn>
          <Btn kind="p" busy={busy} busyLabel="Comparing" disabled={!items.length || !valid(0) || !valid(1)} why="Give every CV a different rank for both recruiters" onClick={() => void submit()}>
            Run comparison
          </Btn>
        </>
      }
    >
      {error && <Note tone="r">{error}</Note>}
      <div className="row">
        {[0, 1].map(r => (
          <Field key={r} label={`Recruiter ${'AB'[r]}`} style={{ flex: 1 }}>
            <Input value={names[r]} onChange={v => setNames(n => (r ? [n[0], v] : [v, n[1]]))} placeholder="Name" />
          </Field>
        ))}
      </div>
      <div style={{ maxHeight: 320, overflowY: 'auto' }}>
        <table>
          <thead>
            <tr>
              <th>CV</th>
              <th>Latest role</th>
              <th style={{ width: 90 }}>A ranks</th>
              <th style={{ width: 90 }}>B ranks</th>
            </tr>
          </thead>
          <tbody>
            {items.map(i => (
              <tr key={i.application_id}>
                <td>
                  <b>{i.code}</b>
                </td>
                <td className="t2">{i.latest_role ?? ''}</td>
                {[0, 1].map(r => (
                  <td key={r}>
                    <Input
                      value={ranks[i.application_id]?.[r] ?? ''}
                      onChange={v =>
                        setRanks(x => {
                          const cur = x[i.application_id] ?? ['', '']
                          return { ...x, [i.application_id]: r ? [cur[0], v.replace(/\D/g, '')] : [v.replace(/\D/g, ''), cur[1]] }
                        })
                      }
                      ariaLabel={`Recruiter ${'AB'[r]} rank for ${i.code}`}
                      style={{ height: 32, width: 64 }}
                    />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Dialog>
  )
}

export default function Check() {
  const { id = '' } = useParams()
  const navigate = useNavigate()
  const toast = useToast()
  const { data, error, loading, reload, setData } = useLoad<Latest>('/validation', { position_id: id })
  const { data: position } = useLoad<{ title: string; requirements_version: number }>(`/positions/${id}`)
  const [busy, setBusy] = useState(false)
  const [start, setStart] = useState(false)
  const [pair, setPair] = useState<Diff | null>(null)
  const run = data?.current ?? null
  const k = run?.metrics.k ?? 5

  if (loading && !data) return <PageLoading />
  if (error) return <PageError message={error} onRetry={reload} />

  const back = { label: 'Ranking', to: `/hr/positions/${id}/ranking` }

  if (!run)
    return (
      <>
        <Hd back={back} title="Does the AI agree with our recruiters?" ds={`${position?.title ?? ''}. No comparison has been run yet.`}>
          <Btn kind="p" icon="scale" onClick={() => setStart(true)}>
            Start a comparison
          </Btn>
        </Hd>
        <Note tone="b" icon="info">
          Two experienced recruiters rank a sample of scored CVs first. HireLens then compares their order with its own: top-5 overlap and rank correlation, with every difference listed.
        </Note>
        {start && <StartDialog positionId={id} onClose={() => setStart(false)} onDone={() => { setStart(false); reload() }} />}
      </>
    )

  const target = run.metrics.overlap_target ?? Math.ceil(k * 0.8)
  const byConsensus = [...run.metrics.points].sort((a, b) => a.consensus_rank - b.consensus_rank).slice(0, k).map(p => p.code)
  const byAi = [...run.metrics.points].sort((a, b) => a.ai_rank - b.ai_rank).slice(0, k).map(p => p.code)
  const overlapOk = run.metrics.overlap >= target
  const rhoOk = run.metrics.spearman >= run.thresholds.spearman
  const version = run.metrics.requirements_version ?? position?.requirements_version
  const stale = position && version && version !== position.requirements_version

  const retest = async () => {
    setBusy(true)
    try {
      await api.post(`/validation/${run.id}/retest`)
      toast('Re-tested against the current ranking')
      reload()
    } catch (err) {
      toast(errorMessage(err, 'Unable to re-test'), true)
    } finally {
      setBusy(false)
    }
  }

  const setAction = async (code: string, action: string) => {
    setData(d => (d?.current ? { ...d, current: { ...d.current, differences: d.current.differences.map(x => (x.code === code ? { ...x, action } : x)) } } : d))
    try {
      await api.post(`/validation/${run.id}/actions`, { code, action })
    } catch (err) {
      toast(errorMessage(err, 'Unable to save'), true)
    }
  }

  return (
    <>
      <Hd back={back} title="Does the AI agree with our recruiters?" ds={`${run.sample_size} sample CVs, ranked by ${run.recruiters.length === 2 ? 'two' : run.recruiters.length} experienced recruiter${run.recruiters.length === 1 ? '' : 's'} first, then by HireLens.`}>
        <Btn icon="refresh" busy={busy} busyLabel="Re-testing" onClick={() => void retest()}>
          Re-test
        </Btn>
      </Hd>
      <div className="kpis" style={{ gridTemplateColumns: 'repeat(3,1fr)' }}>
        <div className="kpi">
          <div>
            <div className="k">Top-{k} overlap</div>
            <div className="n">
              <CountUp key={run.id} value={run.metrics.overlap} /> of {k}
            </div>
            <div className="d" style={{ marginBottom: 8 }}>
              Target: at least {target}
            </div>
            {overlapOk ? <Chip tone="g">Meets target</Chip> : <Chip tone="a">Below target</Chip>}
          </div>
        </div>
        <div className="kpi">
          <div>
            <div className="k">Rank correlation</div>
            <div className="n">
              <CountUp key={run.id} value={run.metrics.spearman} decimals={2} />
            </div>
            <div className="d" style={{ marginBottom: 8 }}>
              Target: {run.thresholds.spearman.toFixed(2)} or higher
            </div>
            {rhoOk ? <Chip tone="g">Meets target</Chip> : <Chip tone="a">Below target</Chip>}
          </div>
        </div>
        <div className="kpi">
          <div>
            <div className="k">Last tested</div>
            <div className="n">{new Date(run.created_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}</div>
            <div className="d" style={{ marginBottom: 8 }}>
              Skills list v{version}, {run.recruiters.length} recruiter{run.recruiters.length === 1 ? '' : 's'}
            </div>
            {stale ? <Chip tone="a">List changed since. Re-test</Chip> : <Chip tone="b">Re-test after any list change</Chip>}
          </div>
        </div>
      </div>
      <div className="panel">
        <div className="ph">
          <span className="tile s">
            <Ic n="compareArrows" />
          </span>
          <h3>Where they differed</h3>
          <span className="sp" />
          <span className="s13 t2">
            {run.differences.length} of {run.sample_size} CVs
          </span>
        </div>
        <table>
          <thead>
            <tr>
              <th>Sample</th>
              <th>Recruiters' rank</th>
              <th>AI rank</th>
              <th>Gap</th>
              <th>Likely reason</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>
            {run.differences.map(d => {
              const signed = d.ai_rank - d.consensus_rank
              return (
                <tr
                  key={d.code}
                  className="c"
                  onClick={() => {
                    if (!d.application_id) return toast('This CV has since been deleted', true)
                    if (d.versus) setPair(d)
                    else navigate(`/hr/candidates/${d.application_id}/evidence`)
                  }}
                >
                  <td style={{ height: 46 }}>
                    <b>{d.code}</b>
                  </td>
                  <td style={{ height: 46 }}>{d.consensus_rank}</td>
                  <td style={{ height: 46 }}>{d.ai_rank}</td>
                  <td style={{ height: 46 }}>
                    <Chip tone={Math.abs(signed) >= 6 ? 'a' : 'n'} icon={Math.abs(signed) >= 6 ? undefined : 'info'}>
                      {signed > 0 ? '+' : ''}
                      {signed} place{Math.abs(signed) === 1 ? '' : 's'}
                    </Chip>
                  </td>
                  <td style={{ height: 46 }}>
                    <span className="t2">{d.reason ?? 'Not known yet'}</span>
                  </td>
                  <td style={{ height: 46 }} onClick={e => e.stopPropagation()}>
                    <Select value={d.action ?? ''} onChange={v => void setAction(d.code, v)} placeholder="Choose an action" ariaLabel={`Action for ${d.code}`} options={ACTIONS.map(a => ({ value: a, label: a }))} style={{ width: 220 }} />
                  </td>
                </tr>
              )
            })}
            {!run.differences.length && (
              <tr>
                <td colSpan={6} className="t2" style={{ height: 46, textAlign: 'center' }}>
                  The AI and the recruiters ranked every CV within a place of each other.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <div className="gr" style={{ gridTemplateColumns: '1fr 1fr' }}>
        <TopList title={`Recruiters' top ${k}`} codes={byConsensus} other={byAi} />
        <TopList title={`HireLens top ${k}`} codes={byAi} other={byConsensus} />
      </div>
      {pair?.application_id && pair.versus && (
        <Dialog
          width={880}
          icon="compareArrows"
          tone="b"
          title={`${pair.code} and ${pair.versus.code}, side by side`}
          sub={`HireLens put ${pair.versus.code} where the recruiters had ${pair.code}.`}
          onClose={() => setPair(null)}
          footer={<Btn onClick={() => setPair(null)}>Close</Btn>}
        >
          <div className="gr" style={{ gridTemplateColumns: '1fr 1fr', gap: 14 }}>
            <CvColumn applicationId={pair.application_id} code={pair.code} ranks={pair} />
            <CvColumn applicationId={pair.versus.application_id} code={pair.versus.code} ranks={run.metrics.points.find(p => p.code === pair.versus?.code)} />
          </div>
        </Dialog>
      )}
    </>
  )
}
