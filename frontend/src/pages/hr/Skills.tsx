import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import api, { errorMessage } from '../../api'
import { useLoad, useSync, useToast } from '../../ui'
import { Btn, CheckLine, Dialog, Hd, Ic, Note, PageError, PageLoading, Tag, TextArea } from '../../ui/kit'

type Kind = 'must_have' | 'nice_to_have'
type Importance = 'high' | 'medium' | 'low'

interface Item {
  key: string
  id: string | null
  skill_name: string
  requirement_type: Kind
  importance: Importance
  points?: number | null
  source?: string | null
}

interface SkillsData {
  position: { id: string; title: string; reference: string | null; description: string; status: string; requirements_version: number }
  state: 'locked' | 'approved' | 'approved_with_draft'
  current: { version: number; status: string; saved_at: string | null; saved_by: string | null; items: Item[] }
  approved: { version: number } | null
  total_cvs: number
  versions?: { is_current: boolean; method: 'ai' | 'rules' | 'hr' }[]
}

const TOTAL: Record<Kind, number> = { must_have: 80, nice_to_have: 20 }
const WEIGHT: Record<Importance, number> = { high: 3, medium: 2, low: 1 }

const newKey = () => `new-${Math.random().toString(36).slice(2, 10)}`
const escapeRx = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Splits a group's points by importance when the list has none yet. */
function withPoints(items: Item[]): Item[] {
  const out = items.map(i => ({ ...i }))
  for (const kind of ['must_have', 'nice_to_have'] as Kind[]) {
    const group = out.filter(i => i.requirement_type === kind)
    if (!group.length || group.every(i => i.points != null)) continue
    const w = group.map(i => WEIGHT[i.importance] ?? 2)
    const sum = w.reduce((a, b) => a + b, 0)
    let left = TOTAL[kind]
    group.forEach((item, index) => {
      item.points = index === group.length - 1 ? left : Math.round((w[index] / sum) * TOTAL[kind])
      left -= item.points
    })
  }
  return out
}

/** Keeps a group at its total: the other rows share the difference. */
function rebalance(items: Item[], kind: Kind, changedKey?: string): Item[] {
  const out = items.map(i => ({ ...i }))
  const group = out.filter(i => i.requirement_type === kind)
  if (!group.length) return out
  const fixed = group.find(i => i.key === changedKey)
  const others = group.filter(i => i !== fixed)
  const target = TOTAL[kind] - (fixed ? Math.min(TOTAL[kind], fixed.points ?? 0) : 0)
  if (fixed) fixed.points = Math.min(TOTAL[kind], fixed.points ?? 0)
  if (!others.length) {
    if (fixed) fixed.points = TOTAL[kind]
    return out
  }
  const current = others.reduce((a, i) => a + (i.points ?? 0), 0)
  let left = target
  others.forEach((item, index) => {
    const share =
      index === others.length - 1 ? left : current > 0 ? Math.round(((item.points ?? 0) / current) * target) : Math.round(target / others.length)
    item.points = Math.max(0, Math.min(left, share))
    left -= item.points
  })
  return out
}

