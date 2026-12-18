// SYS-01: users are logged out after a period of inactivity.

export const IDLE_MINUTES = 30
const LIMIT = IDLE_MINUTES * 60 * 1000
// Shared by all tabs, so working in one tab keeps the others signed in.
const KEY = 'hirelens_last_activity'
export const IDLE_FLAG = 'hirelens_idle_signout'

export function isIdle(now = Date.now()): boolean {
  const last = Number(localStorage.getItem(KEY))

  return last > 0 && now - last >= LIMIT
}

export function markActive(now = Date.now()) {
  localStorage.setItem(KEY, String(now))
}

/** Calls onIdle once nothing has been touched for the whole limit. Returns a function that stops watching. */
export function watchIdle(onIdle: () => void): () => void {
  let done = false
  let written = 0

  const expire = () => {
    if (done) return
    done = true
    onIdle()
  }
  const check = () => {
    if (isIdle()) expire()
  }
  const activity = () => {
    // Check before recording: the first click after a long break must not restart the clock.
    if (isIdle()) return expire()
    if (Date.now() - written < 5000) return
    written = Date.now()
    markActive(written)
  }
  const events = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart']

  // A session from before this check existed starts counting now.
  if (!localStorage.getItem(KEY)) markActive()
  check()
  events.forEach(e => window.addEventListener(e, activity, { capture: true, passive: true }))
  document.addEventListener('visibilitychange', check)
  const timer = window.setInterval(check, 15000)

  return () => {
    events.forEach(e => window.removeEventListener(e, activity, { capture: true }))
    document.removeEventListener('visibilitychange', check)
    window.clearInterval(timer)
  }
}
