import { useState } from 'react'
import api, { errorMessage } from '../../api'
import { useLoad, useToast } from '../../ui'
import { Btn, Hd, Note, PageError, PageLoading } from '../../ui/kit'

interface Time {
  time: string
  on: boolean
  past: boolean
  booked: boolean
}

interface Day {
  date: string
  label: string
  day: string
  last_week: string[]
  times: Time[]
}

type Picked = Record<string, string[]>

const BOX = { height: 42, justifyContent: 'center', fontWeight: 600 } as const
const LOCKED = { ...BOX, borderColor: '#8a5c61', color: '#dccbcd', background: '#0d0707', cursor: 'default', fontSize: 13 } as const

/** The interviewer ticks the times they are free. HR can only book those. */
export default function Availability() {
  const toast = useToast()
  const { data, error, reload } = useLoad<{ ready: boolean; days: Day[] }>('/pipeline/my-availability')
  const [edited, setEdited] = useState<Picked | null>(null)
  const [busy, setBusy] = useState(false)

  if (error) return <PageError message={error} onRetry={reload} />
  if (!data) return <PageLoading />

  const saved: Picked = Object.fromEntries(data.days.map(d => [d.date, d.times.filter(t => t.on).map(t => t.time)]))
  const picked = edited ?? saved
  const chosen = (date: string) => picked[date] ?? []
  const changed = data.days.some(d => [...chosen(d.date)].sort().join() !== [...(saved[d.date] ?? [])].sort().join())

  const toggle = (date: string, time: string) => {
    const list = chosen(date)
    setEdited({ ...picked, [date]: list.includes(time) ? list.filter(t => t !== time) : [...list, time] })
  }

  // The first row copies what was saved a week earlier; the second row copies the first.
  const source = (index: number) => (index < 5 ? data.days[index].last_week : chosen(data.days[index - 5].date))

  const copy = (from: number) => {
    const next = { ...picked }
    data.days.slice(from, from + 5).forEach((d, i) => {
      const wanted = source(from + i)
      const open = d.times.filter(t => !t.past && !t.booked)
      // Passed and booked times stay as they are.
      next[d.date] = [...chosen(d.date).filter(t => !open.some(o => o.time === t)), ...open.filter(o => wanted.includes(o.time)).map(o => o.time)]
    })
    setEdited(next)
  }

  const save = async () => {
    setBusy(true)
    try {
      const { data: res } = await api.put<{ message: string }>('/pipeline/my-availability', {
        days: data.days.map(d => ({ date: d.date, times: chosen(d.date) })),
      })
      toast(res.message)
      reload()
    } catch (e) {
      toast(errorMessage(e, 'Unable to save your availability'), true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <Hd title="My availability" ds="Tap the times you can interview, then press Save. HR can only book those times.">
        <Btn kind="p" icon="checkCircle" busy={busy} busyLabel="Saving" disabled={!data.ready || !changed} why={data.ready ? 'Nothing has changed' : 'Not set up yet'} onClick={() => void save()}>
          Save
        </Btn>
      </Hd>

      {!data.ready && (
        <Note tone="a" icon="warning">
          Free times cannot be saved yet. The database step for this page has not been run.
        </Note>
      )}

      {[0, 5].map(from => (
        <div key={from} className="panel">
          <div className="ph">
            <h3>{from === 0 ? 'Next 5 working days' : 'The 5 days after'}</h3>
            <span className="sp" />
            <span className="s13 t2">45 minutes, UK time</span>
            <Btn sm icon="history" disabled={!data.days.slice(from, from + 5).some((_, i) => source(from + i).length)} why="Nothing was ticked the week before" onClick={() => copy(from)}>
              Same as last week
            </Btn>
          </div>
          <div className="pb">
            <div className="gr" style={{ gridTemplateColumns: 'repeat(5,1fr)', gap: 9, textAlign: 'center' }}>
              {data.days.slice(from, from + 5).map(d => (
                <div key={d.date} className="col" style={{ gap: 9 }}>
                  <div>
                    <div className="sub">{d.label}</div>
                    <b>{d.day}</b>
                  </div>
                  {d.times.map(t => {
                    if (t.booked || t.past)
                      return (
                        <div key={t.time} className="dash" style={LOCKED}>
                          {t.booked ? `${t.time} Booked` : 'Passed'}
                        </div>
                      )
                    const on = chosen(d.date).includes(t.time)
                    return (
                      <button
                        key={t.time}
                        type="button"
                        className={on ? 'btn p' : 'in c'}
                        style={on ? { height: 42 } : { ...BOX, borderColor: '#6b474b', color: 'inherit', font: 'inherit', fontWeight: 600 }}
                        aria-pressed={on}
                        aria-label={`${d.label} ${d.day} ${t.time}`}
                        onClick={() => toggle(d.date, t.time)}
                      >
                        {on ? `✓ ${t.time}` : t.time}
                      </button>
                    )
                  })}
                </div>
              ))}
            </div>
          </div>
        </div>
      ))}
    </>
  )
}
