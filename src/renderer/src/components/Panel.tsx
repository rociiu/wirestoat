import { useCallback, useRef, useState } from 'react'
import { useUi } from '@/store'
import { WorkspaceView } from '../views/WorkspaceView'

const MIN = 320

export function Panel() {
  const { panelWidth, panelCollapsed, setPanel } = useUi()
  const [dragging, setDragging] = useState(false)
  const startRef = useRef({ x: 0, w: 0 })

  const onDown = useCallback(
    (e: React.PointerEvent) => {
      e.currentTarget.setPointerCapture(e.pointerId)
      startRef.current = { x: e.clientX, w: useUi.getState().panelWidth }
      setDragging(true)
    },
    []
  )
  const onMove = useCallback(
    (e: React.PointerEvent) => {
      if (!dragging) return
      const max = Math.round(window.innerWidth * 0.85)
      const w = startRef.current.w + (startRef.current.x - e.clientX)
      setPanel(Math.max(MIN, Math.min(max, w)), false)
    },
    [dragging, setPanel]
  )

  return (
    <>
      {!panelCollapsed && (
        <div
          className={`resizer${dragging ? ' dragging' : ''}`}
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={() => setDragging(false)}
          onDoubleClick={() => setPanel(560)}
          role="separator"
          aria-orientation="vertical"
        />
      )}
      <aside className={`panel${panelCollapsed ? ' collapsed' : ''}`} style={{ width: panelWidth }}>
        <WorkspaceView />
      </aside>
    </>
  )
}
