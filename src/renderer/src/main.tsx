import { applyDensity, applyTheme, isMac, loadDensity, loadTheme } from './lib/theme'
import { ViewBoundary } from './components/ViewBoundary'
import { protectDrafts } from './lib/drafts'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import './styles/base.css'
import './styles/app.css'
import './styles/dashboard.css'
import './styles/network.css'
import './styles/replay.css'
import './styles/compare.css'
import './styles/storage.css'
import './styles/traffic.css'
import './styles/notebook.css'
import './styles/guide.css'

document.documentElement.dataset.platform = isMac ? 'mac' : 'other'
applyTheme(loadTheme())
applyDensity(loadDensity())

// Chromium also matches :focus-visible on pointer-focused editable controls.
// Track input modality across the whole renderer, including portalled menus.
const root = document.documentElement
window.addEventListener('pointerdown', () => { root.dataset.pointerFocus = 'true' }, true)
window.addEventListener('keydown', (event) => {
  if (event.key === 'Tab' || event.metaKey || event.ctrlKey || event.altKey ||
      !(event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement)) {
    delete root.dataset.pointerFocus
  }
}, true)

window.addEventListener('beforeunload', protectDrafts)

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ViewBoundary shell><App /></ViewBoundary>
  </StrictMode>
)
