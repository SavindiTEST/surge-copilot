import { Fragment, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import api, { errorMessage } from '../../api'
import { useLoad, useToast } from '../../ui'
import { Av, Bl, Btn, Chip, Hd, Ic, PageError, PageLoading, Panel, type IconName } from '../../ui/kit'
import { ExtendDialog } from './Retention'

interface Record {
  application_id: string
  candidate: { code: string; name: string | null; initials: string | null; email: string | null }
  position: { id: string; title: string }
  stage: string
  stage_label: string
  closed_reason: string | null
  steps: { stage: string; label: string; state: 'done' | 'current' | 'todo' }[]
  next: { stage: string; label: string } | null
  history: { icon: IconName; title: string; detail: string; at: string }[]
  scores: { cv: number | null; interview: number | null; interview_max: number; list_version: number | null }
  data: { consent: 'confirmed' | 'pending' | 'withdrawn'; notice_version: string | null; kept_for: string; delete_on: string | null; hold: boolean | null; months_total: number; open_requests: number }
}

const when = (iso: string) =>
  `${new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'Europe/London' })}, ${new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' })}`

/** Screen 27: everything about one candidate in one place. */
export default function CandidateRecord() {
  const { id = '' } = useParams()
  const navigate = useNavigate()
  const toast = useToast()
  const { data, error, reload } = useLoad<Record>(`/pipeline/applications/${id}/record`)
  const [busy, setBusy] = useState(false)
  const [extending, setExtending] = useState(false)

  if (error) return <PageError message={error} onRetry={reload} />
  if (!data) return <PageLoading />

  const c = data.candidate
  const title = c.name ?? c.code
  const her = c.name ? 'Their data' : 'Candidate data'

  const next = async () => {
    if (!data.next) return
    if (data.next.stage === 'interview') return navigate(`/hr/interviews/${id}`)
    setBusy(true)
    try {
      if (data.next.stage === 'offer') {
        const r = await api.post<{ message_id: string }>(`/pipeline/applications/${id}/prepare-offer`)
        navigate(`/hr/messages?message=${r.data.message_id}`)
        return
      }
      await api.post(`/pipeline/applications/${id}/move`, { to_stage: data.next.stage })
      toast(`Moved to ${data.next.label}`)
      reload()
    } catch (e) {
      toast(errorMessage(e), true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <Hd
        lead={<span style={{ alignSelf: 'center', marginTop: 16 }}>{c.name ? <Av name={c.name} initials={c.initials ?? undefined} size={46} /> : <Bl size={46} />}</span>}
        back={{ label: 'Pipeline', to: `/hr/pipeline?position=${data.position.id}` }}
        title={title}
        ds={[c.code, data.position.title, c.email].filter(Boolean).join(' · ')}
      >
        <Btn icon="mail" to={`/hr/messages?candidate=${id}`}>
          Message
        </Btn>
        {data.next && (
          <Btn kind="p" icon="arrowRight" busy={busy} onClick={() => void next()}>
            {data.next.stage === 'interview' ? 'Book interview' : `Move to ${data.next.label}`}
          </Btn>
        )}
      </Hd>

      <div className="panel stepline" style={{ flexDirection: 'row', alignItems: 'center', gap: 13, padding: '14px 20px' }}>
        {data.steps.map((s, i) => (
          <Fragment key={s.stage}>
            {i > 0 && (
              <span className="sp draw" style={{ height: 2, borderRadius: 2, background: s.state === 'done' ? 'var(--g)' : '#6b474b', animationDelay: `${i * 90}ms` }} />
            )}
            <span className="row" style={{ gap: 9, fontWeight: s.state === 'todo' ? 400 : 600, color: s.state === 'todo' ? '#b5adaf' : '#fff' }}>
              <span
                style={{
                  width: 26,
                  height: 26,
                  borderRadius: '50%',
                  display: 'grid',
                  placeItems: 'center',
                  fontSize: 12.5,
                  ...(s.state === 'done' ? { background: 'var(--g)', color: '#08170e' } : s.state === 'current' ? { background: '#d8323b' } : { border: '1.5px solid #b08f93' }),
                }}
              >
                {s.state === 'done' ? <Ic n="check" /> : i + 1}
              </span>
              {s.label}
            </span>
          </Fragment>
        ))}
        {data.stage === 'closed' && (
          <Chip tone="n" icon="archive">
            Closed: {data.closed_reason ?? 'no reason'}
          </Chip>
        )}
      </div>

      <div className="gr" style={{ gridTemplateColumns: '1fr 420px' }}>
        <Panel title="What has happened" bodyStyle={{ gap: 0, paddingBottom: 6 }}>
          {data.history.length === 0 && <div className="sub">Nothing recorded yet.</div>}
          {data.history.map((e, i) => (
            <div key={i} className="row fadein" style={{ gap: 14, flex: 1, borderTop: i ? '1px solid var(--line)' : undefined, minHeight: 55, animationDelay: `${i * 60}ms` }}>
              <span className="tile s">
                <Ic n={e.icon} />
              </span>
              <div className="grow">
                <div className="ttl">{e.title}</div>
                <div className="sub">{e.detail}</div>
              </div>
              <span className="sub">{when(e.at)}</span>
            </div>
          ))}
        </Panel>
        <div className="col" style={{ gap: 13 }}>
          <Panel title="Scores" bodyStyle={{ gap: 2 }}>
            <div className="kv">
              CV score<b>{data.scores.cv === null ? '—' : `${data.scores.cv} of 100`}</b>
            </div>
            <div className="kv">
              Interview<b>{data.scores.interview === null ? 'Not interviewed' : `${data.scores.interview} of ${data.scores.interview_max}`}</b>
            </div>
            <div className="kv">
              Skills list<b>{data.scores.list_version ? `Version ${data.scores.list_version}` : '—'}</b>
            </div>
          </Panel>
          <Panel title={her} bodyStyle={{ gap: 3 }}>
            <div className="kv">
              Consent
              {data.data.consent === 'confirmed' ? (
                <Chip tone="g" icon="checkCircle">
                  Confirmed{data.data.notice_version ? `, notice v${String(data.data.notice_version).replace(/^v/, '').replace(/\.0$/, '')}` : ''}
                </Chip>
              ) : data.data.consent === 'pending' ? (
                <Chip tone="a" icon="alertCircle">
                  Pending
                </Chip>
              ) : (
                <Chip tone="n" icon="minusCircle">
                  Withdrawn
                </Chip>
              )}
            </div>
            <div className="kv">
              Kept until<span style={{ color: '#fff' }}>{data.data.kept_for}</span>
            </div>
            <div className="kv">
              Delete on
              <span style={{ color: '#fff' }}>
                {data.data.hold ? 'On hold' : data.data.delete_on ? new Date(data.data.delete_on).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : 'When the position closes'}
              </span>
            </div>
            <div className="kv">
              Requests<span style={{ color: '#fff' }}>{data.data.open_requests ? `${data.data.open_requests} open` : 'None open'}</span>
            </div>
            <div className="row" style={{ marginTop: 6 }}>
              <Btn sm icon="hand" to={`/hr/data-requests?candidate=${id}&new=1`}>
                Log a request
              </Btn>
              <Btn
                sm
                icon="clock"
                disabled={!data.data.delete_on || Boolean(data.data.hold) || data.data.consent !== 'confirmed' || data.data.months_total + 6 > 24}
                why={data.data.hold ? 'Release the hold first' : data.data.consent !== 'confirmed' ? 'Consent is not confirmed' : 'The total can never pass 24 months'}
                onClick={() => setExtending(true)}
              >
                Extend retention
              </Btn>
            </div>
          </Panel>
        </div>
      </div>

      {extending && (
        <ExtendDialog
          applicationId={id}
          name={data.candidate.code}
          deleteOn={data.data.delete_on!}
          monthsTotal={data.data.months_total}
          onClose={() => setExtending(false)}
          onDone={message => {
            setExtending(false)
            toast(message)
            reload()
          }}
        />
      )}
    </>
  )
}
