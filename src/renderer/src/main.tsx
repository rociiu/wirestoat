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

window.addEventListener('beforeunload', protectDrafts)

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ViewBoundary shell><App /></ViewBoundary>
  </StrictMode>
)
