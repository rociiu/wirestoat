import { useEffect, useRef } from 'react'
import { activeTab, useUi } from '@/store'
import { Icon } from './Icon'
import { StartScreen } from './StartScreen'

/**
 * The page itself is a native WebContentsView owned by the main process. This
 * element only reserves its rectangle and reports it, so the view can be
 * positioned over it.
 */
export function PageArea({ hidden }: { hidden: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  const tab = useUi(activeTab)
  const overlays = useUi((s) => s.overlays)
  // Position can change without a size change (dock side, sidebar), so re-report on layout changes too.
  const { browserDock, browserFraction, workspaceTab, sidebarCollapsed, browserDetached, toggleBrowserDetached, toggleBrowser } = useUi()

  useEffect(() => {
    // While detached, the page lives in its own window; don't claim a rectangle in this one.
    if (browserDetached) return
    const el = ref.current
    if (!el) return
    let raf = 0
    const report = () => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => {
        const r = el.getBoundingClientRect()
        window.wirestoat.layout.setPageBounds({ x: r.left, y: r.top, width: r.width, height: r.height })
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
  }, [browserDock, browserFraction, workspaceTab, sidebarCollapsed, hidden, browserDetached])

  useEffect(() => {
    window.wirestoat.layout.setPageVisible(overlays === 0 && !hidden)
  }, [overlays, hidden])

  const blank = !tab || tab.url === 'about:blank'
  return (
    <div className="page-area" ref={ref}>
      {browserDetached ? (
        <div className="page-detached">
          <span className="bl-badge">
            <Icon name="popout" size={13} />
            Detached Browser Window
          </span>
          <div className="pd-title">{tab && tab.url !== 'about:blank' ? tab.title || tab.url : 'The embedded browser is open in a separate window.'}</div>
          {tab && tab.url !== 'about:blank' && <div className="muted mono small pd-url">{tab.url}</div>}
          <div className="welcome-actions" style={{ marginTop: 4 }}>
            <button className="btn sm primary" onClick={toggleBrowserDetached}>Re-dock browser</button>
            {workspaceTab !== 'browser' && (
              <button className="btn sm" onClick={toggleBrowser}>Hide placeholder</button>
            )}
          </div>
        </div>
      ) : (
        blank && <StartScreen />
      )}
    </div>
  )
}
