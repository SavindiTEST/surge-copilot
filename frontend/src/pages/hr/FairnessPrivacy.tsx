import { useRef, useState } from 'react'
import api, { errorMessage } from '../../api'
import { useLoad, useToast } from '../../ui'
import { Btn, Dialog, Hd, Ic, Note, PageError, PageLoading, Panel, Seg, Select, Tag, Tile } from '../../ui/kit'
import type { IconName } from '../../ui/icons'

interface Settings {
  notice: { version: string; points: { title: string; text: string }[] }
  retention_months: number
  pending_consent_days: number
  can_edit: boolean
}

const HIDDEN: { icon: IconName; label: string }[] = [
  { icon: 'person', label: 'Name' },
  { icon: 'image', label: 'Photo' },
  { icon: 'cake', label: 'Age and date of birth' },
  { icon: 'wc', label: 'Gender' },
  { icon: 'school', label: 'University' },
  { icon: 'eventBusy', label: 'Graduation dates' },
]

type Months = '6' | '9' | '12'

/** Screen 33: the rules that keep screening fair and data private. */
export default function FairnessPrivacy() {
  const { data, error, loading, reload, setData } = useLoad<Settings>('/admin/settings')
  const [saved, setSaved] = useState(0)
  const [reading, setReading] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const toast = useToast()

  if (loading && !data) return <PageLoading />
  if (error || !data) return <PageError message={error ?? 'Unable to load the rules'} onRetry={reload} />

  const save = async (patch: Partial<Pick<Settings, 'retention_months' | 'pending_consent_days'>>) => {
    const before = data
    setData({ ...data, ...patch })
    try {
      await api.put('/admin/settings', patch)
      setSaved(n => n + 1)
      if (timer.current) clearTimeout(timer.current)
      timer.current = setTimeout(() => setSaved(0), 2000)
    } catch (e) {
      setData(before)
      toast(errorMessage(e), true)
    }
  }

  const months = String(data.retention_months) as Months
  const locked = !data.can_edit

  return (
    <>
      <Hd title="Fairness and privacy" ds="These rules apply to every position. Only the HR manager can change them.">
        <span key={saved} className="row t2 s13 fadein" style={{ gap: 7, opacity: saved ? 1 : 0, transition: 'opacity .4s' }} aria-live="polite">
          <Ic n="check" style={{ color: 'var(--g)' }} />
          Saved
        </span>
      </Hd>

      <div className="gr" style={{ gridTemplateColumns: '1fr 1fr', alignItems: 'start' }}>
        <Panel
          title="Hidden from scoring and screening"
          right={
            <Tag tone="g" icon="lock">
              Always on
            </Tag>
          }
          bodyStyle={{ display: 'flex', flexDirection: 'column', gap: 9 }}
        >
          {HIDDEN.map(h => (
            <div key={h.label} className="in" style={{ padding: '11px 14px' }} title="Locked: blind screening cannot be turned off">
              <Ic n={h.icon} style={{ fontSize: 21, color: '#ff8f96' }} />
              <b className="grow">{h.label}</b>
              <span className="sub">Hidden until shortlisted</span>
              <Ic n="lock" style={{ fontSize: 19, color: '#fff' }} />
            </div>
          ))}
          <div className="in" style={{ padding: '11px 14px' }} title="Locked: the hidden-text check cannot be turned off">
            <Tile tone="a" icon="shieldAlert" style={{ width: 34, height: 34 }} />
            <div className="grow">
              <div className="ttl">Check for hidden text</div>
              <div className="sub">White text, tiny text and instructions to the AI</div>
            </div>
            <span className="sub nw">Always on</span>
          </div>
          <div className="sub">Identity details are stored apart from the profile and never reach the scoring step.</div>
        </Panel>

        <div className="col" style={{ gap: 13 }}>
          <Panel title="Default retention for new positions" right={locked ? <Tag icon="lock">HR manager only</Tag> : undefined}>
            <div style={locked ? { pointerEvents: 'none', opacity: 0.75 } : undefined}>
              <Seg<Months>
                label="Default retention"
                value={months}
                onChange={v => save({ retention_months: Number(v) })}
                options={[
                  { value: '6', label: '6 months' },
                  { value: '9', label: '9 months' },
                  { value: '12', label: '12 months' },
                ]}
              />
            </div>
            <div className="t2 s13" style={{ marginTop: 4 }}>
              Counted from the day a position closes. Each position can set its own, and bulk uploads inherit it. The same figure appears in the AI-use notice.
            </div>
          </Panel>

          <Panel title="Pending consent">
            <div className="row">
              <span className="grow t2">Delete if no reply after</span>
              <Select
                value={String(data.pending_consent_days)}
                ariaLabel="Delete if no reply after"
                style={{ width: 135, ...(locked ? { pointerEvents: 'none', opacity: 0.75 } : {}) }}
                onChange={v => save({ pending_consent_days: Number(v) })}
                options={['7', '14', '30'].map(d => ({ value: d, label: `${d} days` }))}
              />
            </div>
          </Panel>

          <div className="panel" style={{ flexDirection: 'row', alignItems: 'center', gap: 14, padding: '15px 18px' }}>
            <Tile tone="b" icon="drafts" />
            <div className="grow">
              <div className="ttl">AI-use notice, version {data.notice.version}</div>
              <div className="sub">Shared with candidates before their CV is processed</div>
            </div>
            <Btn sm onClick={() => setReading(true)}>
              Read it
            </Btn>
          </div>

          <div className="panel" style={{ flexDirection: 'row', alignItems: 'center', gap: 14, padding: '15px 18px' }}>
            <Tile tone="g" icon="robot" />
            <div className="grow">
              <div className="ttl">The AI never decides</div>
              <div className="sub">It ranks, explains and drafts. People shortlist, reject and hire.</div>
            </div>
          </div>
        </div>
      </div>

      {reading && (
        <Dialog
          width={560}
          icon="drafts"
          tone="b"
          title={`AI-use notice, version ${data.notice.version}`}
          sub="Shared with candidates before their CV is processed"
          onClose={() => setReading(false)}
          footer={<Btn onClick={() => setReading(false)}>Close</Btn>}
        >
          <div className="col" style={{ gap: 12 }}>
            {data.notice.points.map(p => (
              <div key={p.title}>
                <div className="ttl">{p.title}</div>
                <div className="sub" style={{ lineHeight: 1.55 }}>
                  {p.title.toLowerCase().includes('keep') ? `${p.text.replace(/6[–-]12 months/, `${data.retention_months} months`)}` : p.text}
                </div>
              </div>
            ))}
          </div>
          <Note tone="b" icon="info">
            Every candidate's consent records the version they received.
          </Note>
        </Dialog>
      )}
    </>
  )
}
