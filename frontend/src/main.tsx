import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
// UI type (HireLens Sans) is bundled in styles/prototype.css; mono is for codes and IDs.
import '@fontsource/jetbrains-mono/400.css'
import './styles/prototype.css'
import './styles/theme-v2.css'
import App from './App.tsx'
import { AuthProvider } from './lib/auth'
import { ToastProvider } from './ui'

// Cards and buttons: a pool of light follows the mouse (design system, page 3).
addEventListener(
  'pointermove',
  e => {
    const t = (e.target as Element | null)?.closest?.('.btn,.in.c,.dash.c') as HTMLElement | null
    if (!t) return
    const r = t.getBoundingClientRect()
    t.style.setProperty('--x', `${e.clientX - r.left}px`)
    t.style.setProperty('--y', `${e.clientY - r.top}px`)
  },
  { passive: true },
)

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <AuthProvider>
        <ToastProvider>
          <App />
        </ToastProvider>
      </AuthProvider>
    </BrowserRouter>
  </StrictMode>,
)
