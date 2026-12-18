import { useEffect, useState, type FormEvent } from 'react'
import { Navigate, useNavigate } from 'react-router-dom'
import { HOME_BY_ROLE, errorMessage, type Role } from '../api'
import logo from '../assets/surge-wordmark.png'
import { useAuth } from '../lib/auth'
import { IDLE_FLAG, IDLE_MINUTES } from '../lib/idle'
import { Btn, Ck, Ic, Note, Seg, type IconName } from '../ui/kit'

const ROLES: { value: Role; label: string; flex: number; lands: string; icon: IconName }[] = [
  { value: 'hr', label: 'HR', flex: 1, lands: 'Home: positions and actions', icon: 'home' },
  { value: 'interviewer', label: 'Interviewer', flex: 1, lands: 'My interviews', icon: 'calendar' },
  { value: 'hiring_manager', label: 'Hiring manager', flex: 1.35, lands: 'Decisions', icon: 'gavel' },
  { value: 'management', label: 'Management', flex: 1.1, lands: 'Overview', icon: 'barChart' },
]

/** Screen 1. One front door for all staff; the chosen role decides the first page and the menu. */
export default function Login() {
  const { user, login } = useAuth()
  const navigate = useNavigate()
  const [role, setRole] = useState<Role>('hr')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [show, setShow] = useState(false)
  const [remember, setRemember] = useState(true)
  const [emailError, setEmailError] = useState('')
  const [error, setError] = useState('')
  const [info, setInfo] = useState(() =>
    sessionStorage.getItem(IDLE_FLAG) ? `You were signed out after ${IDLE_MINUTES} minutes without activity. Sign in again.` : '',
  )
  const [busy, setBusy] = useState<'' | 'spin' | 'done'>('')
  const [focus, setFocus] = useState('')

  // Shown once.
  useEffect(() => sessionStorage.removeItem(IDLE_FLAG), [])

  if (user && !busy) return <Navigate to={HOME_BY_ROLE[user.role]} replace />

  const current = ROLES.find(r => r.value === role) ?? ROLES[0]
  const checkEmail = (value = email) => {
    const ok = !value.trim() || /^\S+@surge\.global$/i.test(value.trim())
    setEmailError(ok ? '' : 'Use your @surge.global work email')
    return ok
  }

  const submit = async (e?: FormEvent) => {
    e?.preventDefault()
    setError('')
    setInfo('')
    if (!email.trim() || !password) {
      setError('Enter your work email and password')
      return
    }
    if (!checkEmail()) return
    setBusy('spin')
    try {
      const signedIn = await login(email.trim(), password, role, remember)
      setBusy('done')
      setTimeout(() => navigate(HOME_BY_ROLE[signedIn.role], { replace: true }), 450)
    } catch (err) {
      setBusy('')
      setError(errorMessage(err, 'Invalid email or password. Please check your details and try again.'))
    }
  }

  const forgot = () => {
    setError('')
    setInfo('Ask HR to reset your password.')
  }

  return (
    <div className="app">
      <div className="scr">
        <div style={{ position: 'absolute', inset: 0, display: 'flex' }}>
          <div
            className="login-art"
            style={{
              width: 655,
              position: 'relative',
              overflow: 'hidden',
              borderRight: '1px solid rgba(255,255,255,.08)',
              background:
                'radial-gradient(420px 330px at 92% 12%,rgba(176,14,36,.62),transparent 72%),radial-gradient(520px 420px at 8% 98%,rgba(190,16,40,.68),transparent 70%),radial-gradient(400px 300px at 62% 66%,rgba(74,8,34,.5),transparent 70%),#0b090a',
            }}
          >
            <span className="blob b1" />
            <span className="blob b2" />
            <span className="blob b3" />
            <div style={{ position: 'absolute', inset: 0, backgroundImage: 'radial-gradient(rgba(255,255,255,.06) 1px,transparent 1.2px)', backgroundSize: '22px 22px' }} />
            <div className="fade-up" style={{ position: 'absolute', left: 57, top: 46 }}>
              <img src={logo} alt="Surge" style={{ width: 130, display: 'block' }} />
              <div style={{ fontSize: 13.5, color: '#fff', marginTop: 9 }}>HireLens hiring copilot</div>
            </div>
            <div style={{ position: 'absolute', left: 57, top: 256, width: 470 }}>
              <div className="fade-up" style={{ fontSize: 45, fontWeight: 700, lineHeight: 1.1, letterSpacing: '-.022em', animationDelay: '.08s' }}>
                Faster, fairer hiring.
                <br />
                <span style={{ color: '#ff4558' }}>People decide.</span>
              </div>
              <div className="fade-up" style={{ fontSize: 16, lineHeight: 1.55, color: '#fff', margin: '16px 0 26px', animationDelay: '.16s' }}>
                Screen CVs in minutes, interview on the same criteria and justify every outcome, with a full audit trail.
              </div>
              {(
                [
                  ['eyeOff', 'Blind screening hides identity'],
                  ['shield', 'Hidden-text defence on every CV'],
                  ['search', 'Evidence behind every score'],
                ] as [IconName, string][]
              ).map(([icon, text], i) => (
                <div key={text} className="row fade-up" style={{ gap: 13, fontSize: 15, marginBottom: 12, animationDelay: `${0.24 + i * 0.08}s` }}>
                  <span className="tile red" style={{ width: 36, height: 36 }}>
                    <Ic n={icon} />
                  </span>
                  {text}
                </div>
              ))}
            </div>
            <div style={{ position: 'absolute', left: 57, bottom: 50, fontSize: 12.5, color: '#fff' }}>Internal recruitment platform · candidates do not have accounts</div>
          </div>
          <div className={`login-form${busy === 'done' ? ' leaving' : ''}`} style={{ flex: 1, display: 'grid', placeItems: 'center', background: '#090708' }}>
            <form style={{ width: 390, marginTop: -6 }} onSubmit={submit} noValidate>
              <h1 style={{ fontSize: 31 }}>Sign in</h1>
              <div className="t2" style={{ margin: '5px 0 20px', fontSize: 15 }}>
                Choose your role to continue.
              </div>
              <Seg
                label="Role"
                style={{ display: 'flex', marginBottom: 20 }}
                options={ROLES.map(r => ({ value: r.value, label: r.label, style: { height: 37, justifyContent: 'center', flex: r.flex, padding: '0 4px' } }))}
                value={role}
                onChange={v => {
                  setRole(v)
                  setError('')
                }}
              />
              <div style={{ minWidth: 0 }}>
                <label className="lab" htmlFor="email">
                  Work email
                </label>
                <div className={`fld${emailError ? ' err' : ''}${focus === 'email' ? ' foc' : ''}`}>
                  <Ic n="mail" />
                  <input
                    id="email"
                    type="email"
                    autoComplete="username"
                    placeholder="name@surge.global"
                    value={email}
                    onFocus={() => setFocus('email')}
                    onChange={e => {
                      setEmail(e.target.value)
                      if (emailError) setEmailError('')
                    }}
                    onBlur={() => {
                      setFocus('')
                      checkEmail()
                    }}
                  />
                </div>
                {emailError && (
                  <div className="errm">
                    <Ic n="alertCircle" />
                    {emailError}
                  </div>
                )}
              </div>
              <div style={{ height: 14 }} />
              <div style={{ minWidth: 0 }}>
                <label className="lab" htmlFor="password">
                  Password
                </label>
                <div className={`fld${focus === 'password' ? ' foc' : ''}`}>
                  <Ic n="lock" />
                  <input
                    id="password"
                    type={show ? 'text' : 'password'}
                    autoComplete="current-password"
                    value={password}
                    onFocus={() => setFocus('password')}
                    onBlur={() => setFocus('')}
                    onChange={e => setPassword(e.target.value)}
                  />
                  <b role="button" tabIndex={0} className="ul" style={{ color: '#ff9298', fontSize: 13, cursor: 'pointer' }} onClick={() => setShow(s => !s)} onKeyDown={e => e.key === 'Enter' && setShow(s => !s)}>
                    {show ? 'Hide' : 'Show'}
                  </b>
                </div>
              </div>
              <div className="row" style={{ margin: '15px 0 17px', fontSize: 13.5 }}>
                <span className="row" style={{ cursor: 'pointer', gap: 10 }} onClick={() => setRemember(r => !r)}>
                  <Ck on={remember} onChange={setRemember} label="Keep me signed in" />
                  Keep me signed in
                </span>
                <span className="sp" />
                <b role="button" tabIndex={0} className="ul" style={{ color: '#ff9298', cursor: 'pointer' }} onClick={forgot} onKeyDown={e => e.key === 'Enter' && forgot()}>
                  Forgot password?
                </b>
              </div>
              {error && (
                <div className="errm" role="alert" style={{ margin: '-6px 0 12px' }}>
                  <Ic n="alertCircle" />
                  {error}
                </div>
              )}
              {info && (
                <div style={{ margin: '-6px 0 12px' }}>
                  <Note tone="b">{info}</Note>
                </div>
              )}
              <Btn kind="p" full type="submit" arrow={busy ? undefined : true} busy={busy === 'spin'} busyLabel="Signing in" icon={busy === 'done' ? 'check' : undefined}>
                {busy === 'done' ? 'Signed in' : 'Sign in'}
              </Btn>
              <div className="in" style={{ marginTop: 20, padding: '11px 13px' }}>
                <span className="tile red">
                  <Ic n={current.icon} />
                </span>
                <div key={role} className="fade-in">
                  <div className="sub">After sign-in you land on</div>
                  <div className="ttl">{current.lands}</div>
                </div>
              </div>
            </form>
          </div>
        </div>
      </div>
    </div>
  )
}
