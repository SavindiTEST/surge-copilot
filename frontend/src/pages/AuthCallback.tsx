import { useEffect, useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import axios from 'axios'
import { API_BASE, HOME_BY_ROLE, errorMessage, session, type SessionUser } from '../api'
import { useAuth } from '../lib/auth'
import { BrandMark } from '../layout/AppShell'

interface Tokens {
  access_token: string
  refresh_token: string
  expires_at: number
  type: string
}

/** Reads the sign-in tokens Supabase puts after the # in the link. */
function readLink(): { tokens: Tokens | null; error: string } {
  const params = new URLSearchParams(window.location.hash.replace(/^#/, ''))

  if (params.get('error')) {
    return { tokens: null, error: params.get('error_description')?.replace(/\+/g, ' ') ?? 'This link is invalid or has expired.' }
  }

  const access = params.get('access_token')
  const refresh = params.get('refresh_token')

  if (!access || !refresh) {
    return { tokens: null, error: 'This link is invalid or has expired. Ask your HR admin for a new invitation.' }
  }

  return {
    tokens: {
      access_token: access,
      refresh_token: refresh,
      expires_at: Number(params.get('expires_at')) || Math.floor(Date.now() / 1000) + Number(params.get('expires_in') || 3600),
      type: params.get('type') ?? 'invite',
    },
    error: '',
  }
}

/** Landing page for invitation and password-reset links: choose a password. */
export default function AuthCallback() {
  const navigate = useNavigate()
  const { setUser } = useAuth()
  const [link] = useState(readLink)
  const tokens = link.tokens
  const [user, setUserInfo] = useState<SessionUser | null>(null)
  const [error, setError] = useState(link.error)
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!tokens) return

    // Take the tokens out of the address bar.
    window.history.replaceState(null, '', window.location.pathname)
    axios
      .get<SessionUser>(`${API_BASE}/auth/me`, { headers: { Authorization: `Bearer ${tokens.access_token}` } })
      .then(({ data }) => setUserInfo(data))
      .catch(err => setError(errorMessage(err, 'Your account is not set up yet. Ask your HR admin to check your role.')))
  }, [tokens])

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setError('')

    if (password !== confirm) {
      setError('The two passwords do not match')

      return
    }

    if (!tokens || !user) return

    setBusy(true)

    try {
      await axios.post(`${API_BASE}/auth/set-password`, { password }, { headers: { Authorization: `Bearer ${tokens.access_token}` } })
      session.save({ access_token: tokens.access_token, refresh_token: tokens.refresh_token, expires_at: tokens.expires_at, user }, false)
      setUser(user)
      navigate(HOME_BY_ROLE[user.role], { replace: true })
    } catch (err) {
      setError(errorMessage(err, 'Unable to save the password'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="login" style={{ gridTemplateColumns: '1fr' }}>
      <section className="login-form-wrap">
        <form className="login-form card pad" onSubmit={submit} style={{ padding: 28 }}>
          <BrandMark />
          <h2 className="mt-8">{tokens?.type === 'recovery' ? 'Choose a new password' : 'Set up your account'}</h2>
          {user && (
            <p className="muted mt-4">
              {user.full_name} · {user.role_label}
            </p>
          )}
          {error && (
            <div className="alert mt-16" role="alert">
              {error}
            </div>
          )}
          {user && (
            <>
              <div className="field mt-16">
                <label htmlFor="pw">New password</label>
                <input id="pw" className="input" type="password" autoComplete="new-password" value={password} onChange={e => setPassword(e.target.value)} />
                <div className="tiny muted">At least 8 characters with a letter and a number.</div>
              </div>
              <div className="field mt-12">
                <label htmlFor="pw2">Confirm password</label>
                <input id="pw2" className="input" type="password" autoComplete="new-password" value={confirm} onChange={e => setConfirm(e.target.value)} />
              </div>
              <button className="btn primary lg block mt-16" disabled={busy || !password}>
                {busy ? 'Saving…' : 'Save password and continue'}
              </button>
            </>
          )}
          {!user && !error && <p className="muted mt-16">Checking your link…</p>}
          {error && !user && (
            <button type="button" className="btn block mt-16" onClick={() => navigate('/login')}>
              Back to sign in
            </button>
          )}
        </form>
      </section>
    </div>
  )
}
