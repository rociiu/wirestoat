import { useEffect } from 'react'
import { Dialogs } from './components/Dialogs'
import { ComparePicker } from './views/compare/ComparePicker'
import { PageArea } from './components/PageArea'
import { Palette } from './components/Palette'
import { StatusBar } from './components/StatusBar'
import { Panel } from './components/Panel'
import { TabStrip } from './components/TabStrip'
import { Toolbar } from './components/Toolbar'
import { useUi } from './store'
import { useTraffic } from './traffic'
import { applyAppSnapshot } from './lib/snapshot'
import { sendToDecoder } from './decoderStore'
import { useNet } from './netStore'
import { useWs } from './wsStore'
import { focusTrafficFilter } from './lib/actions'
import { sendToReplay } from './replayStore'
import { useIntruder } from './intruderStore'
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
  const toast = useUi((s) => s.toast)
  const dockBottom = useUi((s) => s.dock === 'bottom')
  const busy = useUi((s) => s.busy)

  useEffect(() => {
    const api = window.tracebit
    const { setTabs, openDialog, togglePanel } = useUi.getState()
    void api.app.snapshot().then(applyAppSnapshot)
    const offs = [
      api.on.tabs(({ tabs, activeTabId }) => {
        setTabs(tabs, activeTabId)
        // A session created elsewhere (or restored) may not be known yet.
        const known = useUi.getState().sessions
        if (tabs.some((t) => !known.some((s) => s.id === t.sessionId))) void api.app.snapshot().then((s) => useUi.getState().setSessions(s.sessions))
      }),
      api.on.traffic((batch) => useTraffic.getState().upsert(batch)),
      api.on.decoder((text) => sendToDecoder(text)),
      api.on.ws((batch) => useWs.getState().add(batch)),
      api.on.intruder((p) => useIntruder.getState()._ingest(p)),
      api.on.shortcut((name) => {
        if (name === 'newProject') openDialog({ kind: 'newProject' })
        if (name === 'toggleTraffic') togglePanel()
        if (name === 'maximizePanel') useUi.getState().toggleMaximized()
        if (name === 'palette') useUi.getState().setPaletteOpen(!useUi.getState().paletteOpen)
        if (name === 'focusSearch') focusTrafficFilter()
        if (name === 'sendToReplay') {
          const id = useNet.getState().selectedId
          if (id) void sendToReplay(id)
          else useUi.getState().notify('Select a request in Traffic first')
        }
      })
    ]
    return () => offs.forEach((off) => off())
  }, [])

  if (!ready) return null
  return (
    <div className="app">
      <TabStrip />
      <Toolbar />
      <div className={`main${dockBottom ? ' dock-bottom' : ''}`}>
        <PageArea />
        <Panel />
      </div>
      <StatusBar />
      <Dialogs />
      <ComparePicker />
      <Palette />
      {busy && <BusyOverlay label={busy} />}
      {toast && <div className="toast">{toast}</div>}
    </div>
  )
}
