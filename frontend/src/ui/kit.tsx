/* eslint-disable react-refresh/only-export-components */
/**
 * HireLens component kit. Every piece renders the exact markup and class
 * names of the design prototype (docs/design/hirelens-design-v3.html), so
 * the styles in styles/prototype.css apply unchanged.
 */
import {
  Fragment,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { Link, useNavigate } from 'react-router-dom'
import { Ic, type IconName } from './icons'

export { Ic }
export type { IconName }

const cx = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(' ')

/** Colours given to people in the design. Anyone else gets a stable colour from their name. */
const PEOPLE: Record<string, string> = {
  'Emma Roberts': '#c9363e',
  'Emma Carter': '#8448bd',
  'Sophie Bennett': '#258f80',
  'James Walker': '#3866cf',
  'Richard Evans': '#b57426',
  'Aisha Khan': '#9c345f',
  'Daniel Osei': '#3866cf',
  'Mei Lin': '#258f80',
}
const PALETTE = ['#c9363e', '#8448bd', '#258f80', '#3866cf', '#b57426', '#9c345f']

export function personColour(name: string) {
  if (PEOPLE[name]) return PEOPLE[name]
  let h = 0
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return PALETTE[h % PALETTE.length]
}

export function initialsOf(name: string) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .map(w => w[0])
    .join('')
    .slice(0, 2)
    .toUpperCase()
}

// ---------------------------------------------------------------------
// Buttons
// ---------------------------------------------------------------------
type BtnKind = 'p' | 'g' | 'q' | ''

export function Btn({
  kind = '',
  sm,
  full,
  icon,
  arrow,
  disabled,
  why,
  busy,
  busyLabel,
  onClick,
  to,
  style,
  className,
  children,
  title,
  type = 'button',
}: {
  kind?: BtnKind
  sm?: boolean
  full?: boolean
  icon?: IconName
  /** Trailing arrow that slides on hover. */
  arrow?: boolean | IconName
  disabled?: boolean
  /** Tooltip saying how to enable a disabled button. */
  why?: string
  busy?: boolean
  busyLabel?: string
  onClick?: (e: MouseEvent<HTMLElement>) => void
  to?: string
  style?: CSSProperties
  className?: string
  children?: ReactNode
  title?: string
  type?: 'button' | 'submit'
}) {
  const navigate = useNavigate()
  const off = disabled || busy
  const cls = cx('btn', kind, sm && 'sm', full && 'full', disabled && 'dis', className)
  const arrowIcon = arrow === true ? 'arrowRight' : arrow || null

  return (
    <button
      type={type}
      className={cls}
      style={{ ...style, ...(busy ? { pointerEvents: 'none' } : null) }}
      aria-disabled={off || undefined}
      title={disabled ? why ?? title : title}
      data-why={disabled ? why : undefined}
      onClick={e => {
        if (off) {
          e.preventDefault()
          return
        }
        if (to) navigate(to)
        onClick?.(e)
      }}
    >
      {busy ? <Ic n="spinner" className="spin" /> : icon ? <Ic n={icon} /> : null}
      {busy && busyLabel ? busyLabel : children}
      {arrowIcon && !busy && <Ic n={arrowIcon} className="arr" />}
    </button>
  )
}

// ---------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------
export function Hd({
  back,
  title,
  ds,
  children,
  lead,
  style,
}: {
  back?: { label: string; to: string }
  title: ReactNode
  ds?: ReactNode
  /** Actions on the right; the primary action goes last. */
  children?: ReactNode
  /** Something before the title block (an avatar, for example). */
  lead?: ReactNode
  style?: CSSProperties
}) {
  return (
    <div className="hd" style={style}>
      {lead}
      <div className="grow" style={lead ? { marginLeft: 4 } : undefined}>
        {back && (
          <Link className="bk" to={back.to} style={{ color: undefined, textDecoration: undefined }}>
            <Ic n="arrowLeft" />
            {back.label}
          </Link>
        )}
        <h1>{title}</h1>
        {ds && <div className="ds">{ds}</div>}
      </div>
      {children}
    </div>
  )
}

