import { useState } from 'react'
import api, { errorMessage } from '../../api'
import { useLoad, useToast } from '../../ui'
import { TellDialog } from '../../ui/told'
import { Av, Btn, Chip, Dialog, Field, Hd, Input, Note, PageError, PageLoading, Select, Tile } from '../../ui/kit'
import type { IconName } from '../../ui/icons'

type Role = 'hr' | 'interviewer' | 'hiring_manager' | 'management'

interface Person {
  id: string
  full_name: string
  initials: string
  email: string | null
  role: Role
  is_admin: boolean
  status: 'Active' | 'Invited' | 'Suspended'
  last_login: string | null
  invited_at: string | null
  is_you: boolean
  positions: string
}

/** A sign-in link waiting to be given to a colleague. */
interface Share {
  id: string
  name: string
  email: string
  link: string
}

interface Data {
  users: Person[]
  can_edit: boolean
}

const ROLES: { value: Role; label: string; icon: IconName; tone: 'red' | 'b' | 'v' | 'a'; sees: string }[] = [
  { value: 'hr', label: 'HR', icon: 'home', tone: 'red', sees: 'Positions, upload, consent, ranking, pipeline, messages, data and audit' },
  { value: 'interviewer', label: 'Interviewer', icon: 'calendar', tone: 'b', sees: 'Own interviews, question packs, score sheets and summaries' },
  { value: 'hiring_manager', label: 'Hiring manager', icon: 'gavel', tone: 'v', sees: 'Ready positions, compare, decisions' },
  { value: 'management', label: 'Management', icon: 'barChart', tone: 'a', sees: 'Dashboard and exports, totals only' },
]

const ORDER: Record<Role, number> = { hr: 0, interviewer: 1, hiring_manager: 2, management: 3 }

function lastActive(iso: string | null) {
  if (!iso) return 'Not yet'
  const ms = Date.now() - Date.parse(iso)
  if (ms < 10 * 60_000) return 'Now'
  const days = Math.floor((new Date().setHours(0, 0, 0, 0) - new Date(iso).setHours(0, 0, 0, 0)) / 864e5)
  if (days <= 0) return 'Today'
  if (days === 1) return 'Yesterday'
  if (days < 30) return `${days} days ago`
  return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
}

const STATUS = {
  Active: { tone: 'g' as const, icon: 'checkCircle' as const },
  Invited: { tone: 'b' as const, icon: 'mail' as const },
  Suspended: { tone: 'r' as const, icon: 'minusCircle' as const },
}

