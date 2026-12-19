import { useEffect, useState, type FormEvent } from 'react'
import { Navigate, useNavigate } from 'react-router-dom'
import { HOME_BY_ROLE, errorMessage, type Role } from '../api'
import logo from '../assets/surge-logo.png'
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
    <div className="li">
      <svg className="li-wave" viewBox="0 0 1300 240" preserveAspectRatio="none" aria-hidden="true">
        <path d="M0 150 C 280 190, 470 60, 720 112 S 1100 200, 1300 70" />
        <path d="M0 176 C 300 205, 500 96, 740 138 S 1120 206, 1300 112" />
      </svg>
      <main className="li-box">
        <section className="li-hero">
          <img src={logo} alt="Surge" className="li-logo" />
          <div className="li-name">HireLens hiring copilot</div>
        </section>
        <form className={`li-card fade-up${busy === 'done' ? ' leaving' : ''}`} onSubmit={submit} noValidate>
          <h1>Sign in</h1>
          <p className="li-sub">Choose your role to continue.</p>
          <Seg
            label="Role"
            style={{ display: 'flex', marginBottom: 20 }}
            options={ROLES.map(r => ({ value: r.value, label: r.label, style: { height: 42, justifyContent: 'center', flex: r.flex, padding: '0 4px' } }))}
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
          <p key={role} className="li-lands fade-in">
            <Ic n={current.icon} />
            You will land on {current.lands}
          </p>
        </form>
      </main>
      <footer className="li-foot">Internal recruitment platform · candidates do not have accounts</footer>
    </div>
  )
}
