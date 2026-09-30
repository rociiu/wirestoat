import { useCallback, useRef, useState } from 'react'
import { useUi, type WorkspaceTab } from '@/store'
import { useTraffic } from '@/traffic'
import { useReplay } from '@/replayStore'
import { useNotebook } from '@/notebookStore'
import { WorkspaceView } from '../views/WorkspaceView'
import { Icon } from './Icon'

const MIN_W = 320
const MIN_H = 180

export const WORKSPACES: Array<{ id: WorkspaceTab; label: string; hint: string }> = [
  { id: 'traffic', label: 'Traffic', hint: 'Everything the page sent and received' },
  { id: 'replay', label: 'Replay', hint: 'Edit, resend and compare requests' },
  { id: 'page', label: 'Page', hint: 'Overview, passive observations and storage of the current page' },
  { id: 'notebook', label: 'Notebook', hint: 'Findings and the evidence you saved' },
  { id: 'decoder', label: 'Decoder', hint: 'Decode JWTs, Base64 and URL-encoded values' }
]

function PanelHeader() {
  const { workspaceTab, showWorkspace, togglePanel, dock, setDock, maximized, toggleMaximized } = useUi()
  const total = useTraffic((s) => s.version && s.map.size)
  const replays = useReplay((s) => s.items.length)
  const findings = useNotebook((s) => s.findings.length)
  const count = (id: WorkspaceTab) => (id === 'traffic' ? total : id === 'replay' ? replays : id === 'notebook' ? findings : 0)

  return (
    <div className="panel-head">
      <nav className="ws-tabs" role="tablist">
        {WORKSPACES.map((w) => (
          <button
            key={w.id}
            role="tab"
            aria-selected={workspaceTab === w.id}
            className={`ws-tab${workspaceTab === w.id ? ' on' : ''}`}
            title={w.hint}
            onClick={() => showWorkspace(w.id)}
          >
            {w.label}
            {count(w.id) > 0 && <span className="count">{count(w.id)}</span>}
          </button>
        ))}
      </nav>
      <span className="grow" />
      <button
        className="icon-btn sm"
        onClick={() => setDock(dock === 'right' ? 'bottom' : 'right')}
        title={dock === 'right' ? 'Dock panel at the bottom' : 'Dock panel on the right'}
        aria-label="Change panel dock position"
      >
        <Icon name={dock === 'right' ? 'dockBottom' : 'dockRight'} size={13} />
      </button>
      <button className="icon-btn sm" onClick={toggleMaximized} title={maximized ? 'Restore panel (⇧⌘\\)' : 'Maximize panel (⇧⌘\\)'} aria-label="Maximize panel">
        <Icon name={maximized ? 'restore' : 'maximize'} size={13} />
      </button>
      <button className="icon-btn sm" onClick={togglePanel} title="Hide panel (⌘\)" aria-label="Hide panel">
        <Icon name="close" size={12} />
      </button>
    </div>
  )
}

export function Panel() {
  const { panelWidth, panelHeight, panelCollapsed, dock, maximized, setPanel } = useUi()
  const [dragging, setDragging] = useState(false)
  const startRef = useRef({ pos: 0, size: 0 })
  const bottom = dock === 'bottom'

  const onDown = useCallback(
    (e: React.PointerEvent) => {
      e.currentTarget.setPointerCapture(e.pointerId)
      const s = useUi.getState()
      startRef.current = bottom ? { pos: e.clientY, size: s.panelHeight } : { pos: e.clientX, size: s.panelWidth }
      setDragging(true)
    },
    [bottom]
  )
  const onMove = useCallback(
    (e: React.PointerEvent) => {
      if (!dragging) return
      if (bottom) {
        const max = Math.round(window.innerHeight * 0.8)
        const h = startRef.current.size + (startRef.current.pos - e.clientY)
        setPanel({ height: Math.max(MIN_H, Math.min(max, h)) })
      } else {
        const max = Math.round(window.innerWidth * 0.85)
        const w = startRef.current.size + (startRef.current.pos - e.clientX)
        setPanel({ width: Math.max(MIN_W, Math.min(max, w)) })
      }
    },
    [dragging, bottom, setPanel]
  )

  const full = maximized && !panelCollapsed
  return (
    <>
      {!panelCollapsed && !full && (
        <div
          className={`resizer${bottom ? ' horizontal' : ''}${dragging ? ' dragging' : ''}`}
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={() => setDragging(false)}
          onDoubleClick={() => setPanel(bottom ? { height: 340 } : { width: 560 })}
          role="separator"
          aria-orientation={bottom ? 'horizontal' : 'vertical'}
        />
      )}
      <aside
        className={`panel${panelCollapsed ? ' collapsed' : ''}${full ? ' maximized' : ''}`}
        style={full ? undefined : bottom ? { height: panelHeight } : { width: panelWidth }}
      >
        <PanelHeader />
        <WorkspaceView />
      </aside>
    </>
  )
}
