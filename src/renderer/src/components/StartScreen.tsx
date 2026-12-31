import { useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { buildSites } from '@shared/sites'
import { formatShortcut } from '@/lib/theme'
import { activeTab, useUi } from '@/store'
import { useTraffic } from '@/traffic'
import { useSites } from '@/sitesStore'
import * as actions from '@/lib/actions'
import { Icon } from './Icon'

/** Shown inside a blank Embedded Browser tab — frames the browser as an integrated capture module. */
export function StartScreen() {
  const { sessions, scope, workspaceTab, toggleBrowser, toggleBrowserDetached, setPaletteOpen, openDialog } = useUi(
    useShallow((s) => ({
      sessions: s.sessions,
      scope: s.scope,
      workspaceTab: s.workspaceTab,
      toggleBrowser: s.toggleBrowser,
      toggleBrowserDetached: s.toggleBrowserDetached,
      setPaletteOpen: s.setPaletteOpen,
      openDialog: s.openDialog
    }))
  )
  const tab = useUi(activeTab)
  const version = useTraffic((s) => s.version)
  const siteStatus = useSites((s) => s.status)
  const activeIdentity = sessions.find((s) => s.id === tab?.sessionId) ?? sessions[0]

  const sites = useMemo(
    () =>
      buildSites([...useTraffic.getState().map.values()], scope, siteStatus)
        .filter((s) => s.status !== 'ignored')
        .slice(0, 6),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [version, scope, siteStatus]
  )

  const navigate = (url: string) => {
    if (tab) void window.wirestoat.tab.navigate(tab.id, url)
  }

  return (
    <div className="start-screen">
      <div className="inner browser-launcher">
        <span className="bl-badge">
          <Icon name="browser" size={13} />
          Embedded Chromium Browser
        </span>
        <h1>Ready to capture</h1>
        <p>
          Enter a target URL above (<kbd>{formatShortcut('⌘L')}</kbd>). Every request, WebSocket frame, and click initiator is captured automatically via CDP with zero proxy setup.
        </p>

        {sites.length > 0 && (
          <div className="bl-sites">
            <div className="bl-label">Jump to project sites</div>
            <div className="bl-chips">
              {sites.map((s) => (
                <button key={s.host} className="btn sm mono" onClick={() => navigate(`${s.scheme}://${s.host}`)}>
                  {s.host}
                </button>
              ))}
            </div>
          </div>
        )}

        {sessions.length > 0 && (
          <div className="bl-sites">
            <div className="bl-label">Session identity</div>
            <div className="bl-chips">
              {sessions.map((s) => (
                <button
                  key={s.id}
                  className={`btn sm${s.id === activeIdentity?.id ? ' active' : ''}`}
                  onClick={() => actions.setTabIdentity(s.id)}
                  aria-description={`Switch this tab to ${s.name}`}
                >
                  <span className="dot" style={{ background: s.color, width: 7, height: 7 }} />
                  {s.name}
                </button>
              ))}
              <button className="btn sm ghost" onClick={() => openDialog({ kind: 'newIdentity' })}>
                <Icon name="plus" size={11} /> New
              </button>
            </div>
          </div>
        )}

        <div className="welcome-actions">
          <button className="btn" onClick={toggleBrowserDetached}>
            <Icon name="popout" size={12} /> Pop out to window
          </button>
          {workspaceTab !== 'browser' && (
            <button className="btn" onClick={toggleBrowser}>
              Hide browser <kbd>{formatShortcut('⌘B')}</kbd>
            </button>
          )}
          <button className="btn ghost" onClick={() => setPaletteOpen(true)}>
            Commands <kbd>{formatShortcut('⌘K')}</kbd>
          </button>
        </div>
      </div>
    </div>
  )
}
