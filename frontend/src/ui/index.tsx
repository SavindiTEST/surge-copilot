/* eslint-disable react-refresh/only-export-components */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { AlertCircle, Inbox, X } from 'lucide-react'
import api, { errorMessage, pageCache } from '../api'
import { Ic } from './icons'
import { avatarColour, scoreColour } from '../lib/format'

// ---------------------------------------------------------------------
// Toasts: slide up from the bottom right and leave after 2.6 s.
// Undoable actions keep an Undo link (and a shrinking bar).
// ---------------------------------------------------------------------
export interface ToastOptions {
  error?: boolean
  undo?: () => void
  /** How long the toast stays, in ms. */
  ms?: number
}

interface ToastItem extends ToastOptions {
  id: number
  text: string
}

type ToastFn = (text: string, options?: boolean | ToastOptions) => void

const ToastContext = createContext<ToastFn>(() => undefined)

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<ToastItem | null>(null)
  const nextId = useRef(1)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)

  const push = useCallback<ToastFn>((text, options) => {
    const opts: ToastOptions = typeof options === 'boolean' ? { error: options } : options ?? {}
    const id = nextId.current++
    const ms = opts.ms ?? (opts.undo ? 30000 : opts.error ? 6000 : 2600)

    clearTimeout(timer.current)
    setToast({ id, text, ...opts, ms })
    timer.current = setTimeout(() => setToast(t => (t?.id === id ? null : t)), ms)
  }, [])

  return (
    <ToastContext.Provider value={push}>
      {children}
      <div role="status" aria-live="polite">
        {toast && (
          <div key={toast.id} className={`toast${toast.error ? ' err' : ''}`}>
            {toast.error ? (
              <Ic n="alertCircle" />
            ) : (
              <svg className="okmark" viewBox="0 0 24 24" aria-hidden="true">
                <circle cx="12" cy="12" r="10" pathLength="1" />
                <path d="M7.5 12.5l3 3 6-6.5" pathLength="1" />
              </svg>
            )}
            <span>{toast.text}</span>
            {toast.undo && (
              <b
                tabIndex={0}
                role="button"
                onClick={() => {
                  setToast(null)
                  toast.undo?.()
                }}
                onKeyDown={e => {
                  if (e.key === 'Enter') {
                    setToast(null)
                    toast.undo?.()
                  }
                }}
              >
                Undo
              </b>
            )}
            {toast.undo && <span className="ubar" style={{ animationDuration: `${toast.ms}ms` }} />}
          </div>
        )}
      </div>
    </ToastContext.Provider>
  )
}

// ---------------------------------------------------------------------
// Data loading
// ---------------------------------------------------------------------
export function useToast() {
  return useContext(ToastContext)
}

export function useLoad<T>(url: string | null, params?: Record<string, unknown>) {
  const key = JSON.stringify(params ?? {})
  const page = url ? `${url} ${key}` : ''
  const [data, setData] = useState<T | null>(() => (pageCache.entries.get(page) as T | undefined) ?? null)
  const [shown, setShown] = useState(page)
  const [error, setError] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  const [settled, setSettled] = useState('')
  // Moving to something already seen shows it straight away.
  if (shown !== page) {
    setShown(page)
    const hit = pageCache.entries.get(page) as T | undefined
    if (hit !== undefined) setData(hit)
  }
  const request = `${url} ${key} ${tick}`
  // Loading until the answer to the latest request has arrived.
  const loading = Boolean(url) && settled !== request

  useEffect(() => {
    if (!url) return

    let alive = true
    const version = pageCache.version

    api
      .get<T>(url, { params: JSON.parse(key) })
      .then(({ data: result }) => {
        if (!alive) return
        if (version === pageCache.version) pageCache.entries.set(`${url} ${key}`, result)
        // Unchanged data keeps the same object, so anything typed on the page is not reset.
        setData(previous => (tick === 0 && JSON.stringify(previous) === JSON.stringify(result) ? previous : result))
        setError(null)
      })
      .catch(err => {
        if (alive) setError(errorMessage(err, 'Unable to load this page'))
      })
      .finally(() => {
        if (alive) setSettled(request)
      })

    return () => {
      alive = false
    }
  }, [url, key, request, tick])

  const reload = useCallback(() => setTick(t => t + 1), [])

  return { data, setData, error, loading, reload }
}

/**
 * Resets local state when `key` changes, for example when fresh data arrives.
 * `apply` runs during render, so it may only set this component's own state.
 */
