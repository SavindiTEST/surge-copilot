import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import api, { MAX_UPLOAD_BYTES, MAX_UPLOAD_LABEL, errorMessage } from '../../api'
import { useToast } from '../../ui'
import { Av, Btn, Field, Hd, Ic, Input, Note, Panel, Select, StepBar, TextArea, Tile } from '../../ui/kit'

interface Staff {
  id: string
  full_name: string
  role: string
}

const TEAMS = ['Engineering', 'Data', 'Design', 'Product', 'Quality Assurance', 'Operations', 'Marketing', 'Finance', 'People']

/** Wording that can put people off because of age, gender or background. */
const BIAS_WORDS: [RegExp, string][] = [
  [/\b(young|youthful|energetic|digital natives?|recent graduates? only|mature|seasoned veteran)\b/i, 'age'],
  [/\b(he|she|his|her|him|chairman|salesman|manpower|guys|ninja|rockstar|aggressive|dominant)\b/i, 'gender'],
  [/\b(native (english )?speakers?|culture fit|no accent|local candidates only|clean[- ]shaven|able[- ]bodied)\b/i, 'background'],
]

const DRAFT_KEY = 'hirelens_new_position'

export default function PositionNew() {
  const navigate = useNavigate()
  const toast = useToast()
  const saved = useMemo(() => {
    try {
      return JSON.parse(localStorage.getItem(DRAFT_KEY) ?? '{}') as Record<string, string>
    } catch {
      return {}
    }
  }, [])
  const [title, setTitle] = useState(saved.title ?? '')
  const [team, setTeam] = useState(saved.team ?? 'Engineering')
  const [managerId, setManagerId] = useState(saved.managerId ?? '')
  const [months, setMonths] = useState(saved.months ?? '')
  const [description, setDescription] = useState(saved.description ?? '')
  const [managers, setManagers] = useState<Staff[]>([])
  const [notice, setNotice] = useState<{ version: string } | null>(null)
  const [savedAt, setSavedAt] = useState<number | null>(null)
  const [busy, setBusy] = useState<'draft' | 'generate' | 'upload' | null>(null)
  const [error, setError] = useState('')
  const [now, setNow] = useState(() => Date.now())
  const fileInput = useRef<HTMLInputElement>(null)

  useEffect(() => {
    api
      .get<Staff[]>('/team/staff')
      .then(({ data }) => {
        const list = data.filter(s => s.role === 'hiring_manager')
        setManagers(list)
        setManagerId(m => m || list[0]?.id || '')
      })
      .catch(() => undefined)
    api
      .get<{ version: string }>('/notice')
      .then(({ data }) => setNotice(data))
      .catch(() => undefined)
    // Start from the default retention set under Fairness and privacy.
    api
      .get<{ retention_months: number }>('/admin/settings')
      .then(({ data }) => setMonths(String(data.retention_months)))
      .catch(() => setMonths(m => m || '12'))
  }, [])

  // Autosave the form locally after each pause.
  useEffect(() => {
    const t = setTimeout(() => {
      if (!title && !description) return
      localStorage.setItem(DRAFT_KEY, JSON.stringify({ title, team, managerId, months, description }))
      setSavedAt(Date.now())
      setNow(Date.now())
    }, 700)
    return () => clearTimeout(t)
  }, [title, team, managerId, months, description])

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 20000)
    return () => clearInterval(t)
  }, [])

  const words = description.trim() ? description.trim().split(/\s+/).length : 0
  const bias = useMemo(() => {
    const found: string[] = []
    for (const [re, label] of BIAS_WORDS) {
      const m = description.match(re)
      if (m) found.push(`"${m[0]}" (${label})`)
    }
    return found
  }, [description])

  const noticeLabel = notice ? `Notice ${notice.version}` : 'Current notice'

  const create = async (mode: 'draft' | 'generate') => {
    setError('')
    if (title.trim().length < 3) return setError('Enter a job title')
    if (description.trim().length < 30) return setError('Paste the job description (at least 30 characters)')
    setBusy(mode)
    try {
      const { data } = await api.post<{ id: string; reference: string }>('/positions', {
        title,
        department: team || undefined,
        hiring_manager_id: managerId || undefined,
        description,
        notice_version: notice?.version,
      })
      localStorage.removeItem(DRAFT_KEY)
      if (mode === 'generate') {
        try {
          await api.post(`/positions/${data.id}/generate`)
        } catch (err) {
          toast(errorMessage(err, 'Position saved, but the skills could not be suggested'), true)
        }
        navigate(`/hr/positions/${data.id}/skills`, { state: { fresh: true } })
      } else {
        toast('Draft saved')
        navigate('/hr/positions')
      }
    } catch (err) {
      setError(errorMessage(err, 'Unable to create the position'))
    } finally {
      setBusy(null)
    }
  }

  const upload = async (file: File) => {
    if (file.size > MAX_UPLOAD_BYTES) return toast(`${file.name} is over ${MAX_UPLOAD_LABEL}. Try a smaller file.`, true)
    setBusy('upload')
    try {
      const form = new FormData()
      form.append('file', file)
      const { data } = await api.post<{ text: string }>('/positions/extract-description', form)
      setDescription(data.text)
      toast(`${file.name} added`)
    } catch (err) {
      toast(errorMessage(err, 'Unable to read that file'), true)
    } finally {
      setBusy(null)
    }
  }

  const ago = savedAt ? (now - savedAt < 45000 ? 'Saved a moment ago' : `Saved ${Math.round((now - savedAt) / 60000) || 1} min ago`) : ''

  return (
    <>
      <Hd back={{ label: 'Positions', to: '/hr/positions' }} title="New position" ds="Paste the job description. HireLens suggests the skills to look for, and you decide.">
        <StepBar steps={['Details', 'Edit skills', 'Approve', 'Upload CVs']} current={0} />
      </Hd>
      <div className="gr" style={{ gridTemplateColumns: '1fr 300px', flex: 1 }}>
        <div className="panel" style={{ padding: '16px 18px', gap: 13 }}>
          <div className="gr" style={{ gridTemplateColumns: '1.3fr 1fr 1fr' }}>
            <Field label="Job title">
              <Input icon="work" value={title} onChange={setTitle} placeholder="For example, Graduate Software Engineer" error={!!error && title.trim().length < 3} />
            </Field>
            <Field label="Team">
              <Select value={team} onChange={setTeam} ariaLabel="Team" options={TEAMS.map(t => ({ value: t, label: t }))} />
            </Field>
            <Field label="Hiring manager">
              <Select
                value={managerId}
                onChange={setManagerId}
                ariaLabel="Hiring manager"
                placeholder="Choose a hiring manager"
                options={managers.map(m => ({ value: m.id, label: m.full_name }))}
                render={o =>
                  o ? (
                    <>
                      <Av name={String(o.label)} size={24} />
                      <span className="grow nw">{o.label}</span>
                    </>
                  ) : undefined
                }
              />
            </Field>
          </div>
          <div className="gr" style={{ gridTemplateColumns: '1fr 1fr' }}>
            <Field label="Keep CVs for">
              <div className="fld ro" title="Set under Fairness and privacy. The AI-use notice states the same figure.">
                <Ic n="clock" />
                <span className="grow nw">{months || '12'} months after the position closes</span>
                <Ic n="lock" />
              </div>
            </Field>
            <Field label="AI-use notice version">
              <Select value="current" onChange={() => undefined} ariaLabel="AI-use notice version" options={[{ value: 'current', label: noticeLabel }]} />
            </Field>
          </div>
          <div className="col" style={{ flex: 1 }}>
            <div className="row" style={{ marginBottom: 7 }}>
              <span className="s13" style={{ fontWeight: 500 }}>
                Job description
              </span>
              <span className="sp" />
              <Btn sm icon="fileUpload" busy={busy === 'upload'} busyLabel="Reading" onClick={() => fileInput.current?.click()}>
                Use a file instead
              </Btn>
              <input
                ref={fileInput}
                type="file"
                hidden
                accept=".pdf,.docx,.txt"
                onChange={e => {
                  const f = e.target.files?.[0]
                  e.target.value = ''
                  if (f) void upload(f)
                }}
              />
            </div>
            <TextArea
              value={description}
              onChange={setDescription}
              placeholder="Paste the job description here"
              height="auto"
              style={{ flex: 1, fontSize: 13.5, minHeight: 220 }}
              error={!!error && description.trim().length < 30}
            />
            <div className="row sub" style={{ marginTop: 8 }}>
              {words} word{words === 1 ? '' : 's'}
              <span className="sp" />
              {ago && (
                <span className="row" style={{ gap: 5 }}>
                  <Ic n="check" />
                  {ago}
                </span>
              )}
            </div>
            {error && (
              <div className="errm">
                <Ic n="alertCircle" />
                {error}
              </div>
            )}
          </div>
        </div>
        <div className="col" style={{ gap: 13 }}>
          <Panel title="What happens next">
            {(
              [
                ['v', 'sparkle', 'AI suggests skills', 'It splits them into must have and nice to have.'],
                ['n', 'pencil', 'You edit the list', 'Add, remove, reword or change points.'],
                ['g', 'checkCircle', 'You approve it', 'Only then can CVs be uploaded and scored.'],
              ] as const
            ).map(([tone, icon, t, d]) => (
              <div key={t} className="row" style={{ gap: 13, padding: '5px 0', alignItems: 'flex-start' }}>
                <Tile tone={tone} size="s" icon={icon} />
                <div className="grow">
                  <div className="ttl">{t}</div>
                  <div className="sub">{d}</div>
                </div>
              </div>
            ))}
          </Panel>
          {bias.length ? (
            <Note tone="a" icon="warning">
              <b>Check this wording.</b> {bias.join(', ')} may put some people off.
            </Note>
          ) : (
            <Note tone="g" icon="checkCircle">
              <b>No biased wording found.</b> Age, gender and background words were checked.
            </Note>
          )}
          <span className="sp" />
          <Btn kind="p" full icon="sparkle" busy={busy === 'generate'} busyLabel="Reading" onClick={() => void create('generate')}>
            Suggest skills
          </Btn>
          <Btn full busy={busy === 'draft'} busyLabel="Saving" onClick={() => void create('draft')}>
            Save as draft
          </Btn>
        </div>
      </div>
    </>
  )
}
