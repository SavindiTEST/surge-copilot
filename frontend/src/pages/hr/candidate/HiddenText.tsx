import { useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import api, { errorMessage } from '../../../api'
import type { CandidateDetail } from '../../../lib/candidate'
import { useLoad, useToast } from '../../../ui'
import { Btn, Dialog, Field, Hd, Note, PageError, PageLoading, Panel, Rd, TextArea } from '../../../ui/kit'

interface ScanDetail {
  document_id: string
  application_id: string
  code: string
  position: { id: string; title: string }
  pages: { page: number; lines: string[] }[]
  hidden_runs: { text: string; reason: string; page: number | null; words: number }[]
  findings: { type: string; found: boolean }[]
  score_used: number | null
  score_with_hidden: number | null
  status: string
}

const TYPE: Record<string, string> = {
  white_on_white: 'White text on a white background',
  micro_text: 'Text too small to read',
  off_page: 'Text placed off the page',
}

const REASONS = ['The hidden words are an instruction to the AI', 'The CV looks copied or made up', 'I need to ask the candidate about it', 'Another reason']

function Lines({ lines, removed }: { lines: string[]; removed?: string[] }) {
  // Show headings as h5 and put removed text after the section it sat in.
  const out: React.ReactNode[] = []
  lines.forEach((line, i) => {
    const t = line.trim()
    const m = t.match(/^([A-Z][A-Z &]{2,30}):\s*(.*)$/)
    if (m) {
      out.push(<h5 key={`h${i}`} style={i === 0 ? { marginTop: 4 } : undefined}>{m[1]}</h5>)
      if (m[2]) out.push(<div key={`t${i}`}>{m[2]}</div>)
    } else if (t.length < 40 && t === t.toUpperCase() && /[A-Z]{3}/.test(t)) out.push(<h5 key={`h${i}`}>{t}</h5>)
    else out.push(<div key={`t${i}`}>{t.split(/(█+)/).map((p, j) => (/^█+$/.test(p) ? <u key={j} style={{ width: 120 }} /> : p))}</div>)
    if (removed && i === Math.min(lines.length - 1, Math.max(1, Math.floor(lines.length * 0.6))))
      removed.forEach((r, k) =>
        out.push(
          <div key={`r${k}`} className="fade-in" style={{ border: '1.3px dashed #cf9a1f', background: '#ffe39a', borderRadius: 8, padding: '10px 12px', margin: '12px 0', boxShadow: '0 0 18px rgba(255,200,60,.6)' }}>
            <b>Removed:</b> "{r}"
          </div>,
        ),
      )
  })
  return <>{out}</>
}

export default function HiddenText() {
  const { id = '' } = useParams()
  const navigate = useNavigate()
  const toast = useToast()
  const { data: candidate, error: cErr } = useLoad<CandidateDetail>(`/candidates/${id}`)
  const docId = candidate?.cv?.id
  const { data, error, loading, reload } = useLoad<ScanDetail>(docId ? `/scans/${docId}` : null)
  const [aside, setAside] = useState(false)
  const [reason, setReason] = useState(REASONS[0])
  const [other, setOther] = useState('')
  const [busy, setBusy] = useState<'keep' | 'aside' | null>(null)

  if (cErr) return <PageError message={cErr} />
  if (candidate && !docId) return <PageError message="This candidate has no CV yet." />
  if ((loading && !data) || !candidate) return <PageLoading />
  if (error || !data) return <PageError message={error ?? 'No hidden-text check for this CV'} onRetry={reload} />

  const runs = data.hidden_runs
  const instruction = data.findings.find(f => f.type === 'instruction')?.found
  const first = runs[0]
  const lines = data.pages.flatMap(p => p.lines)
  const safe = data.score_used ?? candidate.score?.score ?? null
  const back = `/hr/positions/${data.position.id}/ranking`

  const decide = async (action: 'keep' | 'aside') => {
    setBusy(action)
    try {
      const note = action === 'aside' ? (reason === 'Another reason' ? other.trim() : reason) : 'Kept in ranking after checking the hidden text'
      await api.post(`/scans/${data.document_id}/review`, { action: action === 'keep' ? 'reviewed' : 'escalated', note })
      toast(action === 'keep' ? `${data.code} kept in the ranking. Saved in the audit log` : `${data.code} set aside. Your reason was saved`)
      navigate(back)
    } catch (err) {
      toast(errorMessage(err, 'Unable to save your decision'), true)
    } finally {
      setBusy(null)
    }
  }

  return (
    <>
      <Hd back={{ label: 'Ranking', to: back }} title={`Hidden text in ${data.code}`} ds="This CV contained words a person cannot see. They were removed before the AI read it." />
      <Note tone="g" icon="shield">
        <b>The score is safe.</b> The AI never read the hidden words. The score is {safe ?? 'unchanged'}
        {data.score_with_hidden != null && data.score_with_hidden !== safe ? ` without them; they would have made it ${data.score_with_hidden}` : ' with or without them'}. Nothing was rejected automatically.
        {data.status !== 'open' && <> You already {data.status === 'reviewed' ? 'kept it in the ranking' : 'set it aside'}.</>}
      </Note>
      <div className="gr" style={{ gridTemplateColumns: '1fr 1fr 284px', alignItems: 'stretch' }}>
        <Panel title="What a person sees">
          <div className="paper" style={{ minHeight: 380 }}>
            <Lines lines={lines} />
          </div>
        </Panel>
        <Panel title="What was hidden">
          <div className="paper" style={{ minHeight: 380 }}>
            <Lines lines={lines} removed={runs.map(r => r.text)} />
          </div>
        </Panel>
        <div className="col" style={{ gap: 13 }}>
          <Panel title="Details">
            <div style={{ padding: '2px 0' }}>
              <div className="sub">Type</div>
              <b>{[...new Set(runs.map(r => TYPE[r.reason] ?? 'Hidden text'))].join(', ') || 'Hidden text'}</b>
            </div>
            <div style={{ padding: '2px 0' }}>
              <div className="sub">Where</div>
              <b>{first?.page ? `Page ${first.page}` : 'In the file'}</b>
            </div>
            <div style={{ padding: '2px 0' }}>
              <div className="sub">Text size</div>
              <b>{runs.some(r => r.reason === 'micro_text') ? '1 point' : 'Normal size, hidden by colour'}</b>
            </div>
            <div style={{ padding: '2px 0' }}>
              <div className="sub">Looks like</div>
              <b>{instruction ? 'An instruction to the AI' : 'Extra keywords to raise the score'}</b>
            </div>
          </Panel>
          <Panel title="Your decision">
            <div className="sub">Your choice is saved in the audit log.</div>
            <Btn kind="p" full busy={busy === 'keep'} busyLabel="Saving" onClick={() => void decide('keep')}>
              Keep in ranking
            </Btn>
            <Btn full onClick={() => setAside(true)}>
              Set aside, with a reason
            </Btn>
          </Panel>
        </div>
      </div>

      {aside && (
        <Dialog
          icon="pauseCircle"
          tone="a"
          title={`Set ${data.code} aside?`}
          sub="The CV stays in the ranking with a clear label. Nothing is deleted or hidden."
          onClose={() => setAside(false)}
          footer={
            <>
              <Btn onClick={() => setAside(false)}>Cancel</Btn>
              <Btn kind="p" busy={busy === 'aside'} busyLabel="Saving" disabled={reason === 'Another reason' && other.trim().length < 5} why="Write the reason" onClick={() => void decide('aside')}>
                Set aside
              </Btn>
            </>
          }
        >
          <div className="col" style={{ gap: 8 }}>
            {REASONS.map(r => (
              <div key={r} className="in c" role="radio" aria-checked={reason === r} tabIndex={0} onClick={() => setReason(r)} onKeyDown={e => e.key === 'Enter' && setReason(r)}>
                <Rd on={reason === r} />
                {r}
              </div>
            ))}
          </div>
          {reason === 'Another reason' && (
            <Field label="Reason">
              <TextArea value={other} onChange={setOther} height={70} placeholder="At least 5 characters" />
            </Field>
          )}
        </Dialog>
      )}
    </>
  )
}