function sourceFor(description: string, skill: string): string | null {
  const words = skill
    .toLowerCase()
    .split(/[^a-z0-9+#.]+/)
    .filter(w => w.length > 1 && !['or', 'and', 'the', 'of'].includes(w))
  for (const clause of description.replace(/\s+/g, ' ').split(/(?<=[.;!?])\s+/)) {
    const lower = clause.toLowerCase()
    const hit = words.find(w => lower.includes(w))
    if (!hit) continue
    const parts = clause.replace(/[.;!?]+$/, '').split(' ')
    const at = parts.findIndex(p => p.toLowerCase().includes(hit))
    return parts.slice(Math.max(0, at - 4), at + 1).join(' ').replace(/^[,\s]+|[,\s]+$/g, '')
  }
  return null
}

function highlight(text: string, items: Item[]): ReactNode[] {
  const terms = [
    ...new Set(
      items
        .flatMap(i => [i.skill_name, ...i.skill_name.split(/\s*(?:\/|:|\bor\b|\band\b|\(|\))\s*/i)])
        .map(t => t.trim())
        .filter(t => t.length >= 2 && text.toLowerCase().includes(t.toLowerCase())),
    ),
  ].sort((a, b) => b.length - a.length)
  if (!terms.length) return [text]
  const re = new RegExp(`(${terms.map(escapeRx).join('|')})`, 'gi')
  return text.split(re).map((part, i) => (i % 2 ? <span key={i} className="hl">{part}</span> : <Fragment key={i}>{part}</Fragment>))
}

/** Counts up or down to the new value. */
function useCount(value: number) {
  const [shown, setShown] = useState(value)
  const from = useRef(value)
  useEffect(() => {
    const start = performance.now()
    const a = from.current
    let raf = 0
    const step = (t: number) => {
      const p = Math.min(1, (t - start) / 300)
      setShown(Math.round(a + (value - a) * p))
      if (p < 1) raf = requestAnimationFrame(step)
      else from.current = value
    }
    raf = requestAnimationFrame(step)
    return () => cancelAnimationFrame(raf)
  }, [value])
  return shown
}

function Points({ value }: { value: number }) {
  return <span className="s13 t2">{useCount(value)} points</span>
}

export default function Skills() {
  const { id = '' } = useParams()
  const navigate = useNavigate()
  const location = useLocation()
  const toast = useToast()
  const { data, error, loading, reload, setData } = useLoad<SkillsData>(`/positions/${id}/skills`)
  const [items, setItems] = useState<Item[]>([])
  const [dirty, setDirty] = useState(false)
  const [editing, setEditing] = useState<string | null>(null)
  const [drag, setDrag] = useState<string | null>(null)
  const [leaving, setLeaving] = useState<string | null>(null)
  const [busy, setBusy] = useState<'save' | 'approve' | null>(null)
  const [confirm, setConfirm] = useState(false)
  const [checked, setChecked] = useState(false)
  // HR-02: an approved list is read-only until HR starts a new version (HR-13).
  const [unlocked, setUnlocked] = useState(false)
  const [jobText, setJobText] = useState<string | null>(null)
  const [savingJob, setSavingJob] = useState(false)
  const locked = data?.state === 'approved' && !unlocked
  const fresh = Boolean((location.state as { fresh?: boolean } | null)?.fresh)

  useSync(data, next => {
    if (!next) return
    setItems(withPoints(next.current.items).map(i => ({ ...i, source: i.source ?? sourceFor(next.position.description ?? '', i.skill_name) })))
    setDirty(false)
  })

  const change = (next: Item[]) => {
    setItems(next)
    setDirty(true)
  }

  const group = (kind: Kind) => items.filter(i => i.requirement_type === kind)
  const sum = (kind: Kind) => group(kind).reduce((a, i) => a + (i.points ?? 0), 0)

  const setPoints = (key: string, kind: Kind, raw: string) => {
    const n = Math.max(0, Math.min(TOTAL[kind], Math.round(Number(raw.replace(/\D/g, '')) || 0)))
    change(rebalance(items.map(i => (i.key === key ? { ...i, points: n } : i)), kind, key))
  }

  const rename = (key: string, name: string) => change(items.map(i => (i.key === key ? { ...i, skill_name: name } : i)))

  const remove = (item: Item) => {
    setLeaving(item.key)
    setTimeout(() => {
      const before = items
      const next = rebalance(
        items.filter(i => i.key !== item.key),
        item.requirement_type,
      )
      change(next)
      setLeaving(null)
      toast(`${item.skill_name || 'Skill'} removed`, {
        undo: () => {
          setItems(before)
          setDirty(true)
        },
        ms: 6000,
      })
    }, 200)
  }

  const add = (kind: Kind) => {
    const key = newKey()
    const others = group(kind)
    const share = others.length ? Math.round(TOTAL[kind] / (others.length + 1)) : TOTAL[kind]
    const next = rebalance(
      [...items, { key, id: null, skill_name: '', requirement_type: kind, importance: kind === 'must_have' ? 'medium' : 'low', points: share, source: null }],
      kind,
      key,
    )
    change(next)
    setEditing(key)
  }

  const drop = (target: Item) => {
    if (!drag || drag === target.key) return setDrag(null)
    const moving = items.find(i => i.key === drag)
    if (!moving) return setDrag(null)
    const kind = target.requirement_type
    const rest = items.filter(i => i.key !== drag)
    const at = rest.findIndex(i => i.key === target.key)
    let next = [...rest.slice(0, at), { ...moving, requirement_type: kind }, ...rest.slice(at)]
    if (moving.requirement_type !== kind) {
      next = rebalance(rebalance(next, kind), moving.requirement_type)
    }
    change(next)
    setDrag(null)
  }

  const payload = () => items.filter(i => i.skill_name.trim()).map(({ key, id: itemId, skill_name, requirement_type, importance, points, source }) => ({ key, id: itemId, skill_name: skill_name.trim(), requirement_type, importance, points, source }))

  const save = async (quiet = false): Promise<boolean> => {
    setBusy('save')
    try {
      const { data: next } = await api.put<SkillsData>(`/positions/${id}/skills`, { items: payload() })
      setData(next)
      if (!quiet) toast('Draft saved')
      return true
    } catch (err) {
      toast(errorMessage(err, 'Unable to save the list'), true)
      return false
    } finally {
      setBusy(null)
    }
  }

  const saveJob = async () => {
    if (jobText === null) return
    setSavingJob(true)
    try {
      await api.patch(`/positions/${id}`, { description: jobText })
      setJobText(null)
      toast(data?.state === 'locked' ? 'Job description saved' : 'Saved. Approve the list again to use the new version.')
      reload()
    } catch (err) {
      toast(errorMessage(err, 'Unable to save the job description'), true)
    } finally {
      setSavingJob(false)
    }
  }

  const approve = async () => {
    setBusy('approve')
    try {
      if ((dirty || data?.current.status !== 'draft') && !(await save(true))) return
      setBusy('approve')
      await api.post(`/positions/${id}/approve`)
      toast('Skills list approved')
      // A new version of a used list: HR re-scores from the ranking when ready.
      navigate(data?.state === 'approved_with_draft' ? `/hr/positions/${id}/ranking` : `/hr/upload?position=${id}`)
    } catch (err) {
      toast(errorMessage(err, 'Unable to approve the list'), true)
      reload()
    } finally {
      setBusy(null)
    }
  }

  const description = data?.position.description ?? ''
  const marked = useMemo(() => highlight(description, items), [description, items])

  if (loading && !data) return <PageLoading />
  if (error || !data) return <PageError message={error ?? 'Position not found'} onRetry={reload} />

  const isDraft = data.current.status === 'draft' || dirty
  const version = dirty && data.current.status !== 'draft' ? data.current.version + 1 : data.current.version
  const named = items.filter(i => i.skill_name.trim())
  const mustCount = named.filter(i => i.requirement_type === 'must_have').length
  const niceCount = named.filter(i => i.requirement_type === 'nice_to_have').length
  const canApprove = isDraft && mustCount > 0
  const empty = items.some(i => !i.skill_name.trim())

  const list = (kind: Kind, title: string) => (
    <div className="panel">
      <div className="ph">
        <h3>{title}</h3>
        <span className="sp" />
        <Points value={sum(kind)} />
      </div>
      <div className={`pb${fresh ? ' stagger' : ''}`}>
        {group(kind).map(item => (
          <div
            key={item.key}
            className="in"
            style={{
              padding: '9px 11px',
              gap: 10,
              transition: 'opacity .2s, max-height .2s, transform .2s, box-shadow .2s',
              ...(leaving === item.key ? { opacity: 0, maxHeight: 0, paddingTop: 0, paddingBottom: 0, overflow: 'hidden' } : { maxHeight: 80 }),
              ...(drag === item.key ? { transform: 'scale(1.02)', boxShadow: '0 12px 30px rgba(0,0,0,.45)', opacity: 0.85 } : null),
            }}
            onDragOver={e => drag && e.preventDefault()}
            onDrop={() => drop(item)}
          >
            <span
              draggable={!locked}
              onDragStart={e => {
                e.dataTransfer.effectAllowed = 'move'
                setDrag(item.key)
              }}
              onDragEnd={() => setDrag(null)}
              style={{ cursor: 'grab', display: 'flex' }}
              aria-label="Drag to reorder"
            >
              <Ic n="dragHandle" />
            </span>
            <div className="grow">
              {editing === item.key && !locked ? (
                <input
                  className="ttl"
                  autoFocus
                  value={item.skill_name}
                  placeholder="Name the skill"
                  aria-label="Skill name"
                  style={{ background: 'transparent', border: 0, outline: 0, color: '#fff', width: '100%', padding: 0, font: 'inherit', fontWeight: 600 }}
                  onChange={e => rename(item.key, e.target.value)}
                  onBlur={() => setEditing(null)}
                  onKeyDown={e => (e.key === 'Enter' || e.key === 'Escape') && setEditing(null)}
                />
              ) : (
                <div className="ttl nw" style={{ cursor: locked ? 'default' : 'text' }} onClick={() => !locked && setEditing(item.key)} title={locked ? 'Approved and locked' : 'Click to rename'}>
                  {item.skill_name || <span className="t3">Name the skill</span>}
                </div>
              )}
              <div className="sub" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {item.source ? `"${item.source}"` : 'Added by you'}
              </div>
            </div>
            <span className="fld" style={{ width: 48, height: 32, padding: 0, justifyContent: 'center', fontWeight: 600 }}>
              <input
                value={String(item.points ?? 0)}
                inputMode="numeric"
                readOnly={locked}
                aria-label={`Points for ${item.skill_name}`}
                style={{ width: '100%', textAlign: 'center', fontWeight: 600 }}
                onChange={e => setPoints(item.key, kind, e.target.value)}
              />
            </span>
            {!locked && (
              <span className="del" role="button" tabIndex={0} aria-label={`Delete ${item.skill_name}`} onClick={() => remove(item)} onKeyDown={e => e.key === 'Enter' && remove(item)}>
                <Ic n="bin" />
              </span>
            )}
          </div>
        ))}
        {!locked && (
          <div className="dash c" role="button" tabIndex={0} onClick={() => add(kind)} onKeyDown={e => e.key === 'Enter' && add(kind)}>
            <Ic n="plus" />
            Add a skill
          </div>
        )}
        {kind === 'nice_to_have' && (
          <Note tone="b" icon="scale">
            Points add up to 100. Change one and the rest rebalance, so every CV is scored on the same scale.
          </Note>
        )}
      </div>
    </div>
  )

  return (
    <>
      <Hd
        back={{ label: 'Positions', to: '/hr/positions' }}
        title="Check the skills list"
        ds={`${data.position.title}. ${data.state === 'locked' ? 'Nothing is scored until you approve this list.' : 'Changes create a new version; approving them marks scores for re-scoring.'}`}
      >
        <span style={{ alignSelf: 'flex-end', height: 42, display: 'flex', alignItems: 'center' }}>
          {isDraft ? <Tag tone="a">Draft, version {version}</Tag> : <Tag tone="g">Approved, version {data.current.version}</Tag>}
        </span>
        {locked ? (
          <Btn icon="pencil" onClick={() => setUnlocked(true)}>
            Edit as new version
          </Btn>
        ) : (
          <Btn busy={busy === 'save'} busyLabel="Saving" onClick={() => void save()}>
            Save draft
          </Btn>
        )}
        <Btn
          kind="p"
          icon="check"
          disabled={!canApprove || empty}
          why={empty ? 'Name every skill first' : !mustCount ? 'Add at least one must-have skill' : 'This version is already approved'}
          onClick={() => {
            setChecked(false)
            setConfirm(true)
          }}
        >
          Approve list
        </Btn>
      </Hd>
      <div className="gr" style={{ gridTemplateColumns: '272px 1fr 1fr', alignItems: 'stretch', minHeight: 500 }}>
        <div className="panel">
          <div className="ph">
            <h3>Job description</h3>
            <span className="sp" />
            <Btn sm icon="pencil" onClick={() => setJobText(description)}>
              Edit
            </Btn>
          </div>
          <div className="pb">
            <div style={{ lineHeight: 1.85, fontSize: 13.5, color: '#fff', whiteSpace: 'pre-wrap' }}>{marked}</div>
            <div>
              <Tag tone="v" icon="sparkle">
                {data.current.items.length === 0
                  ? 'No skills yet'
                  : `${data.versions?.find(v => v.is_current)?.method === 'ai' ? 'AI found ' : ''}${data.current.items.length} skill${data.current.items.length === 1 ? '' : 's'}`}
              </Tag>
            </div>
          </div>
        </div>
        {list('must_have', 'Must have')}
        {list('nice_to_have', 'Nice to have')}
      </div>
      {jobText !== null && (
        <Dialog
          width={640}
          icon="pencil"
          tone="b"
          title="Edit the job description"
          sub={data.state === 'locked' ? data.position.title : 'Saving starts a new version of the skills list, which you approve again.'}
          onClose={() => setJobText(null)}
          footer={
            <>
              <Btn onClick={() => setJobText(null)}>Cancel</Btn>
              <Btn kind="p" busy={savingJob} busyLabel="Saving" disabled={jobText.trim().length < 30} why="Write at least 30 characters" onClick={() => void saveJob()}>
                Save
              </Btn>
            </>
          }
        >
          <TextArea value={jobText} onChange={setJobText} height={280} ariaLabel="Job description" />
        </Dialog>
      )}
      {confirm && (
        <Dialog
          icon="verified"
          title="Approve this skills list?"
          sub={`${data.position.title}, version ${version}`}
          onClose={() => setConfirm(false)}
          footer={
            <>
              <Btn onClick={() => setConfirm(false)}>Keep editing</Btn>
              <Btn kind="p" icon="arrowRight" disabled={!checked} why="Tick the box to confirm" busy={busy !== null} busyLabel="Approving" onClick={() => void approve()}>
                Approve and upload CVs
              </Btn>
            </>
          }
        >
          <div className="row">
            <div className="in grow" style={{ display: 'block', padding: '12px 15px' }}>
              <div className="sub" style={{ fontSize: 13 }}>
                Must have
              </div>
              <div style={{ fontSize: 23, fontWeight: 600, lineHeight: 1.35 }}>{mustCount} skills</div>
              <div className="sub">{sum('must_have')} points</div>
            </div>
            <div className="in grow" style={{ display: 'block', padding: '12px 15px' }}>
              <div className="sub" style={{ fontSize: 13 }}>
                Nice to have
              </div>
              <div style={{ fontSize: 23, fontWeight: 600, lineHeight: 1.35 }}>{niceCount} skills</div>
              <div className="sub">{sum('nice_to_have')} points</div>
            </div>
          </div>
          <Note tone="a" icon="lock">
            The list locks once the first CV is scored. A later change needs approval again, and existing scores are marked <b className="nw">needs re-scoring</b>.
          </Note>
          <CheckLine on={checked} onChange={setChecked} className="in" style={{ fontSize: 13.5 }}>
            I have checked the list against the job description
          </CheckLine>
        </Dialog>
      )}
    </>
  )
}
