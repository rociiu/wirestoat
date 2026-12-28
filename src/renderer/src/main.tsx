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

window.addEventListener('beforeunload', protectDrafts)

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ViewBoundary shell><App /></ViewBoundary>
  </StrictMode>
)
