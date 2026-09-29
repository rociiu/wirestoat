import { useEffect, useRef } from 'react'
import { activeTab, useUi } from '@/store'
import { StartScreen } from './StartScreen'

/**
 * The page itself is a native WebContentsView owned by the main process. This
 * element only reserves its rectangle and reports it, so the view can be
 * positioned over it.
 */
export function PageArea() {
  const ref = useRef<HTMLDivElement>(null)
  const tab = useUi(activeTab)
  const overlays = useUi((s) => s.overlays)
  const { panelWidth, panelCollapsed } = useUi()

  useEffect(() => {
    const el = ref.current
    if (!el) return
    let raf = 0
    const report = () => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => {
        const r = el.getBoundingClientRect()
        window.tracebit.layout.setPageBounds({ x: r.left, y: r.top, width: r.width, height: r.height })
      })
    }
    report()
    const ro = new ResizeObserver(report)
    ro.observe(el)
    window.addEventListener('resize', report)
    return () => {
      ro.disconnect()
      window.removeEventListener('resize', report)
      cancelAnimationFrame(raf)
    }
  }, [panelWidth, panelCollapsed])

  useEffect(() => {
    window.tracebit.layout.setPageVisible(overlays === 0)
  }, [overlays])

  const blank = !tab || tab.url === 'about:blank'
  return (
    <div className="page-area" ref={ref}>
      {blank && <StartScreen />}
    </div>
  )
}
