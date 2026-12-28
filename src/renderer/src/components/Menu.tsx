import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useUi } from '@/store'

export type MenuItem =
  | { label: string; onClick: () => void; disabled?: boolean; hint?: string; separator?: false; heading?: false }
  | { separator: true }
  | { heading: string }

/** Registers an overlay so the native page view hides while it is open. */
export function useOverlay(active: boolean): void {
  useEffect(() => {
    if (!active) return
    useUi.getState().pushOverlay()
    return () => useUi.getState().popOverlay()
  }, [active])
}

export function Menu({
  x,
  y,
  items,
  onClose,
  overlay = true
}: {
  x: number
  y: number
  items: MenuItem[]
  onClose: () => void
  overlay?: boolean
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ left: x, top: y })
  useOverlay(overlay)

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const r = el.getBoundingClientRect()
    setPos({
      left: Math.max(6, Math.min(x, window.innerWidth - r.width - 6)),
      top: Math.max(6, Math.min(y, window.innerHeight - r.height - 6))
    })
  }, [x, y, items.length])

  useLayoutEffect(() => {
    const opener = document.activeElement
    const menu = ref.current!
    const enabled = () => Array.from(menu.querySelectorAll<HTMLButtonElement>('button:enabled'))
    ;(enabled()[0] ?? menu).focus({ preventScroll: true })
    const navigate = (event: KeyboardEvent) => {
      const items = enabled()
      if (!items.length) return
      const index = items.findIndex(item => item === document.activeElement)
      let next: number
      switch (event.key) {
        case 'ArrowDown': next = (index + 1) % items.length; break
        case 'ArrowUp': next = (index + items.length - 1) % items.length; break
        case 'Home': next = 0; break
        case 'End': next = items.length - 1; break
        default: return
      }
      event.preventDefault()
      event.stopPropagation()
      items[next].focus()
    }
    menu.addEventListener('keydown', navigate)
    return () => {
      menu.removeEventListener('keydown', navigate)
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true })
    }
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' && e.key !== 'Tab') return
      e.preventDefault()
      e.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('blur', onClose)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('blur', onClose)
    }
  }, [onClose])

  // Portalled to <body>: menus are opened from the toolbar / tab strip, which are window drag
  // regions, and `-webkit-app-region: drag` is inherited — real clicks on the items would
  // start a window drag instead of reaching them.
  return createPortal(
    <>
      <div className="overlay-backdrop" onMouseDown={onClose} onContextMenu={(e) => (e.preventDefault(), onClose())} />
      <div className="menu" ref={ref} style={pos} role="menu" tabIndex={-1}>
        {items.map((it, i) => {
          if ('separator' in it && it.separator) return <div className="sep" key={i} />
          if ('heading' in it && it.heading) return <div className="heading" key={i}>{it.heading}</div>
          const item = it as Extract<MenuItem, { label: string }>
          return (
            <button
              key={i}
              className="item"
              role="menuitem"
              tabIndex={-1}
              disabled={item.disabled}
              onClick={() => {
                onClose()
                item.onClick()
              }}
            >
              <span className="menu-label" title={item.label.trim()}>{item.label}</span>
              {item.hint && <span className="hint">{item.hint}</span>}
            </button>
          )
        })}
      </div>
    </>,
    document.body
  )
}

/** Small helper for anchored menus: `const m = useMenu(); <button onClick={m.open}/> {m.node(items)}` */
export function useMenu() {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null)
  return {
    isOpen: at !== null,
    openBelow: (el: HTMLElement) => {
      const r = el.getBoundingClientRect()
      setAt({ x: r.left, y: r.bottom + 4 })
    },
    openAt: (x: number, y: number) => setAt({ x, y }),
    node: (items: MenuItem[], overlay = true) =>
      at ? <Menu x={at.x} y={at.y} items={items} overlay={overlay} onClose={() => setAt(null)} /> : null
  }
}
