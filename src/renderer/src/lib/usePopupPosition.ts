import { useLayoutEffect, useRef } from 'react'

/** Keep a fixed popup on screen as its contents or the window change size. */
export function usePopupPosition(x: number, y: number, align: 'left' | 'center') {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const place = () => {
      // Measure the final layout, independent of the opening animation.
      const width = el.offsetWidth
      const left = align === 'center' ? x - width / 2 : x
      el.style.left = Math.max(6, Math.min(left, window.innerWidth - width - 6)) + 'px'
      el.style.top = Math.max(6, Math.min(y, window.innerHeight - el.offsetHeight - 6)) + 'px'
    }
    place()
    const observer = new ResizeObserver(place)
    observer.observe(el)
    window.addEventListener('resize', place)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', place)
    }
  }, [x, y, align])
  return ref
}
