import { useEffect, useLayoutEffect, useRef } from 'react'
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
  const browserDock = useUi(s => s.browserDock)
  const workspaceTab = useUi(s => s.workspaceTab)
  const sidebarCollapsed = useUi(s => s.sidebarCollapsed)
  const browserDetached = useUi(s => s.browserDetached)
  const { toggleBrowserDetached, toggleBrowser } = useUi.getState()

  useLayoutEffect(() => {
    if (hidden || browserDetached) return
    const el = ref.current
    if (!el) return
    let previous: DOMRect | undefined
    const report = () => {
      const r = el.getBoundingClientRect()
      if (previous && previous.left === r.left && previous.top === r.top &&
          previous.width === r.width && previous.height === r.height) return
      previous = r
      window.wirestoat.layout.setPageBounds({ x: r.left, y: r.top, width: r.width, height: r.height })
    }
    // Establish the current rectangle before revealing the native view. ResizeObserver
    // then follows the actual pane size during a drag, including the final position.
    report()
    const ro = new ResizeObserver(report)
    ro.observe(el)
    ro.observe(document.documentElement)
    return () => ro.disconnect()
  }, [browserDock, workspaceTab, sidebarCollapsed, hidden, browserDetached])

  useEffect(() => {
    // Customizable select options are rendered in Chromium's top layer, below a native page.
    const sync = () => window.wirestoat.layout.setPageVisible(!document.querySelector('select:open'))
    if (hidden || overlays) {
      window.wirestoat.layout.setPageVisible(false)
      return
    }
    sync()
    const onFocus = (event: FocusEvent) => {
      if (event.target instanceof HTMLOptionElement && !(event.relatedTarget instanceof HTMLOptionElement)) {
        queueMicrotask(sync)
      }
    }
    document.addEventListener('focusin', onFocus)
    document.addEventListener('focusout', onFocus)
    return () => {
      document.removeEventListener('focusin', onFocus)
      document.removeEventListener('focusout', onFocus)
    }
  }, [overlays, hidden])

  // Ensure the native WebContentsView never stays floating if PageArea unmounts.
  useEffect(() => () => window.wirestoat.layout.setPageVisible(false), [])

  if (hidden) return null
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
