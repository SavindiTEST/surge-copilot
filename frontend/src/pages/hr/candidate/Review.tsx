import { useMemo, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import api, { errorMessage } from '../../../api'
import type { CandidateDetail, EvidenceItem } from '../../../lib/candidate'
import { useLoad, useSync, useToast } from '../../../ui'
import { Btn, Chip, Field, Hd, Input, Note, PageError, PageLoading, Paper, Select, Tag, TextArea } from '../../../ui/kit'

type Level = 'met' | 'partial' | 'missing'

const LEVELS: { value: Level; label: string }[] = [
  { value: 'met', label: 'Met' },
  { value: 'partial', label: 'Partly met' },
  { value: 'missing', label: 'Not met' },
]

const level = (s: EvidenceItem['strength']): Level => (s === 'strong' || s === 'met' ? 'met' : s === 'partial' ? 'partial' : 'missing')

function Edited({ was }: { was: string }) {
  return (
    <div className="sub fade-in" style={{ marginTop: 6 }}>
      Was: "{was || 'empty'}".
    </div>
  )
}

export default function Review() {
  const { id = '' } = useParams()
  const navigate = useNavigate()
  const toast = useToast()
  const { data, error, loading, reload } = useLoad<CandidateDetail>(`/candidates/${id}`)
  const { data: text } = useLoad<{ pages: string[]; page_count: number }>(`/candidates/${id}/blinded`)
  const [page, setPage] = useState(0)
  const [skills, setSkills] = useState('')
  const [projects, setProjects] = useState('')
  const [experience, setExperience] = useState('')
  const [levels, setLevels] = useState<Record<string, Level>>({})
  const [focus, setFocus] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const original = useMemo(() => {
    const s = data?.structured
    return {
      skills: (s?.skills ?? []).join(', '),
      projects: s?.projects_text ?? '',
      experience: s?.experience_text ?? (s?.roles ?? []).map(r => [r.title, r.company, r.period].filter(Boolean).join(', ')).join('; '),
      levels: Object.fromEntries((data?.evidence ?? []).map(e => [e.requirement_id, level(e.strength)])) as Record<string, Level>,
    }
  }, [data])

  useSync(original, next => {
    setSkills(next.skills)
    setProjects(next.projects)
    setExperience(next.experience)
    setLevels(next.levels)
  })

  if (loading && !data) return <PageLoading />
  if (error || !data) return <PageError message={error ?? 'Candidate not found'} onRetry={reload} />

  const changed = {
    skills: skills.trim() !== original.skills,
    projects: projects.trim() !== original.projects,
    experience: experience.trim() !== original.experience,
  }
  const changedLevels = data.evidence.filter(e => levels[e.requirement_id] !== original.levels[e.requirement_id])
  const count = Object.values(changed).filter(Boolean).length + changedLevels.length
  const focused = data.evidence.find(e => e.requirement_id === focus)
  const pages = text?.pages ?? []

  const save = async () => {
    setBusy(true)
    try {
      const { data: res } = await api.post<{ message: string; score: { score: number } | null; old_score: number | null }>(`/candidates/${id}/corrections`, {
        fields: {
          ...(changed.skills ? { skills: skills.split(',').map(s => s.trim()).filter(Boolean) } : {}),
          ...(changed.projects ? { projects, projects_was: original.projects } : {}),
          ...(changed.experience ? { experience, experience_was: original.experience } : {}),
        },
        evidence: changedLevels.map(e => ({ requirement_id: e.requirement_id, strength: levels[e.requirement_id] })),
      })
      toast(res.old_score != null && res.score ? `Re-scored ${res.old_score} to ${res.score.score}. Your changes were logged` : res.message)
      // The evidence page counts the score ring from the old value to the new one.
      navigate(`/hr/candidates/${id}/evidence`, { state: { fromScore: res.old_score } })
    } catch (err) {
      toast(errorMessage(err, 'Unable to save the corrections'), true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <Hd back={{ label: data.code, to: `/hr/candidates/${id}/evidence` }} title="Review the parsed CV" ds="Compare the original with what HireLens read. Fix any field, then re-score.">
        <span style={{ alignSelf: 'flex-end', height: 42, display: 'flex', alignItems: 'center' }}>
          {count > 0 && (
            <Tag tone="a">
              {count} change{count === 1 ? '' : 's'}
            </Tag>
          )}
        </span>
        <Btn onClick={() => navigate(`/hr/candidates/${id}/evidence`)}>Cancel</Btn>
        <Btn kind="p" icon="refresh" busy={busy} busyLabel="Re-scoring" disabled={!count} why="Change a field first" onClick={() => void save()}>
          Save and re-score
        </Btn>
      </Hd>
      <div className="gr" style={{ gridTemplateColumns: '1fr 1fr', flex: 1 }}>
        <div className="panel">
          <div className="ph">
            <h3>Original CV</h3>
            <span className="sp" />
            {pages.length > 1 && (
              <span className="row" style={{ gap: 6 }}>
                <span className="ib" role="button" tabIndex={0} aria-label="Previous page" style={{ width: 28, height: 28 }} onClick={() => setPage(p => Math.max(0, p - 1))}>
                  ‹
                </span>
                <span className="s13 t2">
                  Page {page + 1} of {pages.length}
                </span>
                <span className="ib" role="button" tabIndex={0} aria-label="Next page" style={{ width: 28, height: 28 }} onClick={() => setPage(p => Math.min(pages.length - 1, p + 1))}>
                  ›
                </span>
              </span>
            )}
            {pages.length === 1 && <span className="s13 t2">Page 1 of 1</span>}
          </div>
          <div className="pb">{text ? <Paper text={pages[page] ?? ''} mark={focused?.quote ?? data.evidence.find(e => e.quote)?.quote} /> : <div className="t2">Loading the CV…</div>}</div>
        </div>
        <div className="panel">
          <div className="ph">
            <h3>What HireLens read</h3>
            <span className="sp" />
            {data.cv?.status === 'completed' ? <Chip tone="g">Parsed fully</Chip> : <Chip tone="a">Partly parsed</Chip>}
          </div>
          <div className="pb" style={{ gap: 11 }}>
            <Field
              label={
                <>
                  Skills {changed.skills && <span className="tag a">Edited</span>}
                </>
              }
            >
              <Input value={skills} onChange={setSkills} placeholder="Comma separated" />
              {changed.skills && <Edited was={original.skills} />}
            </Field>
            <Field
              label={
                <>
                  Projects {changed.projects && <span className="tag a">Edited</span>}
                </>
              }
            >
              <TextArea value={projects} onChange={setProjects} height={64} placeholder="Projects named in the CV" />
              {changed.projects && <Edited was={original.projects} />}
            </Field>
            <Field
              label={
                <>
                  Experience {changed.experience && <span className="tag a">Edited</span>}
                </>
              }
            >
              <Input value={experience} onChange={setExperience} inputStyle={{ fontSize: 12.8 }} />
              {changed.experience && <Edited was={original.experience} />}
            </Field>
            {data.evidence.map(e => {
              const edited = levels[e.requirement_id] !== original.levels[e.requirement_id]
              return (
                <Field
                  key={e.requirement_id}
                  label={
                    <>
                      {e.skill_name} {edited && <span className="tag a">Edited</span>}
                    </>
                  }
                >
                  <div onFocus={() => setFocus(e.requirement_id)} onMouseEnter={() => setFocus(e.requirement_id)}>
                    <Select
                      value={levels[e.requirement_id] ?? 'missing'}
                      onChange={v => setLevels(l => ({ ...l, [e.requirement_id]: v }))}
                      ariaLabel={e.skill_name}
                      options={LEVELS}
                      render={o => (
                        <span className="grow nw">
                          {o?.value === 'missing' && !e.quote ? <span className="t3">Not found</span> : `${o?.label}${e.quote ? `: ${e.quote.replace(/\.$/, '')}` : ''}`}
                        </span>
                      )}
                    />
                  </div>
                  {edited && <Edited was={LEVELS.find(l => l.value === original.levels[e.requirement_id])?.label ?? ''} />}
                </Field>
              )
            })}
            <Note tone="b" icon="history">
              Each correction is saved in the audit log with your name, the old value and the new value.
            </Note>
          </div>
        </div>
      </div>
    </>
  )
}