/** Screen 37: who can see what. The role decides the menu and pages each person sees. */
export default function Team() {
  const { data, error, loading, reload, setData } = useLoad<Data>('/admin/users')
  const [inviting, setInviting] = useState(false)
  const [sharing, setSharing] = useState<Share | null>(null)
  const [open, setOpen] = useState<Person | null>(null)
  const toast = useToast()

  if (loading && !data) return <PageLoading />
  if (error || !data) return <PageError message={error ?? 'Unable to load the team'} onRetry={reload} />

  const people = [...data.users].sort((a, b) => ORDER[a.role] - ORDER[b.role] || Number(b.is_admin) - Number(a.is_admin) || a.full_name.localeCompare(b.full_name))

  const changeRole = async (person: Person, role: Role) => {
    if (role === person.role) return
    const before = data
    setData({ ...data, users: data.users.map(u => (u.id === person.id ? { ...u, role } : u)) })
    try {
      const { data: result } = await api.patch<{ message: string }>(`/admin/users/${person.id}`, { role })
      toast(result.message)
      reload()
    } catch (e) {
      setData(before)
      toast(errorMessage(e), true)
    }
  }

  return (
    <>
      <Hd title="Team and roles" ds="Each role sees only the pages it needs. Candidates do not have accounts.">
        <Btn kind="p" icon="personAdd" disabled={!data.can_edit} why="Only the HR manager can invite colleagues" onClick={() => setInviting(true)}>
          Invite a colleague
        </Btn>
      </Hd>

      <div className="kpis">
        {ROLES.map(r => (
          <div key={r.value} className="kpi" style={{ display: 'block', padding: '16px 16px 15px 20px' }}>
            <Tile tone={r.tone} icon={r.icon} />
            <div style={{ fontSize: 16, fontWeight: 600, margin: '11px 0 3px' }}>{r.label}</div>
            <div className="sub" style={{ color: 'var(--t2)' }}>
              {r.sees}
            </div>
          </div>
        ))}
      </div>

      <div className="panel">
        <table>
          <thead>
            <tr>
              <th>Person</th>
              <th>Role</th>
              <th>Positions</th>
              <th>Last active</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {people.map(p => (
              <tr key={p.id} className="c" style={{ cursor: 'pointer' }} tabIndex={0} onClick={() => setOpen(p)} onKeyDown={e => e.key === 'Enter' && setOpen(p)}>
                <td style={{ height: 62 }}>
                  <div className="row" style={{ gap: 12 }}>
                    <Av name={p.full_name} initials={p.initials} size={32} />
                    <div className="grow">
                      <div className="ttl">
                        {p.full_name}
                      </div>
                      <div className="sub">{p.email}</div>
                    </div>
                  </div>
                </td>
                <td style={{ height: 62 }} onClick={e => e.stopPropagation()}>
                  <Select<Role>
                    value={p.role}
                    ariaLabel={`Role for ${p.full_name}`}
                    style={{ width: 162, height: 36, fontSize: 13.5, ...(!data.can_edit || p.is_you ? { pointerEvents: 'none', opacity: 0.8 } : {}) }}
                    onChange={v => changeRole(p, v)}
                    options={ROLES.map(r => ({ value: r.value, label: r.label }))}
                  />
                </td>
                <td style={{ height: 62 }}>
                  <span className="t2">{p.positions}</span>
                </td>
                <td style={{ height: 62 }}>
                  <span className="t2">{lastActive(p.last_login)}</span>
                </td>
                <td style={{ height: 62 }}>
                  <Chip tone={STATUS[p.status].tone} icon={STATUS[p.status].icon}>
                    {p.status}
                  </Chip>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {inviting && (
        <InviteDialog
          onClose={() => setInviting(false)}
          onDone={(message, invited) => {
            setInviting(false)
            toast(message)
            if (invited) setSharing(invited)
            reload()
          }}
        />
      )}

      {sharing && (
        <TellDialog
          title={`Send ${sharing.name} their sign-in link`}
          sub={sharing.email}
          text={`Hello ${sharing.name.split(' ')[0]},\n\nOpen this link to choose your HireLens password:\n${sharing.link}\n\nThe link works once and expires, so please use it soon.`}
          statement={`I have given ${sharing.name.split(' ')[0]} the link`}
          onClose={() => setSharing(null)}
          onConfirm={async () => {
            const { data: result } = await api.post<{ message: string }>(`/admin/users/${sharing.id}/informed`)
            setSharing(null)
            toast(result.message)
          }}
        />
      )}

      {open && (
        <PersonDialog
          person={open}
          canEdit={data.can_edit}
          onClose={() => setOpen(null)}
          onChanged={message => {
            setOpen(null)
            toast(message)
            reload()
          }}
          onLink={shared => {
            setOpen(null)
            setSharing(shared)
          }}
        />
      )}
    </>
  )
}

function InviteDialog({ onClose, onDone }: { onClose: () => void; onDone: (message: string, invited: Share | null) => void }) {
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<Role>('interviewer')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  const send = async () => {
    setBusy(true)
    setErr(null)
    try {
      const { data } = await api.post<{ id: string; message: string; link: string | null }>('/admin/users/invite', { full_name: name, email, role })
      onDone(data.message, data.link ? { id: data.id, name: name.trim(), email: email.trim(), link: data.link } : null)
    } catch (e) {
      setErr(errorMessage(e))
      setBusy(false)
    }
  }

  return (
    <Dialog
      width={480}
      icon="personAdd"
      tone="red"
      title="Invite a colleague"
      sub="You get a sign-in link to give them. Their role decides what they see."
      onClose={onClose}
      footer={
        <>
          <Btn onClick={onClose}>Cancel</Btn>
          <Btn kind="p" icon="personAdd" busy={busy} busyLabel="Creating…" disabled={name.trim().length < 2 || !email.includes('@')} why="Add their name and work email" onClick={send}>
            Create invite link
          </Btn>
        </>
      }
    >
      <Field label="Full name">
        <Input value={name} onChange={setName} placeholder="For example: Priya Shah" />
      </Field>
      <Field label="Work email" error={err}>
        <Input value={email} onChange={setEmail} type="email" placeholder="name@surge.global" />
      </Field>
      <Field label="Role">
        <Select<Role> value={role} onChange={setRole} ariaLabel="Role" options={ROLES.map(r => ({ value: r.value, label: r.label, hint: r.sees }))} />
      </Field>
    </Dialog>
  )
}

function PersonDialog({ person, canEdit, onClose, onChanged, onLink }: { person: Person; canEdit: boolean; onClose: () => void; onChanged: (message: string) => void; onLink: (shared: Share) => void }) {
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const role = ROLES.find(r => r.value === person.role)!
  const suspended = person.status === 'Suspended'

  const newLink = async () => {
    setBusy(true)
    try {
      const { data } = await api.post<{ link: string }>(`/admin/users/${person.id}/link`)
      onLink({ id: person.id, name: person.full_name, email: person.email ?? '', link: data.link })
    } catch (e) {
      setErr(errorMessage(e))
      setBusy(false)
    }
  }

  const toggle = async () => {
    setBusy(true)
    try {
      const { data } = await api.post<{ message: string }>(`/admin/users/${person.id}/suspend`, { suspended: !suspended })
      onChanged(data.message)
    } catch (e) {
      setErr(errorMessage(e))
      setBusy(false)
    }
  }

  return (
    <Dialog
      width={480}
      icon={role.icon}
      tone={role.tone}
      title={person.full_name}
      sub={person.email ?? undefined}
      onClose={onClose}
      footer={
        <>
          {canEdit && !person.is_you && (
            <Btn icon={suspended ? 'refresh' : 'minusCircle'} busy={busy} onClick={toggle}>
              {suspended ? 'Reactivate' : 'Suspend sign-in'}
            </Btn>
          )}
          {canEdit && !person.is_you && !suspended && (
            <Btn icon="lock" busy={busy} onClick={newLink}>
              New sign-in link
            </Btn>
          )}
          <Btn kind="p" onClick={onClose}>
            Done
          </Btn>
        </>
      }
    >
      <div className="col" style={{ gap: 2 }}>
        <div className="kv" style={{ gap: 18 }}>
          <span>Role</span>
          <b style={{ textAlign: 'right' }}>{person.role === 'hr' && person.is_admin ? 'HR manager' : role.label}</b>
        </div>
        <div className="kv" style={{ gap: 18 }}>
          <span>Sees</span>
          <b style={{ textAlign: 'right' }}>{role.sees}</b>
        </div>
        <div className="kv" style={{ gap: 18 }}>
          <span>Positions</span>
          <b style={{ textAlign: 'right' }}>{person.positions}</b>
        </div>
        <div className="kv" style={{ gap: 18 }}>
          <span>Last active</span>
          <b style={{ textAlign: 'right' }}>{lastActive(person.last_login)}</b>
        </div>
        <div className="kv" style={{ gap: 18 }}>
          <span>Invited</span>
          <b style={{ textAlign: 'right' }}>{person.invited_at ? new Date(person.invited_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '-'}</b>
        </div>
      </div>
      {person.is_you && (
        <Note tone="b" icon="info">
          You cannot change your own role. Ask another HR manager.
        </Note>
      )}
      {err && (
        <Note tone="r" icon="alertCircle">
          {err}
        </Note>
      )}
    </Dialog>
  )
}
