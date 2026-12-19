/* eslint-disable react-refresh/only-export-components */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Outlet, useLocation, useNavigate } from 'react-router-dom'
import api from '../api'
import logo from '../assets/surge-logo.png'
import { useAuth } from '../lib/auth'
import { Av, Dialog, Ic, Note, type IconName } from '../ui/kit'

/** Kept for older pages: the design shows a back link inside the page header instead. */
export interface Crumb {
  label: string
  to?: string
}
export function useCrumbs(_crumbs: Crumb[]) {
  void _crumbs
}

interface NavItem {
  to: string
  label: string
  icon: IconName
  count?: number
  /** Other paths that light this item up. */
  match?: RegExp
  exact?: boolean
}

interface Counts {
  messages?: number
  data_requests?: number
  interviews?: number
  scorecards?: number
  decisions?: number
  notifications?: number
}

function menu(role: string, c: Counts): (NavItem | 'divider' | string)[] {
  if (role === 'hr') {
    return [
      { to: '/hr', label: 'Home', icon: 'home', exact: true },
      { to: '/hr/positions', label: 'Positions', icon: 'work', exact: true, match: /^\/hr\/positions(\/(new|[^/]+\/skills))?$/ },
      { to: '/hr/upload', label: 'Upload CVs', icon: 'upload', match: /^\/hr\/(upload|consent|progress)/ },
      { to: '/hr/rankings', label: 'Rankings', icon: 'list', match: /^\/hr\/(positions\/[^/]+\/(ranking|validation|check)|candidates\/[^/]+\/(evidence|review|hidden-text)|scans)/ },
      { to: '/hr/interviews', label: 'Interviews', icon: 'calendar', match: /^\/hr\/interviews/ },
      { to: '/hr/pipeline', label: 'Pipeline', icon: 'board', match: /^\/hr\/(pipeline|candidates\/[^/]+$)/ },
      { to: '/hr/messages', label: 'Messages', icon: 'mail', count: c.messages },
      'divider',
      'Data and records',
      { to: '/hr/privacy', label: 'Fairness and privacy', icon: 'shield', match: /^\/hr\/notice/ },
      { to: '/hr/data-requests', label: 'Data requests', icon: 'hand', count: c.data_requests },
      { to: '/hr/retention', label: 'Retention', icon: 'clock' },
      { to: '/hr/audit', label: 'Audit log', icon: 'history' },
      { to: '/hr/team', label: 'Team and roles', icon: 'groups' },
    ]
  }
  if (role === 'interviewer') {
    return [
      { to: '/interviews', label: 'My interviews', icon: 'calendar', count: c.interviews, exact: true },
      { to: '/interviews/availability', label: 'My availability', icon: 'eventCheck' },
      { to: '/interviews/packs', label: 'Question packs', icon: 'checklist', match: /^\/interviews\/[^/]+\/pack$/ },
      { to: '/interviews/scorecards', label: 'Score sheets', icon: 'edit', count: c.scorecards, match: /^\/interviews\/[^/]+\/(scorecard|summary)$/ },
    ]
  }
  if (role === 'hiring_manager') {
    return [
      { to: '/hm', label: 'Decisions', icon: 'gavel', count: c.decisions, exact: true, match: /^\/hm\/decisions/ },
      { to: '/hm/compare', label: 'Compare', icon: 'columns', match: /^\/hm\/positions\/[^/]+\/compare$/ },
      { to: '/hm/audit', label: 'Audit log', icon: 'history' },
    ]
  }
  return [
    { to: '/mgmt', label: 'Overview', icon: 'barChart', exact: true, match: /^\/mgmt\/reports/ },
    { to: '/mgmt/audit', label: 'Audit log', icon: 'history' },
  ]
}

const ROLE_NAME: Record<string, string> = { hr: 'HR recruiter', interviewer: 'Interviewer', hiring_manager: 'Hiring manager', management: 'Management' }

interface SearchResult {
  positions: { id: string; label: string; detail: string; link: string }[]
  candidates: { id: string; label: string; detail: string; link: string }[]
}

