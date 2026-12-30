import { useEffect, useRef } from 'react'

/** Dynamic descriptions can contain long names, paths and multiple lines. */
export function Tooltip() {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const tip = ref.current!
    const listeners = new AbortController()
    const options = { capture: true, signal: listeners.signal }
    let timer: number | undefined
    let source: HTMLElement | null = null
    const hide = () => {
      if (!source) return
      clearTimeout(timer)
      source = null
      tip.hidePopover()
      tip.textContent = ''
    }
    const show = (event: PointerEvent | FocusEvent) => {
      if (!(event.target instanceof Element)) return
      const el = event.target.closest<HTMLElement>('[aria-description], [title]')
      if (!el?.ariaDescription || el === source) return
      if (event.type === 'focusin' && !event.target.matches(':focus-visible')) return
      hide()
      source = el
      timer = window.setTimeout(() => {
        if (!el.isConnected || !el.ariaDescription) return hide()
        const box = el.getBoundingClientRect()
        // Native embedded pages are above the renderer, including its popovers.
        const page = document.querySelector('.page-area:empty')?.getBoundingClientRect()
        let left = 6, right = innerWidth - 6, top = 6, bottom = innerHeight - 6
        if (page && !el.closest('.dialog, .menu')) {
          if (box.right <= page.left) right = page.left - 6
          else if (box.left >= page.right) left = page.right + 6
          else if (box.bottom <= page.top) bottom = page.top - 6
          else if (box.top >= page.bottom) top = page.bottom + 6
        }
        tip.style.maxWidth = `min(80ch, ${right - left}px)`
        tip.style.maxHeight = (bottom - top) + 'px'
        tip.textContent = el.ariaDescription
        tip.showPopover()
        const x = box.left + (box.width - tip.offsetWidth) / 2
        const y = box.bottom + 6 + tip.offsetHeight <= bottom
          ? box.bottom + 6 : box.top - tip.offsetHeight - 6
        tip.style.left = Math.max(left, Math.min(x, right - tip.offsetWidth)) + 'px'
        tip.style.top = Math.max(top, y) + 'px'
      }, 450)
    }
    const leave = (event: FocusEvent | PointerEvent) => {
      if (!(event.target instanceof Node) || !source?.contains(event.target)) return
      if (event.relatedTarget instanceof Node && source?.contains(event.relatedTarget)) return
      hide()
    }
    document.addEventListener('pointerover', show, options)
    document.addEventListener('pointerout', leave, options)
    document.addEventListener('focusin', show, options)
    document.addEventListener('focusout', leave, options)
    for (const type of ['keydown', 'pointerdown', 'scroll', 'resize', 'blur']) {
      window.addEventListener(type, hide, options)
    }
    return () => {
      listeners.abort()
      hide()
    }
  }, [])
  return <div ref={ref} className="tooltip" role="tooltip" popover="manual" />
}
