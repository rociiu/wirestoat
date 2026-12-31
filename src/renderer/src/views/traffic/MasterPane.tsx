import { useEffect, useRef, useState, type ReactNode } from 'react'

function readHeight(key: string, fallback: number): number {
  try {
    const n = Number(localStorage.getItem(key))
    return Number.isFinite(n) && n > 0 ? n : fallback
  } catch {
    return fallback
  }
}

function writeHeight(key: string, value: number): void {
  try {
    localStorage.setItem(key, String(value))
  } catch {
    /* ignore */
  }
}

function clearHeight(key: string): void {
  try {
    localStorage.removeItem(key)
  } catch {
    /* ignore */
  }
}

/** Top pane of a master / detail view, resizable by dragging its bottom edge. */
export function MasterPane({ storageKey, initial = 220, children }: { storageKey: string; initial?: number; children: ReactNode }) {
  const key = `wirestoat.master.${storageKey}`
  const [height, setHeight] = useState(() => readHeight(key, initial))
  const dragCleanupRef = useRef<(() => void) | null>(null)
  useEffect(() => () => dragCleanupRef.current?.(), [])

  const startDrag = (e: React.PointerEvent) => {
    dragCleanupRef.current?.()
    e.currentTarget.setPointerCapture(e.pointerId)
    const startY = e.clientY
    const startH = e.currentTarget.previousElementSibling!.getBoundingClientRect().height
    const move = (ev: PointerEvent) => setHeight(Math.max(80, Math.min(window.innerHeight - 240, startH + ev.clientY - startY)))
    const detach = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
      window.removeEventListener('blur', up)
      dragCleanupRef.current = null
    }
    const up = () => {
      detach()
      setHeight((h) => {
        writeHeight(key, h)
        return h
      })
    }
    dragCleanupRef.current = detach
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
    window.addEventListener('blur', up)
  }
  return (
    <>
      <div className="master" style={{ height }}>
        {children}
      </div>
      <div className="h-resizer" onPointerDown={startDrag} onDoubleClick={() => (setHeight(initial), clearHeight(key))} />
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
