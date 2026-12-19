import { useMemo, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import api, { errorMessage } from '../../api'
import { useLoad, useToast } from '../../ui'
import { TellDialog } from '../../ui/told'
import { Av, Btn, Ck, Hd, Ic, Note, PageError, PageLoading, Panel, Select, Tile } from '../../ui/kit'

interface Slot {
  time: string
  at: string
  free: boolean
  past?: boolean
  booked?: boolean
}

interface Person {
  id: string
  name: string
  role: string
  free: number
  has_times?: boolean
  slots: Slot[][]
}

interface Availability {
  position: { id: string; title: string }
  week_start: string
  minutes: number
  current: { interviewer_id: string | null; interview_at: string; told: boolean; invite: string } | null
  days: { date: string; label: string; day: string }[]
  interviewers: Person[]
}

interface Cand {
  application_id: string
  code: string
  name: string | null
  revealed: boolean
  stage: string
  position: { id: string; title: string }
}

const ROLE: Record<string, string> = { interviewer: 'Interviewer', hiring_manager: 'Hiring manager' }

/** /hr/interviews: book the next shortlisted candidate. */
export function BookIndex() {
  const { data, error } = useLoad<{ candidates: Cand[] }>('/candidates')
  if (error) return <PageError message={error} />
  if (!data) return <PageLoading />
  const next = data.candidates.find(c => c.stage === 'shortlisted') ?? data.candidates.find(c => c.stage === 'interview')
  if (!next)
    return (
      <>
        <Hd title="Book an interview" ds="Nobody is shortlisted yet. Shortlist candidates from a ranking first." />
        <div>
          <Btn kind="p" icon="list" to="/hr/rankings">
            Open the rankings
          </Btn>
        </div>
      </>
    )
  return <Book key={next.application_id} applicationId={next.application_id} choices={bookable(data.candidates)} />
}

export function BookRoute() {
  const { id = '' } = useParams()
  const { data } = useLoad<{ candidates: Cand[] }>('/candidates')
  return <Book key={id} applicationId={id} choices={bookable(data?.candidates ?? [])} />
}

/** Everyone who can be booked now, so HR can work through several in one go. */
const bookable = (list: Cand[]) => list.filter(c => c.stage === 'shortlisted' || c.stage === 'interview')

const firstName = (name: string) => name.split(' ')[0]

function Book({ applicationId, choices }: { applicationId: string; choices?: Cand[] }) {
  const navigate = useNavigate()
  const toast = useToast()
  const [tell, setTell] = useState<{ invite: string; booked: boolean } | null>(null)
  const [week, setWeek] = useState<string | undefined>()
  const { data, error, loading, reload } = useLoad<Availability>(`/pipeline/applications/${applicationId}/availability`, week ? { week } : undefined)
  const { data: cand } = useLoad<{ code: string; revealed: boolean; candidate: { name: string } | null; stage_label: string; stage: string }>(`/candidates/${applicationId}`)
  const [who, setWho] = useState<string | null>(null)
  const [slot, setSlot] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [fade, setFade] = useState(false)

  // Preselect whoever is already booked, else the freest interviewer.
  if (data && !who && data.interviewers.length) {
    const rank = (p: Person) => (p.role === 'interviewer' ? 0 : 1)
    const booked = data.interviewers.find(p => p.id === data.current?.interviewer_id)
    setWho((booked ?? [...data.interviewers].sort((a, b) => rank(a) - rank(b) || b.free - a.free)[0]).id)
  }

  const person = data?.interviewers.find(p => p.id === who)
  const chosen = useMemo(() => person?.slots.flat().find(s => s.at === slot) ?? null, [person, slot])

  const choose = (id: string) => {
    if (id === who) return
    setFade(true)
    setTimeout(() => {
      setWho(id)
      setSlot(null)
      setFade(false)
    }, 200)
  }

  const shiftWeek = (days: number) => {
    if (!data) return
    const d = new Date(data.week_start)
    d.setUTCDate(d.getUTCDate() + days)
    setWeek(d.toISOString().slice(0, 10))
    setSlot(null)
  }

  // Leaves the screen after a new booking; an older one just refreshes.
  const closeTell = () => {
    if (tell?.booked) navigate(`/hr/pipeline?position=${data?.position.id ?? ''}`)
    else reload()
    setTell(null)
  }

  const confirmTold = async () => {
    const { data: res } = await api.post<{ message: string }>(`/pipeline/applications/${applicationId}/informed`)
    toast(res.message)
    closeTell()
  }

  const book = async () => {
    if (!who || !slot) return
    setBusy(true)
    try {
      const { data: res } = await api.post<{ message: string; invite: string }>(`/pipeline/applications/${applicationId}/book`, { interviewer_id: who, interview_at: slot })
      toast(res.message)
      setTell({ invite: res.invite, booked: true })
    } catch (err) {
      toast(errorMessage(err, 'Unable to book the interview'), true)
      reload()
    } finally {
      setBusy(false)
    }
  }

  if (loading && !data) return <PageLoading />
  if (error || !data) return <PageError message={error ?? 'Unable to load'} onRetry={reload} />

  const name = cand?.revealed ? cand.candidate?.name ?? null : null
  const when = chosen ? new Date(chosen.at).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' }).replace(/,(?=[^,]*$)/, ',') : null

  return (
    <>
      <Hd
        back={{ label: 'Pipeline', to: `/hr/pipeline?position=${data.position.id}` }}
        title="Book an interview"
        ds={`${cand?.code ?? ''} for ${data.position.title}. ${name ? 'Shortlisted, so their name is now shown to HR.' : 'Names stay hidden until shortlisting.'}`}
      >
        {choices && choices.length > 1 && (
          <Select
            value={applicationId}
            onChange={v => navigate(`/hr/interviews/${v}`)}
            ariaLabel="Candidate"
            icon="person"
            options={choices.map(c => ({ value: c.application_id, label: `${c.code}${c.name ? `, ${c.name}` : ''} (${c.position.title})` }))}
            style={{ width: 300 }}
          />
        )}
      </Hd>
      <div className="gr" style={{ gridTemplateColumns: '1fr 292px' }}>
        <div className="col" style={{ gap: 13 }}>
          <Panel title="Who will interview?">
            <div className="row" style={{ flexWrap: 'wrap' }}>
              {data.interviewers.map(p => (
                <div key={p.id} className={`in c grow${p.id === who ? ' sel' : ''}`} style={{ padding: '12px 14px', minWidth: 220 }} role="radio" aria-checked={p.id === who} tabIndex={0} onClick={() => choose(p.id)} onKeyDown={e => e.key === 'Enter' && choose(p.id)}>
                  <Av name={p.name} size={38} />
                  <div className="grow">
                    <div className="ttl">{p.name}</div>
                    <div className="sub">
                      {p.has_times === false ? 'Has not shared any free times yet' : `Free for ${p.free} time${p.free === 1 ? '' : 's'} in these days`}
                    </div>
                  </div>
                  <Ck on={p.id === who} label={`Choose ${p.name}`} onChange={() => choose(p.id)} />
                </div>
              ))}
            </div>
          </Panel>
          <div className="panel" style={{ flex: 1 }}>
            <div className="ph">
              <h3>Pick a time</h3>
              <span className="sp" />
              <span className="ib" role="button" tabIndex={0} aria-label="Previous week" style={{ width: 30, height: 30 }} onClick={() => shiftWeek(-7)}>
                <Ic n="chevronLeft" />
              </span>
              <span className="ib" role="button" tabIndex={0} aria-label="Next week" style={{ width: 30, height: 30 }} onClick={() => shiftWeek(7)}>
                <Ic n="chevronRight" />
              </span>
              <span className="s13 t2">{data.minutes} minutes, UK time</span>
            </div>
            <div className="pb" style={{ opacity: fade ? 0 : 1, transition: 'opacity .2s' }}>
              <div className="gr" style={{ gridTemplateColumns: 'repeat(5,1fr)', gap: 9, textAlign: 'center' }}>
                {data.days.map(d => (
                  <div key={d.date}>
                    <div className="sub">{d.label}</div>
                    <b>{d.day}</b>
                  </div>
                ))}
                {person &&
                  [0, 1, 2, 3, 4].flatMap(row =>
                    person.slots.map((day, col) => {
                      const s = day[row]
                      if (!s) return <div key={`${row}-${col}`} />
                      if (!s.free)
                        return (
                          <div key={s.at} className="dash" style={{ height: 42, borderColor: '#8a5c61', color: '#dccbcd', background: '#0d0707', cursor: 'default', fontSize: 13 }}>
                            {s.past ? 'Passed' : s.booked ? 'Booked' : 'Not available'}
                          </div>
                        )
                      if (s.at === slot)
                        return (
                          <button key={s.at} type="button" className="btn p" style={{ height: 42 }} aria-pressed="true">
                            {s.time}
                          </button>
                        )
                      return (
                        <div key={s.at} className="in c" role="button" tabIndex={0} style={{ height: 42, justifyContent: 'center', fontWeight: 600, borderColor: '#6b474b' }} onClick={() => setSlot(s.at)} onKeyDown={e => e.key === 'Enter' && setSlot(s.at)}>
                          {s.time}
                        </div>
                      )
                    }),
                  )}
              </div>
            </div>
          </div>
        </div>
        <div className="col" style={{ gap: 13 }}>
          <Panel title="Summary">
            {person && (
              <div className="row" style={{ padding: '3px 0', gap: 13 }}>
                <Av name={person.name} size={36} />
                <div className="grow">
                  <div className="ttl">{person.name}</div>
                  <div className="sub">{ROLE[person.role] ?? 'Interviewer'}</div>
                </div>
              </div>
            )}
            <div className="row" style={{ padding: '3px 0', gap: 13 }}>
              <Tile tone="red" icon="calendar" style={{ width: 36, height: 36 }} />
              <div className="grow fade-in" key={when ?? 'none'}>
                <div className="ttl">{when ?? 'Pick a free time'}</div>
                <div className="sub">{data.minutes} minute video call</div>
              </div>
            </div>
            <div className="row" style={{ padding: '3px 0', gap: 13 }}>
              <Tile tone="b" icon="checklist" style={{ width: 36, height: 36 }} />
              <div className="grow">
                <div className="ttl">Question pack</div>
                <div className="sub">Aimed at this CV's gaps, ready to edit</div>
              </div>
            </div>
          </Panel>
          <Note tone="b" icon="mail">
            Booking adds the meeting to {person ? `${firstName(person.name)}'s` : 'the interviewer’s'} list and moves the card to <b>Interview</b>. You then tell the candidate and confirm it.
          </Note>
          {name && (
            <Note tone="a" icon="eye">
              {name}'s name is now visible to HR and the interviewer. This was logged.
            </Note>
          )}
          {data.current &&
            (data.current.told ? (
              <Note tone="g" icon="checkCircle">
                The candidate has been told about the booked time.
              </Note>
            ) : (
              <Btn full icon="checkCircle" onClick={() => setTell({ invite: data.current!.invite, booked: false })}>
                Confirm the candidate was told
              </Btn>
            ))}
          <span className="sp" />
          <Btn kind="p" full icon="eventCheck" busy={busy} busyLabel="Booking" disabled={!who || !slot} why="Pick an interviewer and a free time" onClick={() => void book()}>
            Book interview
          </Btn>
        </div>
      </div>

      {tell && (
        <TellDialog
          title="Tell the candidate"
          sub={name ?? cand?.code}
          text={tell.invite}
          statement="I have told the candidate the interview time"
          onClose={closeTell}
          onConfirm={confirmTold}
        />
      )}
    </>
  )
}
