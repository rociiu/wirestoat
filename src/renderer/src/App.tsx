import { useEffect } from 'react'
import { BottomBar } from './components/BottomBar'
import { Dialogs } from './components/Dialogs'
import { ComparePicker } from './views/compare/ComparePicker'
import { PageArea } from './components/PageArea'
import { Panel } from './components/Panel'
import { TabStrip } from './components/TabStrip'
import { Toolbar } from './components/Toolbar'
import { useUi } from './store'
import { useTraffic } from './traffic'
import { applyAppSnapshot } from './lib/snapshot'
import { sendToDecoder } from './decoderStore'
import { useNet } from './netStore'
import { sendToReplay } from './replayStore'

export function App() {
  const ready = useUi((s) => s.ready)
  const toast = useUi((s) => s.toast)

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
      api.on.shortcut((name) => {
        if (name === 'newProject') openDialog({ kind: 'newProject' })
        if (name === 'toggleTraffic') togglePanel()
        if (name === 'focusSearch') {
          useUi.getState().showWorkspace('network')
          setTimeout(() => {
            const input = document.querySelector<HTMLInputElement>('.net-toolbar .search input')
            input?.focus()
            input?.select()
          }, 0)
        }
        if (name === 'sendToReplay') {
          const id = useNet.getState().selectedId
          if (id) void sendToReplay(id)
          else useUi.getState().notify('Select a request in Network first')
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
      <div className="main">
        <PageArea />
        <Panel />
      </div>
      <BottomBar />
      <Dialogs />
      <ComparePicker />
      {toast && <div className="toast">{toast}</div>}
    </div>
  )
}
