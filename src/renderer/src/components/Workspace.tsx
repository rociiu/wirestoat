import { ViewBoundary } from './ViewBoundary'
import { useCallback, useRef, useState } from 'react'
import { useUi } from '@/store'
import { WorkspaceView } from '../views/WorkspaceView'
import { PageArea } from './PageArea'
import { TabStrip } from './TabStrip'
import { Toolbar } from './Toolbar'

/**
 * Browser + tool. The browser is persistent infrastructure: it docks above or beside the tool,
 * can be hidden (⌘B) or shown on its own (sidebar → Browser), and is never torn down — hiding it
 * only hides its native view, so URL, history, cookies and page state survive.
 */
export function Workspace() {
  const { workspaceTab, browserShown, browserDock, browserFraction, setLayout } = useUi()
  const browserOnly = workspaceTab === 'browser'
  const browserVisible = browserOnly || browserShown
  const split = browserVisible && !browserOnly
  const vertical = browserDock === 'top'
  const ref = useRef<HTMLDivElement>(null)
  const [dragging, setDragging] = useState(false)

  const onMove = useCallback(
    (e: React.PointerEvent) => {
      if (!dragging || !ref.current) return
      const r = ref.current.getBoundingClientRect()
      let f = vertical ? (e.clientY - r.top) / r.height : (e.clientX - r.left) / r.width
      if (browserDock === 'right') f = 1 - f
      setLayout({ browserFraction: Math.min(0.85, Math.max(0.15, f)) })
    },
    [dragging, vertical, browserDock, setLayout]
  )

  const browserStyle = split ? { flexBasis: `${browserFraction * 100}%` } : undefined
  return (
    <div ref={ref} className={`workspace dock-${browserDock}${browserOnly ? ' browser-only' : ''}${browserVisible ? '' : ' browser-hidden'}`}>
      <section className="browser-pane" style={browserStyle} aria-hidden={!browserVisible}>
        <TabStrip />
        <Toolbar />
        <PageArea hidden={!browserVisible} />
      </section>
      {split && (
        <div
          className={`resizer${vertical ? ' horizontal' : ''}${dragging ? ' dragging' : ''}`}
          onPointerDown={(e) => (e.currentTarget.setPointerCapture(e.pointerId), setDragging(true))}
          onPointerMove={onMove}
          onPointerUp={() => setDragging(false)}
          onDoubleClick={() => setLayout({ browserFraction: 0.45 })}
          role="separator"
          aria-orientation={vertical ? 'horizontal' : 'vertical'}
        />
      )}
      {!browserOnly && (
        <section className="tool-pane">
          <ViewBoundary key={workspaceTab}><WorkspaceView /></ViewBoundary>
        </section>
      )}
    </div>
  )
}
