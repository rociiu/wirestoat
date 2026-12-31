import { Tooltip } from './components/Tooltip'
import { Notifications } from './components/Notifications'
import { useEffect, useState } from 'react'
import { startLoad } from './lib/startup'
import { Logo } from './components/Icon'
import { Dialogs } from './components/Dialogs'
import { ComparePicker } from './views/compare/ComparePicker'
import { Palette } from './components/Palette'
import { StatusBar } from './components/StatusBar'
import { Sidebar } from './components/Sidebar'
import { TopBar } from './components/TopBar'
import { Workspace } from './components/Workspace'
import { useUi } from './store'
import { useTraffic } from './traffic'
import { applyAppSnapshot } from './lib/snapshot'
import { isCurrentProject, projectGeneration } from './lib/projectGeneration'
import { sendToDecoder } from './decoderStore'
import { useNet } from './netStore'
import { useWs } from './wsStore'
import * as actions from './lib/actions'
import { sendToReplay } from './replayStore'
import { useIntruder } from './intruderStore'
import { useSequences } from './sequenceStore'
import { useIntercept } from './interceptStore'
import { useAuthz } from './authzStore'
import { useOast } from './oastStore'
import { useProxy } from './proxyStore'
import { DecodePopover } from './components/DecodePopover'
import { useOverlay } from './components/Menu'

/** Blocks the app (and hides the native page view) while a slow operation runs. */
function BusyOverlay({ label }: { label: string }) {
  useOverlay(true)
  return (
    <div className="overlay-backdrop dim busy" role="status" aria-live="polite">
      <div className="busy-box">
        <span className="spinner" />
        {label}
      </div>
    </div>
  )
}

export function App() {
  const ready = useUi((s) => s.ready)
  const busy = useUi((s) => s.busy)
  const sidebarCollapsed = useUi((s) => s.sidebarCollapsed)

  const [attempt, setAttempt] = useState(0)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    return startLoad(() => window.wirestoat.app.snapshot(), applyAppSnapshot, () => setFailed(true))
  }, [attempt])

  useEffect(() => {
    const api = window.wirestoat
    const { setTabs, openDialog } = useUi.getState()
    const bootGen = projectGeneration()
    void api.intercept.state().then((s) => isCurrentProject(bootGen) && useIntercept.getState()._apply(s)).catch(() => {})
    void api.authz.state().then((s) => isCurrentProject(bootGen) && useAuthz.getState()._apply(s)).catch(() => {})
    void api.oast.state().then((s) => isCurrentProject(bootGen) && useOast.getState()._apply(s)).catch(() => {})
    void api.proxy.state().then((s) => useProxy.getState()._apply(s)).catch(() => {})
    const offs = [
      api.on.tabs(({ tabs, activeTabId, detached }) => {
        setTabs(tabs, activeTabId)
        useUi.getState().setBrowserDetached(detached)
        // A session created elsewhere (or restored) may not be known yet.
        const known = useUi.getState().sessions
        if (tabs.some((t) => !known.some((s) => s.id === t.sessionId))) {
          const gen = projectGeneration()
          void api.app.snapshot().then((s) => isCurrentProject(gen) && useUi.getState().setSessions(s.sessions)).catch(() => {})
        }
      }),
      api.on.traffic((batch) => useTraffic.getState().upsert(batch)),
      api.on.decoder((text) => sendToDecoder(text)),
      api.on.ws((batch) => useWs.getState().add(batch)),
      api.on.wsClient((ev) => useWs.getState().ingestClient(ev)),
      api.on.intruder((p) => useIntruder.getState()._ingest(p)),
      api.on.intercept((s) => useIntercept.getState()._apply(s)),
      api.on.sequence((p) => useSequences.getState()._ingest(p)),
      api.on.authz((s) => useAuthz.getState()._apply(s)),
      api.on.oast((s) => useOast.getState()._apply(s)),
      api.on.proxy((s) => useProxy.getState()._apply(s)),
      api.on.authPrompt((prompt) => openDialog({ kind: 'httpAuth', prompt })),
      api.on.notice((n) => useUi.getState().notify(n.message, n.tone ?? 'info')),
      api.on.shortcut((name) => {
        const ui = useUi.getState()
        if (ui.busy) return
        if (ui.dialog?.kind === 'userGuide') {
          if (name === 'focusSearch' || name === 'userGuide') document.querySelector<HTMLInputElement>('.guide-search input')?.select()
          return
        }
        // When command palette is open, only ⌘K toggles it closed; block all other global shortcuts.
        if (ui.paletteOpen) {
          if (name === 'palette') ui.setPaletteOpen(false)
          return
        }
        // Gate global shortcuts whenever any modal dialog or overlay (e.g. HTTP Auth, Settings) is active.
        if (ui.dialog || ui.overlays > 0) return
        if (name === 'userGuide') openDialog({ kind: 'userGuide' })
        // ⌘L reveals a hidden browser before its address bar takes focus.
        if (name === 'focusAddress' && !useUi.getState().browserShown && useUi.getState().workspaceTab !== 'browser') useUi.getState().toggleBrowser()
        if (name === 'toggleIntercept') void useIntercept.getState().toggle()
        if (name === 'newProject') openDialog({ kind: 'newProject' })
        if (name === 'openSettings') useUi.getState().openSettings()
        if (name === 'toggleBrowser') useUi.getState().toggleBrowser()
        if (name === 'toggleTraffic') useUi.getState().toggleBrowserOnly()
        if (name === 'maximizePanel') useUi.getState().toggleFocus()
        if (name === 'palette') useUi.getState().setPaletteOpen(true)
        if (name === 'focusSearch') actions.triggerFindOrFilter()
        if (name === 'sendToReplay') {
          const id = useNet.getState().selectedId
          if (id) void sendToReplay(id)
          else useUi.getState().notify('Select a request in Traffic first', 'warning')
        }
      })
    ]
    return () => offs.forEach((off) => off())
  }, [])

  if (failed || !ready) {
    return (
      <main className="start-screen">
        <div className="inner">
          <Logo size={40} />
          {failed ? (
            <>
              <h1 role="alert">Wirestoat couldn’t open your project</h1>
              <p>Try again. If the problem continues, quit and reopen Wirestoat.</p>
              <button className="btn primary" autoFocus onClick={() => {
                setFailed(false)
                setAttempt((value) => value + 1)
              }}>Try again</button>
            </>
          ) : <p role="status">Opening your project…</p>}
        </div>
      </main>
    )
  }
  return (
    <>
      <div className={`app${sidebarCollapsed ? ' sidebar-collapsed' : ''}`} inert={!!busy}
        onKeyDown={(e) => {
          // Escape closes the open picker before its containing dialog.
          if (e.key === 'Escape' && e.target instanceof HTMLOptionElement) e.stopPropagation()
        }}
      >
        <Sidebar />
        <div className="main">
          <TopBar />
          <Workspace />
          <Notifications />
          <StatusBar />
        </div>
        <Dialogs />
        <ComparePicker />
        <DecodePopover />
        <Palette />
      </div>
      <Tooltip />
      {busy && <BusyOverlay label={busy} />}
    </>
  )
}