export function Panel({
  title,
  right,
  children,
  style,
  bodyStyle,
  className,
  bodyClassName,
}: {
  title?: ReactNode
  right?: ReactNode
  children?: ReactNode
  style?: CSSProperties
  bodyStyle?: CSSProperties
  className?: string
  bodyClassName?: string
}) {
  return (
    <div className={cx('panel', className)} style={style}>
      {title !== undefined && (
        <div className="ph">
          <h3>{title}</h3>
          <span className="sp" />
          {right}
        </div>
      )}
      <div className={cx('pb', bodyClassName)} style={bodyStyle}>
        {children}
      </div>
    </div>
  )
}

export function Kpi({ k, n, d, icon, tone = 'n' }: { k: ReactNode; n: ReactNode; d?: ReactNode; icon?: IconName; tone?: 'n' | 'a' | 'g' | 'b' | 'v' | 'red' }) {
  return (
    <div className="kpi">
      <div>
        <div className="k">{k}</div>
        <div className="n">{typeof n === 'number' ? <CountUp value={n} /> : n}</div>
        {d !== undefined && <div className="d">{d}</div>}
      </div>
      {icon && (
        <span className={`tile ${tone} s`}>
          <Ic n={icon} />
        </span>
      )}
    </div>
  )
}

export function Tile({ tone = 'n', size, icon, style }: { tone?: 'n' | 'a' | 'g' | 'b' | 'v' | 'red'; size?: 's' | 'l'; icon: IconName; style?: CSSProperties }) {
  return (
    <span className={cx('tile', tone, size)} style={style}>
      <Ic n={icon} />
    </span>
  )
}

// ---------------------------------------------------------------------
// Status and labels
// ---------------------------------------------------------------------
export type Tone = 'g' | 'a' | 'b' | 'r' | 'n' | 'v'
const CHIP_ICON: Record<Tone, IconName> = { g: 'checkCircle', a: 'alertCircle', r: 'xCircle', b: 'info', n: 'minusCircle', v: 'sparkle' }

export function Chip({ tone, icon, children, style }: { tone: Tone; icon?: IconName; children: ReactNode; style?: CSSProperties }) {
  return (
    <span className={`chip ${tone}`} style={style}>
      <Ic n={icon ?? CHIP_ICON[tone]} />
      {children}
    </span>
  )
}

export function Tag({ tone, icon, children, style }: { tone?: 'v' | 'a' | 'g' | 'b'; icon?: IconName; children: ReactNode; style?: CSSProperties }) {
  return (
    <span className={cx('tag', tone)} style={style}>
      {icon && <Ic n={icon} />}
      {children}
    </span>
  )
}

const NOTE_COLOUR = { a: '#f3b544', g: '#3fcf8e', b: '#6fa8ff', r: '#ff5f68', v: '#b49bff' }
const NOTE_ICON: Record<keyof typeof NOTE_COLOUR, IconName> = { a: 'warning', g: 'checkCircle', b: 'info', r: 'block', v: 'sparkle' }

/** Notices explain rules; they are never clickable. */
export function Note({ tone, icon, children, style }: { tone: keyof typeof NOTE_COLOUR; icon?: IconName; children: ReactNode; style?: CSSProperties }) {
  return (
    <div className="note" style={{ '--c': NOTE_COLOUR[tone], ...style } as CSSProperties}>
      <div style={{ height: '100%' }}>
        <span className="ic">
          <Ic n={icon ?? NOTE_ICON[tone]} />
        </span>
        <span>{children}</span>
      </div>
    </div>
  )
}

export function Av({ name, size = 32, initials }: { name: string; size?: number; initials?: string }) {
  return (
    <span className="av" style={{ width: size, height: size, fontSize: Math.round(size * 0.37 * 10) / 10, background: personColour(name) }}>
      {initials ?? initialsOf(name)}
    </span>
  )
}

/** A blind candidate: dashed circle with a hidden-eye icon. */
export function Bl({ size = 28 }: { size?: number }) {
  return (
    <span className="bl" style={{ width: size, height: size, fontSize: Math.round(size * 0.52) }}>
      <Ic n="eyeOff" />
    </span>
  )
}

