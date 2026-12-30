import { useState, type ReactNode } from 'react'

/** Top pane of a master / detail view, resizable by dragging its bottom edge. */
export function MasterPane({ storageKey, initial = 220, children }: { storageKey: string; initial?: number; children: ReactNode }) {
  const key = `wirestoat.master.${storageKey}`
  const [height, setHeight] = useState(() => Number(localStorage.getItem(key)) || initial)
  const startDrag = (e: React.PointerEvent) => {
    e.currentTarget.setPointerCapture(e.pointerId)
    const startY = e.clientY
    const startH = e.currentTarget.previousElementSibling!.getBoundingClientRect().height
    const move = (ev: PointerEvent) => setHeight(Math.max(80, Math.min(window.innerHeight - 240, startH + ev.clientY - startY)))
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      setHeight((h) => (localStorage.setItem(key, String(h)), h))
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }
  return (
    <>
      <div className="master" style={{ height }}>
        {children}
      </div>
      <div className="h-resizer" onPointerDown={startDrag} onDoubleClick={() => (setHeight(initial), localStorage.removeItem(key))} />
    </>
  )
}

/** Case-insensitive "every word appears" match used by the master-list filters. */
export function matchesWords(query: string, text: string): boolean {
  const t = text.toLowerCase()
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((w) => t.includes(w))
}