function Search() {
  const [q, setQ] = useState('')
  const [found, setResults] = useState<SearchResult | null>(null)
  const [open, setOpen] = useState(false)
  const navigate = useNavigate()
  const box = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)

  // "/" jumps to the search box from anywhere.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null
      const typing = !!t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))
      if (e.key === '/' && !typing) {
        e.preventDefault()
        input.current?.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // Two letters before anything is searched or shown.
  const results = q.trim().length < 2 ? null : found

  useEffect(() => {
    if (q.trim().length < 2) return
    const timer = setTimeout(() => {
      api
        .get<SearchResult>('/search', { params: { q } })
        .then(({ data }) => setResults(data))
        .catch(() => setResults(null))
    }, 200)
    return () => clearTimeout(timer)
  }, [q])

  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [])

  const go = (link: string) => {
    setOpen(false)
    setQ('')
    input.current?.blur()
    navigate(link)
  }
  const empty = results && !results.positions.length && !results.candidates.length

  return (
    <div className="srch" ref={box}>
      <Ic n="search" />
      <input
        ref={input}
        aria-label="Search"
        placeholder="Search positions or candidate IDs"
        autoComplete="off"
        value={q}
        onChange={e => {
          setQ(e.target.value)
          setOpen(true)
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={e => {
          if (e.key === 'Escape') {
            setOpen(false)
            input.current?.blur()
          }
          if (e.key === 'Enter') {
            const first = results?.candidates[0] ?? results?.positions[0]
            if (first) go(first.link)
          }
        }}
      />
      {open && results && (
        <div className="pop">
          {empty && <div className="opt t2">No matches for “{q}”</div>}
          {results.positions.length > 0 && <div className="grp">Positions</div>}
          {results.positions.map(r => (
            <div key={r.id} className="opt" tabIndex={0} onClick={() => go(r.link)} onKeyDown={e => e.key === 'Enter' && go(r.link)}>
              <b>{r.label}</b>
              <span className="s12 t3">{r.detail}</span>
            </div>
          ))}
          {results.candidates.length > 0 && <div className="grp">Candidates</div>}
          {results.candidates.map(r => (
            <div key={r.id} className="opt" tabIndex={0} onClick={() => go(r.link)} onKeyDown={e => e.key === 'Enter' && go(r.link)}>
              <b>{r.label}</b>
              <span className="s12 t3">{r.detail}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

interface Notification {
  id: string
  title: string
  detail: string
  link: string
  priority: 'high' | 'normal'
}

function Bell() {
  const [items, setItems] = useState<Notification[]>([])
  const [open, setOpen] = useState(false)
  const navigate = useNavigate()
  const location = useLocation()
  const box = useRef<HTMLDivElement>(null)

  useEffect(() => {
    api
      .get<Notification[]>('/notifications')
      .then(({ data }) => setItems(data))
      .catch(() => undefined)
  }, [location.pathname])

  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [])

  return (
    <div ref={box} style={{ position: 'relative' }}>
      <div
        className="ib"
        role="button"
        tabIndex={0}
        aria-label={items.length ? `Notifications, ${items.length}` : 'Notifications'}
        onClick={() => setOpen(o => !o)}
        onKeyDown={e => e.key === 'Enter' && setOpen(o => !o)}
      >
        <Ic n="bell" />
        {items.length > 0 && <em>{items.length > 9 ? '9+' : items.length}</em>}
      </div>
      {open && (
        <div className="pop" style={{ right: 0, top: 48, width: 340 }}>
          <div className="grp">Notifications</div>
          {items.length === 0 && <div className="opt t2">You are all caught up.</div>}
          {items.map(n => (
            <div
              key={n.id}
              className="opt"
              tabIndex={0}
              style={{ display: 'block', whiteSpace: 'normal' }}
              onClick={() => {
                setOpen(false)
                navigate(n.link)
              }}
              onKeyDown={e => {
                if (e.key === 'Enter') {
                  setOpen(false)
                  navigate(n.link)
                }
              }}
            >
              <div className="ttl">{n.title}</div>
              <div className="sub">{n.detail}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

const HELP: Record<string, string[]> = {
  hr: [
    'Create a position and approve its skills list before any CV is scored.',
    'Email candidates yourself, tick the consent box, then upload. No consent, no processing.',
    'Read the evidence behind each score. You shortlist; the AI never does.',
    'HireLens emails nobody. You pass each message on yourself and confirm it here.',
  ],
  interviewer: [
    'Tick the times you are free under My availability. HR can only book those.',
    'Open the question pack for your next interview. Gap questions are aimed at what the CV is missing.',
    'Generate as many tailored questions as you need, then edit or add your own.',
    'Score each criterion from 1 to 5 and save. Notes and the AI summary are optional.',
  ],
  hiring_manager: ['Compare finalists on the same rubric. You can choose more than one person, and remove them again.', 'Record your decision with a written reason. A snapshot of what you viewed is saved.'],
  management: ['See totals on speed and fairness of hiring. No person is ever shown.', 'Exports never contain personal data, and every export is logged.'],
}

/** Rows that overflow the page scroll inside it, as in the design. */
function Body({ children, k }: { children: ReactNode; k: string }) {
  const ref = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const fit = () => {
      el.classList.remove('scrl')
      if (el.scrollHeight > el.clientHeight + 3) el.classList.add('scrl')
    }
    fit()
    const mo = new MutationObserver(fit)
    mo.observe(el, { childList: true, subtree: true, characterData: true })
    window.addEventListener('resize', fit)
    return () => {
      mo.disconnect()
      window.removeEventListener('resize', fit)
    }
  }, [k])

  return (
    <div className="body" ref={ref} key={k}>
      {children}
    </div>
  )
}

export default function AppShell() {
  const { user, logout } = useAuth()
  const [counts, setCounts] = useState<Counts>({})
  const [help, setHelp] = useState(false)
  const location = useLocation()
  const navigate = useNavigate()
  const nav = useRef<HTMLElement>(null)
  const [mark, setMark] = useState<{ top: number; height: number } | null>(null)

  // Where the current menu item sits, so one highlight can slide to it.
  useLayoutEffect(() => {
    const on = nav.current?.querySelector<HTMLElement>('.nv.on')
    setMark(on ? { top: on.offsetTop, height: on.offsetHeight } : null)
  }, [location.pathname, counts, user?.role])

  useEffect(() => {
    api
      .get<Counts>('/nav-counts')
      .then(({ data }) => setCounts(data))
      .catch(() => undefined)
  }, [user?.role, location.pathname])

  if (!user) return null

  const items = menu(user.role, counts)
  const path = location.pathname
  const active = (n: NavItem) => (n.exact ? path === n.to : path === n.to || path.startsWith(n.to + '/')) || !!n.match?.test(path)
  // Only the first matching item lights up.
  const current = (items.filter(i => typeof i === 'object') as NavItem[]).find(active)

  return (
    <div className="app">
      <div className="scr">
        <nav className="side" aria-label="Main" ref={nav}>
          {mark && <span className="nv-mark" aria-hidden="true" style={{ transform: `translateY(${mark.top}px)`, height: mark.height }} />}
          <img src={logo} className="lg" alt="Surge" />
          <div className="hn">HireLens hiring copilot</div>
          {items.map((item, i) =>
            item === 'divider' ? (
              <div key={i} className="hr" style={{ margin: '8px 4px' }} />
            ) : typeof item === 'string' ? (
              <div key={i} className="s13" style={{ margin: '0 0 5px 13px', fontWeight: 600 }}>
                {item}
              </div>
            ) : (
              <div
                key={item.to}
                className={`nv ${item === current ? 'on' : ''}`}
                role="link"
                tabIndex={0}
                aria-current={item === current ? 'page' : undefined}
                onClick={() => navigate(item.to)}
                onKeyDown={e => e.key === 'Enter' && navigate(item.to)}
              >
                <Ic n={item.icon} />
                {item.label}
                {item.count ? <span className="bdg">{item.count}</span> : null}
              </div>
            ),
          )}
          <div className="me">
            <Av name={user.full_name} initials={user.initials} size={32} />
            <div className="grow">
              <div style={{ fontSize: 13, fontWeight: 600 }} className="nw">
                {user.full_name}
              </div>
              <div className="s12 t2">{ROLE_NAME[user.role] ?? user.role_label}</div>
            </div>
            <span
              role="button"
              tabIndex={0}
              aria-label="Sign out"
              title="Sign out"
              onClick={async () => {
                await logout()
                navigate('/login', { replace: true })
              }}
              onKeyDown={async e => {
                if (e.key === 'Enter') {
                  await logout()
                  navigate('/login', { replace: true })
                }
              }}
              style={{ display: 'contents' }}
            >
              <Ic n="logout" style={{ fontSize: 18, color: '#fff' }} className="out" />
            </span>
          </div>
        </nav>
        <div className="main">
          <div className="top">
            <Search />
            <span className="sp" />
            {(user.role === 'hr' || user.role === 'interviewer') && (
              <div className="bs" title="Names and photos stay hidden until a candidate is shortlisted">
                <Ic n="lock" />
                Blind screening on
              </div>
            )}
            <div className="ib" role="button" tabIndex={0} aria-label="Help" onClick={() => setHelp(true)} onKeyDown={e => e.key === 'Enter' && setHelp(true)}>
              <Ic n="help" />
            </div>
            <Bell />
          </div>
          <Body k={path}>
            <Outlet />
          </Body>
        </div>
      </div>
      <div id="dl" />
      {help && (
        <Dialog icon="help" title="How HireLens works" sub={ROLE_NAME[user.role]} onClose={() => setHelp(false)} width={520}>
          {(HELP[user.role] ?? []).map(p => (
            <div key={p} className="in" style={{ fontSize: 14 }}>
              <Ic n="checkCircle" style={{ color: 'var(--g)', fontSize: 18 }} />
              {p}
            </div>
          ))}
          <Note tone="v" icon="sparkle">
            The AI only ranks, explains and drafts. People make every shortlisting, rejection and hiring decision.
          </Note>
        </Dialog>
      )}
    </div>
  )
}

/** The Surge wordmark, for pages outside the shell (set password). */
export function BrandMark() {
  return <img src={logo} alt="Surge" style={{ height: 34, display: 'block' }} />
}