/** Skill meters: y = met, h = partly met, anything else = not met. */
export function Meter({ values }: { values: string[] }) {
  return (
    <span className="mt">
      {values.map((v, i) => (
        <i key={i} className={v === 'y' ? 'y' : v === 'h' ? 'h' : ''} />
      ))}
    </span>
  )
}

export function Bar({ value, thin, style }: { value: number; thin?: boolean; style?: CSSProperties }) {
  const [w, setW] = useState(0)

  useEffect(() => {
    const t = requestAnimationFrame(() => setW(Math.max(0, Math.min(100, value))))
    return () => cancelAnimationFrame(t)
  }, [value])

  return (
    <span className={cx('bar', thin && 't')} style={style}>
      <i style={{ width: `${w}%`, transition: 'width .9s ease-out' }} />
    </span>
  )
}

// ---------------------------------------------------------------------
// Choices
// ---------------------------------------------------------------------
export interface SegOption<T extends string> {
  value: T
  label: ReactNode
  count?: ReactNode
  style?: CSSProperties
}

export function Seg<T extends string>({
  options,
  value,
  onChange,
  style,
  itemStyle,
  label,
}: {
  options: SegOption<T>[]
  value: T
  onChange: (v: T) => void
  style?: CSSProperties
  itemStyle?: CSSProperties
  label?: string
}) {
  const onKey = (e: KeyboardEvent<HTMLSpanElement>, i: number) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      const next = options[i + (e.key === 'ArrowRight' ? 1 : -1)]
      if (next) {
        onChange(next.value)
        const sib = (e.key === 'ArrowRight' ? e.currentTarget.nextElementSibling : e.currentTarget.previousElementSibling) as HTMLElement | null
        sib?.focus()
      }
    }
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      onChange(options[i].value)
    }
  }

  return (
    <div className="seg" style={style} role="tablist" aria-label={label}>
      {options.map((o, i) => (
        <span
          key={o.value}
          role="tab"
          tabIndex={0}
          aria-selected={o.value === value}
          className={o.value === value ? 'on' : ''}
          style={{ ...itemStyle, ...o.style }}
          onClick={() => onChange(o.value)}
          onKeyDown={e => onKey(e, i)}
        >
          {o.label}
          {o.count !== undefined && <i>{o.count}</i>}
        </span>
      ))}
    </div>
  )
}

export function Ck({ on, onChange, label, style }: { on: boolean; onChange?: (v: boolean) => void; label?: string; style?: CSSProperties }) {
  return (
    <span
      className={cx('ck', on && 'on')}
      role="checkbox"
      aria-checked={on}
      aria-label={label}
      tabIndex={0}
      style={style}
      onClick={e => {
        e.stopPropagation()
        onChange?.(!on)
      }}
      onKeyDown={e => {
        if (e.key === ' ' || e.key === 'Enter') {
          e.preventDefault()
          onChange?.(!on)
        }
      }}
    >
      {on && <Ic n="check" />}
    </span>
  )
}

export function Rd({ on }: { on: boolean }) {
  return <span className={cx('rd', on && 'on')} />
}

/** Whole line clickable: tick box and its label. */
export function CheckLine({ on, onChange, children, className = 'row', style }: { on: boolean; onChange: (v: boolean) => void; children: ReactNode; className?: string; style?: CSSProperties }) {
  return (
    <div className={className} style={{ cursor: 'pointer', ...style }} onClick={() => onChange(!on)}>
      <Ck on={on} onChange={onChange} />
      {children}
    </div>
  )
}

// ---------------------------------------------------------------------
// Fields
// ---------------------------------------------------------------------
export function Field({ label, optional, required, children, style, error }: { label?: ReactNode; optional?: boolean; required?: boolean; children: ReactNode; style?: CSSProperties; error?: string | null }) {
  return (
    <div style={{ minWidth: 0, ...style }}>
      {label && (
        <div className="lab">
          {label}
          {optional && <span className="t3" style={{ fontWeight: 400, marginLeft: -4 }}>(optional)</span>}
          {required && <span className="t3" style={{ fontWeight: 400, marginLeft: -4 }}>(required)</span>}
        </div>
      )}
      {children}
      {error && (
        <div className="errm">
          <Ic n="alertCircle" />
          {error}
        </div>
      )}
    </div>
  )
}

