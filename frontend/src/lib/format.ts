const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

export function timeAgo(iso: string | null | undefined): string {
  if (!iso) return '—'

  const diff = Date.now() - Date.parse(iso)

  if (Number.isNaN(diff)) return '—'

  const minutes = Math.round(diff / 60000)

  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes} min ago`

  const hours = Math.round(minutes / 60)

  if (hours < 24) return `${hours}h ago`

  const days = Math.round(hours / 24)

  if (days === 1) return 'yesterday'
  if (days < 7) return `${days} days ago`

  return shortDate(iso)
}

export function shortDate(iso: string | null | undefined): string {
  if (!iso) return '—'

  const d = new Date(iso)

  if (Number.isNaN(d.getTime())) return '—'

  return `${d.getDate()} ${MONTHS[d.getMonth()]}${d.getFullYear() !== new Date().getFullYear() ? ` ${d.getFullYear()}` : ''}`
}

export function dateTime(iso: string | null | undefined): string {
  if (!iso) return '—'

  const d = new Date(iso)

  if (Number.isNaN(d.getTime())) return '—'

  return `${shortDate(iso)} · ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

export function clock(iso: string | null | undefined): string {
  if (!iso) return '—'

  const d = new Date(iso)

  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

export function greeting(): string {
  const hour = new Date().getHours()

  if (hour < 12) return 'Good morning'
  if (hour < 18) return 'Good afternoon'

  return 'Good evening'
}

export function firstName(name: string | null | undefined): string {
  return (name ?? '').trim().split(/\s+/)[0] ?? ''
}

/** Whole years for display ("7 yrs"); under a year shows "<1". */
export function years(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—'

  return value < 1 ? '<1' : String(Math.round(value))
}

export function plural(count: number, word: string, pluralWord?: string): string {
  return `${count} ${count === 1 ? word : pluralWord ?? `${word}s`}`
}

export function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`

  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

// Saturated mid tones that read on the dark plum canvas.
const AVATAR_COLOURS = ['#c9363e', '#8448bd', '#258f80', '#3866cf', '#b57426', '#9c345f', '#2f8f5b', '#5f5fd0']

export function avatarColour(seed: string): string {
  let hash = 0

  for (const ch of seed) hash = (hash * 31 + ch.charCodeAt(0)) | 0

  return AVATAR_COLOURS[Math.abs(hash) % AVATAR_COLOURS.length]
}

export function scoreColour(score: number | null | undefined): string {
  if (score === null || score === undefined) return '#6b474b'
  if (score >= 85) return '#3fcf8e'
  if (score >= 60) return '#f3b544'

  return '#ff5f68'
}