export function useSync<T>(key: T, apply: (key: T) => void) {
  const [seen, setSeen] = useState<{ key: T } | null>(null)

  if (!seen || !Object.is(seen.key, key)) {
    setSeen({ key })
    apply(key)
  }
}

/** Runs an action with a busy flag and toast feedback. */
export function useAction() {
  const toast = useToast()
  const [busy, setBusy] = useState<string | null>(null)

  const run = useCallback(
    async <T,>(key: string, action: () => Promise<T>, success?: string | ((result: T) => string)): Promise<T | undefined> => {
      setBusy(key)

      try {
        const result = await action()

        if (success) toast(typeof success === 'function' ? success(result) : success)

        return result
      } catch (err) {
        toast(errorMessage(err), true)

        return undefined
      } finally {
        setBusy(null)
      }
    },
    [toast],
  )

  return { busy, run }
}

// ---------------------------------------------------------------------
// Primitives
// ---------------------------------------------------------------------
export function Loading({ label = 'Loading…' }: { label?: string }) {
  return (
    <div className="loading" role="status" aria-live="polite" aria-busy="true">
      <div className="loading-lines" aria-hidden="true">
        <span />
        <span />
        <span />
      </div>
      <span className="loading-label">{label}</span>
    </div>
  )
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="empty">
      <AlertCircle size={28} />
      <div className="title">Something went wrong</div>
      <div>{message}</div>
      {onRetry && (
        <button className="btn sm mt-8" onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  )
}

export function Empty({
  title,
  children,
  icon,
  action,
}: {
  title: string
  children?: ReactNode
  icon?: ReactNode
  action?: ReactNode
}) {
  return (
    <div className="empty">
      {icon ?? <Inbox size={28} />}
      <div className="title">{title}</div>
      {children && <div>{children}</div>}
      {action && <div className="mt-8">{action}</div>}
    </div>
  )
}

export type ChipTone = 'grey' | 'purple' | 'green' | 'amber' | 'red' | 'blue' | 'solid-green' | 'dark'

export function Chip({
  tone = 'grey',
  children,
  small,
  title,
  icon,
}: {
  tone?: ChipTone
  children: ReactNode
  small?: boolean
  title?: string
  icon?: ReactNode
}) {
  return (
    <span className={`chip ${tone}${small ? ' sm' : ''}`} title={title}>
      {icon}
      {children}
    </span>
  )
}

export function Avatar({
  name,
  initials,
  size,
  blind,
}: {
  name?: string | null
  initials?: string | null
  size?: 'sm' | 'lg'
  blind?: boolean
}) {
  const text =
    initials ??
    (name ?? '?')
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .map((p, i, all) => (i === 0 || i === all.length - 1 ? p[0] : ''))
      .join('')
      .toUpperCase()
      .slice(0, 2)

  if (blind) {
    return (
      <span className={`avatar blind${size ? ` ${size}` : ''}`} aria-hidden>
        ?
      </span>
    )
  }

  return (
    <span className={`avatar${size ? ` ${size}` : ''}`} style={{ background: avatarColour(name ?? text) }} aria-hidden>
      {text || '?'}
    </span>
  )
}

export function ScoreRing({ score, size = 40, stroke = 4 }: { score: number | null | undefined; size?: number; stroke?: number }) {
  const r = (size - stroke) / 2
  const c = 2 * Math.PI * r
  const value = score ?? 0
  const colour = scoreColour(score)

  return (
    <span className="score-ring" style={{ width: size, height: size }} title={score == null ? 'Not scored' : `${score} / 100`}>
      <svg width={size} height={size}>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="#43282b" strokeWidth={stroke} />
        {score != null && (
          <circle
            cx={size / 2}
            cy={size / 2}
            r={r}
            fill="none"
            stroke={colour}
            strokeWidth={stroke}
            strokeDasharray={c}
            strokeDashoffset={c * (1 - Math.max(0, Math.min(100, value)) / 100)}
            strokeLinecap="round"
          />
        )}
      </svg>
      <b style={{ fontSize: size * 0.32, color: score == null ? 'var(--faint)' : 'var(--text)' }}>{score == null ? '—' : score}</b>
    </span>
  )
}

export function Dots({ values, nice }: { values: string[]; nice?: boolean }) {
  return (
    <span className={`dots${nice ? ' nice' : ''}`}>
      {values.map((v, i) => (
        <span key={i} className={v} title={v} />
      ))}
    </span>
  )
}

export function Bar({ value, tone }: { value: number; tone?: 'green' | 'purple' | 'amber' }) {
  return (
    <div className={`bar${tone ? ` ${tone}` : ''}`}>
      <span style={{ width: `${Math.max(0, Math.min(100, value))}%` }} />
    </div>
  )
}

export type TileTone = 'red' | 'amber' | 'green' | 'blue' | 'purple'

/** Rounded icon square used on KPIs, to-do rows and notes. */
export function Tile({ tone, size, children }: { tone?: TileTone; size?: 'sm' | 'lg'; children: ReactNode }) {
  return <span className={`tile${tone ? ` ${tone}` : ''}${size ? ` ${size}` : ''}`}>{children}</span>
}

export function Kpi({
  label,
  value,
  hint,
  hintTone,
  icon,
  iconTone,
}: {
  label: string
  value: ReactNode
  hint?: ReactNode
  hintTone?: 'green' | 'red' | 'amber'
  icon?: ReactNode
  iconTone?: TileTone
}) {
  return (
    <div className="card kpi">
      {icon && (
        <span className="kpi-icon">
          <Tile tone={iconTone} size="sm">
            {icon}
          </Tile>
        </span>
      )}
      <div className="label">{label}</div>
      <div className="value">{value}</div>
      {hint !== undefined && hint !== null && <div className={`hint${hintTone ? ` ${hintTone}-text` : ''}`}>{hint}</div>}
    </div>
  )
}

export function PageHead({ title, sub, actions, eyebrow }: { title: ReactNode; sub?: ReactNode; actions?: ReactNode; eyebrow?: ReactNode }) {
  return (
    <div className="page-head">
      <div className="grow">
        {eyebrow && <div className="eyebrow" style={{ marginBottom: 4 }}>{eyebrow}</div>}
        <h1>{title}</h1>
        {sub && <div className="sub">{sub}</div>}
      </div>
      {actions && <div className="row wrap">{actions}</div>}
    </div>
  )
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  light,
  small,
}: {
  value: T
  options: { value: T; label: ReactNode }[]
  onChange: (value: T) => void
  light?: boolean
  small?: boolean
}) {
  return (
    <div className={`segmented${light ? ' light' : ''}${small ? ' sm' : ''}`} role="tablist">
      {options.map(o => (
        <button key={o.value} type="button" role="tab" aria-selected={o.value === value} className={o.value === value ? 'on' : ''} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  )
}

export function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (value: boolean) => void; label?: ReactNode }) {
  return (
    <label className="toggle">
      <input type="checkbox" checked={checked} onChange={e => onChange(e.target.checked)} />
      <span className="track" />
      {label}
    </label>
  )
}

export function Modal({
  title,
  onClose,
  children,
  footer,
  wide,
}: {
  title: ReactNode
  onClose: () => void
  children: ReactNode
  footer?: ReactNode
  wide?: boolean
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }

    window.addEventListener('keydown', onKey)

    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div className="modal-backdrop" onMouseDown={e => e.target === e.currentTarget && onClose()}>
      <div className={`modal${wide ? ' wide' : ''}`} role="dialog" aria-modal="true">
        <div className="modal-head">
          <h3>{title}</h3>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  )
}

export function Steps({ steps, current }: { steps: string[]; current: number }) {
  return (
    <div className="steps">
      {steps.map((label, i) => (
        <div key={label} className="row" style={{ gap: 10 }}>
          {i > 0 && <span className="step-line" />}
          <div className={`step${i === current ? ' active' : i < current ? ' done' : ''}`}>
            <span className="num">{i < current ? '✓' : i + 1}</span>
            {label}
          </div>
        </div>
      ))}
    </div>
  )
}

export function Field({ label, children, hint }: { label: ReactNode; children: ReactNode; hint?: ReactNode }) {
  return (
    <div className="field">
      <label>{label}</label>
      {children}
      {hint && <div className="tiny muted">{hint}</div>}
    </div>
  )
}

export const STAGE_TONES: Record<string, ChipTone> = {
  applied: 'grey',
  screened: 'blue',
  shortlisted: 'dark',
  interview: 'amber',
  manager_review: 'blue',
  offer: 'green',
  hired: 'solid-green',
  closed: 'grey',
}

export function StageChip({ stage, label }: { stage: string; label: string }) {
  return <Chip tone={STAGE_TONES[stage] ?? 'grey'}>{label}</Chip>
}
