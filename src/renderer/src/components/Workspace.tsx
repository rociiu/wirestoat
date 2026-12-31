import { useEffect, useState, type PointerEvent, type ReactNode } from 'react'
import { useUi, type BrowserDock } from '@/store'
import { WorkspaceView } from '../views/WorkspaceView'
import { PageArea } from './PageArea'
import { TabStrip } from './TabStrip'
import { Toolbar } from './Toolbar'
import { ViewBoundary } from './ViewBoundary'

/**
 * Browser + tool. The browser is persistent infrastructure: it docks above or beside the tool,
 * can be hidden (⌘B) or shown on its own (sidebar → Browser), and is never torn down — hiding it
 * only hides its native view, so URL, history, cookies and page state survive.
 */
export function Workspace() {
  const projectId = useUi((s) => s.project?.id ?? '')
  const workspaceTab = useUi((s) => s.workspaceTab)
  const subView = useUi((s) => s.subViews[s.workspaceTab] ?? '')
  const browserShown = useUi((s) => s.browserShown)
  const browserDock = useUi((s) => s.browserDock)
  const browserOnly = workspaceTab === 'browser'
  const browserVisible = browserOnly || browserShown

  return (
    <div className={`workspace dock-${browserDock}${browserOnly ? ' browser-only' : ''}${browserVisible ? '' : ' browser-hidden'}`}>
      <BrowserPane dock={browserDock} visible={browserVisible} split={browserVisible && !browserOnly}>
        <TabStrip />
        <Toolbar />
        <PageArea hidden={!browserVisible} />
      </BrowserPane>
      {!browserOnly && (
        <section className="tool-pane">
          <ViewBoundary key={`${projectId}:${workspaceTab}:${subView}`}><WorkspaceView /></ViewBoundary>
        </section>
      )}
    </div>
  )
}

// Keep drag previews local. The browser controls and active workspace stay mounted and
// the rest of the app only sees a layout change when the user releases the divider.
function BrowserPane({ dock, visible, split, children }: {
  dock: BrowserDock
  visible: boolean
  split: boolean
  children: ReactNode
}) {
  const fraction = useUi(s => s.browserFraction)
  const setLayout = useUi(s => s.setLayout)
  const vertical = dock === 'top'
  const [drag, setDrag] = useState<{ start: number; size: number; preview: number } | null>(null)
  useEffect(() => setDrag(null), [dock, split])

  const coordinate = (e: PointerEvent) => vertical ? e.clientY : e.clientX
  const resize = (e: PointerEvent<HTMLDivElement>) => {
    if (!drag || !e.currentTarget.hasPointerCapture(e.pointerId)) return
    const delta = (coordinate(e) - drag.start) / drag.size
    const preview = Math.min(0.85, Math.max(0.15, fraction + (dock === 'right' ? -delta : delta)))
    if (e.type === 'pointerup') {
      // Pointer-up may precede the last queued move. Use the release coordinates.
      if (preview !== fraction) setLayout({ browserFraction: preview })
      setDrag(null)
    } else if (preview !== drag.preview) {
      setDrag({ ...drag, preview })
    }
  }

  return (
    <>
      <section className="browser-pane" aria-hidden={!visible}
        style={split ? { flexBasis: `${(drag?.preview ?? fraction) * 100}%` } : undefined}>
        {children}
      </section>
      {split && (
        <div
          className={`resizer${vertical ? ' horizontal' : ''}${drag ? ' dragging' : ''}`}
          onPointerDown={e => {
            if (e.button !== 0 || !e.isPrimary) return
            e.currentTarget.setPointerCapture(e.pointerId)
            const r = e.currentTarget.parentElement!.getBoundingClientRect()
            setDrag({ start: coordinate(e), size: vertical ? r.height : r.width, preview: fraction })
          }}
          onPointerMove={resize}
          onPointerUp={resize}
          onLostPointerCapture={() => setDrag(null)}
          onPointerCancel={() => setDrag(null)}
          onDoubleClick={() => setLayout({ browserFraction: 0.45 })}
          role="separator"
          aria-orientation={vertical ? 'horizontal' : 'vertical'}
        />
      )}
    </>
  )
}