export function Input({
  value,
  onChange,
  icon,
  placeholder,
  type = 'text',
  error,
  style,
  onBlur,
  onKeyDown,
  readOnly,
  after,
  autoFocus,
  ariaLabel,
  inputStyle,
}: {
  value: string
  onChange?: (v: string) => void
  icon?: IconName
  placeholder?: string
  type?: string
  error?: boolean
  style?: CSSProperties
  onBlur?: () => void
  onKeyDown?: (e: KeyboardEvent<HTMLInputElement>) => void
  readOnly?: boolean
  after?: ReactNode
  autoFocus?: boolean
  ariaLabel?: string
  inputStyle?: CSSProperties
}) {
  return (
    <div className={cx('fld', error && 'err', readOnly && 'ro')} style={style}>
      {icon && <Ic n={icon} />}
      <input
        type={type}
        value={value}
        placeholder={placeholder}
        readOnly={readOnly}
        autoFocus={autoFocus}
        aria-label={ariaLabel ?? placeholder}
        aria-invalid={error || undefined}
        onChange={e => onChange?.(e.target.value)}
        onBlur={onBlur}
        onKeyDown={onKeyDown}
        style={inputStyle}
      />
      {after}
    </div>
  )
}

export function TextArea({ value, onChange, placeholder, height = 72, error, style, onBlur, ariaLabel, readOnly }: { value: string; onChange?: (v: string) => void; placeholder?: string; height?: number | string; error?: boolean; style?: CSSProperties; onBlur?: () => void; ariaLabel?: string; readOnly?: boolean }) {
  return (
    <div className={cx('fld ta', error && 'err')} style={{ height, ...style }}>
      <textarea value={value} placeholder={placeholder} aria-label={ariaLabel ?? placeholder} readOnly={readOnly} onChange={e => onChange?.(e.target.value)} onBlur={onBlur} />
    </div>
  )
}

export interface SelectOption<T extends string> {
  value: T
  label: ReactNode
  hint?: ReactNode
}

/** Dropdown: a field with a chevron and a list that opens below it. */
export function Select<T extends string>({
  value,
  options,
  onChange,
  icon,
  style,
  placeholder = 'Choose',
  ariaLabel,
  disabled,
  render,
}: {
  value: T | ''
  options: SelectOption<T>[]
  onChange: (v: T) => void
  icon?: IconName
  style?: CSSProperties
  placeholder?: string
  ariaLabel?: string
  disabled?: boolean
  render?: (o: SelectOption<T> | undefined) => ReactNode
}) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const current = options.find(o => o.value === value)

  useEffect(() => {
    if (!open) return
    const close = (e: globalThis.MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [open])

  return (
    <div ref={box} style={{ position: 'relative', minWidth: 0, ...style }}>
      <div
        className={cx('fld', disabled && 'ro')}
        role="combobox"
        aria-expanded={open}
        aria-label={ariaLabel}
        tabIndex={disabled ? -1 : 0}
        style={{ cursor: disabled ? 'default' : 'pointer' }}
        onClick={() => !disabled && setOpen(o => !o)}
        onKeyDown={e => {
          if (disabled) return
          if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown') {
            e.preventDefault()
            setOpen(true)
          }
          if (e.key === 'Escape') setOpen(false)
        }}
      >
        {icon && <Ic n={icon} />}
        <span className="grow nw" style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {render ? render(current) : current?.label ?? <span className="t3">{placeholder}</span>}
        </span>
        {!disabled && <Ic n="chevronDown" style={{ fontSize: 18 }} />}
      </div>
      {open && (
        <div className="pop" style={{ left: 0, right: 0, top: 'calc(100% + 6px)', maxHeight: 320, overflowY: 'auto' }} role="listbox">
          {options.map(o => (
            <div
              key={o.value}
              className="opt"
              role="option"
              tabIndex={0}
              aria-selected={o.value === value}
              onClick={() => {
                onChange(o.value)
                setOpen(false)
              }}
              onKeyDown={e => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  onChange(o.value)
                  setOpen(false)
                }
                if (e.key === 'ArrowDown') (e.currentTarget.nextElementSibling as HTMLElement | null)?.focus()
                if (e.key === 'ArrowUp') (e.currentTarget.previousElementSibling as HTMLElement | null)?.focus()
                if (e.key === 'Escape') setOpen(false)
              }}
            >
              <span>{o.label}</span>
              {o.value === value ? <Ic n="check" /> : o.hint ? <span className="s12 t3">{o.hint}</span> : null}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------
// Dialogs
// ---------------------------------------------------------------------
export function Dialog({
  width = 500,
  icon = 'checkCircle',
  tone = 'red',
  title,
  sub,
  children,
  footer,
  onClose,
}: {
  width?: number
  icon?: IconName
  tone?: 'red' | 'a' | 'g' | 'b' | 'v' | 'n'
  title: ReactNode
  sub?: ReactNode
  children: ReactNode
  footer?: ReactNode
  onClose: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)

  // Pages pass a new onClose each time they redraw, which includes every letter
  // typed. Keeping it here means the cursor is only placed when the box opens.
  const close = useRef(onClose)
  useEffect(() => {
    close.current = onClose
  })

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') close.current()
    }
    window.addEventListener('keydown', onKey)
    const box = ref.current
    const first = box?.querySelector<HTMLElement>('input:not([type="file"]),textarea') ?? box?.querySelector<HTMLElement>('[tabindex="0"]')
    first?.focus({ preventScroll: true })
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const host = document.getElementById('dl') ?? document.body

  return createPortal(
    <>
      <div className="dim" onClick={onClose} />
      <div className="dlgw" onMouseDown={e => e.target === e.currentTarget && onClose()}>
        <div className="dlg" style={{ width }} role="dialog" aria-modal="true" ref={ref}>
          <div className="dh">
            <span className={`tile ${tone}`}>
              <Ic n={icon} />
            </span>
            <div>
              <h2>{title}</h2>
              {sub && <div className="sub" style={{ fontSize: 13 }}>{sub}</div>}
            </div>
            <span className="x" role="button" tabIndex={0} aria-label="Close" onClick={onClose} onKeyDown={e => e.key === 'Enter' && onClose()}>
              <Ic n="close" />
            </span>
          </div>
          <div className="db">{children}</div>
          {footer && <div className="df">{footer}</div>}
        </div>
      </div>
    </>,
    host,
  )
}

// ---------------------------------------------------------------------
// States
// ---------------------------------------------------------------------
/** Shimmering grey lines where text will appear. */
export function Shimmer({ lines = 3 }: { lines?: number }) {
  return (
    <div className="col" style={{ gap: 9 }} role="status" aria-busy="true" aria-label="Loading">
      {Array.from({ length: lines }, (_, i) => (
        <div key={i} className="shim" style={{ height: 14, borderRadius: 6, width: `${92 - i * 13}%` }} />
      ))}
    </div>
  )
}

export function PageLoading() {
  return (
    <div className="panel" style={{ flex: 1 }}>
      <div className="pb">
        <Shimmer lines={6} />
      </div>
    </div>
  )
}

export function PageError({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="col" style={{ gap: 12, maxWidth: 560 }}>
      <Note tone="r" icon="alertCircle">
        {message}
      </Note>
      {onRetry && (
        <div>
          <Btn icon="refresh" onClick={onRetry}>
            Try again
          </Btn>
        </div>
      )}
    </div>
  )
}

export function Spinner() {
  return <Ic n="spinner" className="spin" />
}

/** Numbered step bar used by the position and upload flows. */
export function StepBar({ steps, current, width = 690 }: { steps: string[]; current: number; width?: number }) {
  const dot = { width: 23, height: 23, borderRadius: '50%', display: 'grid', placeItems: 'center', fontSize: 12 } as CSSProperties
  return (
    <div className="row" style={{ width, fontSize: 13.5 }}>
      {steps.map((s, i) => (
        <Fragment key={s}>
          {i > 0 && <span className="hr sp" />}
          <span className="row" style={{ gap: 9, fontWeight: i === current ? 600 : 400, color: i <= current ? '#fff' : '#bdb5b7' }}>
            <span style={{ ...dot, ...(i === current ? { background: '#d8323b' } : i < current ? { background: '#1f5a3e', color: '#7ff0b8' } : { border: '1.5px solid #b08f93' }) }}>
              {i < current ? <Ic n="check" /> : i + 1}
            </span>
            {s}
          </span>
        </Fragment>
      ))}
    </div>
  )
}

/** A number that counts to its value, starting from `initial` and then from whatever it last showed. */
function useCountUp(value: number, ms = 900, initial = 0) {
  const [shown, setShown] = useState(initial)
  const from = useRef(initial)
  useEffect(() => {
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const start = performance.now()
    const a = from.current
    let raf = 0
    const step = (t: number) => {
      const p = still ? 1 : Math.max(0, Math.min(1, (t - start) / ms))
      from.current = a + (value - a) * (1 - Math.pow(1 - p, 3))
      setShown(from.current)
      if (p < 1) raf = requestAnimationFrame(step)
    }
    raf = requestAnimationFrame(step)
    return () => cancelAnimationFrame(raf)
  }, [value, ms])
  return shown
}

export function CountUp({ value, decimals = 0 }: { value: number; decimals?: number }) {
  return <>{useCountUp(value).toFixed(decimals)}</>
}

/** Score ring that fills and counts to the value over a second. `from` is the previous score after a re-score. */
export function Ring({ value, from = 0, size = 86 }: { value: number; from?: number; size?: number }) {
  const shown = useCountUp(value, 1000, from)
  const c = 2 * Math.PI * 37
  return (
    <svg width={size} height={size} viewBox="0 0 86 86">
      <circle cx="43" cy="43" r="37" fill="none" stroke="#43282b" strokeWidth="7" />
      <circle cx="43" cy="43" r="37" fill="none" stroke="#d8323b" strokeWidth="7" strokeLinecap="round" strokeDasharray={`${(c * shown) / 100} ${c}`} transform="rotate(-90 43 43)" />
      <text x="43" y="52" textAnchor="middle" fontSize="26" fontWeight="700" fill="#fff">
        {Math.round(shown)}
      </text>
    </svg>
  )
}

/** Blinded CV text: headings become h5, redactions become grey bars. */
export function Paper({ text, mark }: { text: string; mark?: string | null }) {
  const lines = text.split('\n')
  const needle = (mark ?? '').replace(/…$/, '').trim().toLowerCase().slice(0, 40)
  const markLine = (line: string) => {
    const parts = line.split(/(█+)/)
    const body = parts.map((p, i) => (/^█+$/.test(p) ? <u key={i} style={{ width: Math.min(160, p.length * 22) }} /> : <Fragment key={i}>{p}</Fragment>))
    return needle && line.toLowerCase().includes(needle.slice(0, 25)) ? <mark>{body}</mark> : <>{body}</>
  }
  return (
    <div className="paper">
      <div style={{ display: 'flex', gap: 11, alignItems: 'center', marginBottom: 12 }}>
        <span style={{ width: 40, height: 40, borderRadius: '50%', background: '#1d1718' }} />
        <span>
          <u style={{ width: 172, display: 'block', marginBottom: 7 }} />
          <u style={{ width: 128, display: 'block', height: 7 }} />
        </span>
      </div>
      {lines.map((line, i) => {
        const t = line.trim()
        if (!t) return null
        if (t.length < 40 && t === t.toUpperCase() && /[A-Z]{3}/.test(t)) return <h5 key={i}>{t}</h5>
        return (
          <Fragment key={i}>
            {markLine(t)}{' '}
          </Fragment>
        )
      })}
    </div>
  )
}
