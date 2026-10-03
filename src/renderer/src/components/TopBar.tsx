import { useMemo } from 'react'
import { hasScope } from '@shared/scope'
import { buildSites } from '@shared/sites'
import { useUi, type BrowserDock } from '@/store'
import { useTraffic } from '@/traffic'
import { useNet } from '@/netStore'
import { Icon } from './Icon'
import { useMenu, type MenuItem } from './Menu'
import { compactCount } from './Sidebar'
import { useAllRequests } from '../views/network/RequestSplit'

const DOCKS: Array<{ id: BrowserDock; label: string; icon: 'dockTop' | 'dockLeft' | 'dockRight' }> = [
  { id: 'top', label: 'Browser on top', icon: 'dockTop' },
  { id: 'left', label: 'Browser on the left', icon: 'dockLeft' },
  { id: 'right', label: 'Browser on the right', icon: 'dockRight' }
]

function SiteFilter() {
  const siteFilter = useUi((s) => s.siteFilter)
  const setSiteFilter = useUi((s) => s.setSiteFilter)
  const scope = useUi((s) => s.scope)
  const version = useTraffic((s) => s.version)
  const menu = useMenu()
  // Hosts only; endpoint counts are not needed here, so skip buildSites' heavier work when closed.
  const sites = useMemo(
    () => (menu.isOpen ? buildSites([...useTraffic.getState().map.values()], scope) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [menu.isOpen, version, scope]
  )
  const items: MenuItem[] = [
    { label: `${siteFilter === null ? '✓ ' : '   '}All Sites`, onClick: () => setSiteFilter(null) },
    ...(sites.length ? ([{ separator: true }] as MenuItem[]) : []),
    ...sites.map((s) => ({
      label: `${s.host === siteFilter ? '✓ ' : '   '}${s.host}`,
      hint: compactCount(s.requests),
      onClick: () => setSiteFilter(s.host)
    }))
  ]
  return (
    <>
      <button className={`tb-select no-drag${siteFilter ? ' active' : ''}`} onClick={(e) => menu.openBelow(e.currentTarget)} title="Show traffic from one site only">
        <span className="muted">Site:</span> {siteFilter ?? 'All Sites'}
        <Icon name="chevron" size={11} />
      </button>
      {menu.node(items)}
    </>
  )
}

function ScopeFilter() {
  const scope = useUi((s) => s.scope)
  const openSettings = useUi((s) => s.openSettings)
  const { onlyInScope, setOnlyInScope } = useNet()
  const menu = useMenu()
  if (!hasScope(scope))
    return (
      <button className="tb-select no-drag warn" onClick={() => openSettings('scope')} title="Define which hosts you are authorized to test">
        No scope set
      </button>
    )
  const items: MenuItem[] = [
    { label: `${onlyInScope ? '✓ ' : '   '}In Scope`, onClick: () => setOnlyInScope(true) },
    { label: `${onlyInScope ? '   ' : '✓ '}All Traffic`, onClick: () => setOnlyInScope(false) },
    { separator: true },
    { label: 'Edit Scope…', onClick: () => openSettings('scope') }
  ]
  return (
    <>
      <button className={`tb-select no-drag${onlyInScope ? ' active' : ''}`} onClick={(e) => menu.openBelow(e.currentTarget)} title="Scope filter for traffic views">
        <span className="muted">Scope:</span> {onlyInScope ? 'In Scope' : 'All'}
        <Icon name="chevron" size={11} />
      </button>
      {menu.node(items)}
    </>
  )
}

/** Persistent testing state and layout. Capture is state, not a destination. */
export function TopBar() {
  const { workspaceTab, browserShown, browserDock, toggleBrowser, setLayout, showWorkspace, setPaletteOpen } = useUi()
  const total = useTraffic((s) => s.version && s.map.size)
  const visible = useAllRequests().length
  const browserOnly = workspaceTab === 'browser'
  const browserOn = browserOnly || browserShown

  return (
    <header className="topbar drag">
      <button className="tb-state no-drag" onClick={() => showWorkspace('traffic', 'requests')} title="Every request made by every tab is recorded">
        <span className="dot live" />
        Capturing
        <span className="num">{compactCount(total)}</span>
        {visible !== total && <span className="muted">({compactCount(visible)} shown)</span>}
      </button>
      <ScopeFilter />
      <SiteFilter />
      <span className="grow" />
      <button className="tb-select no-drag" onClick={() => setPaletteOpen(true)} title="Search and run any command">
        <Icon name="search" size={12} />
        Search <span className="kbd">⌘K</span>
      </button>
      {!browserOnly && (
        <div className="seg no-drag" role="group" aria-label="Browser position">
          {DOCKS.map((d) => (
            <button
              key={d.id}
              className={`icon-btn sm${browserShown && browserDock === d.id ? ' on' : ''}`}
              title={d.label}
              aria-label={d.label}
              onClick={() => setLayout({ browserDock: d.id, browserShown: true })}
            >
              <Icon name={d.icon} size={13} />
            </button>
          ))}
        </div>
      )}
      <button className={`tb-toggle no-drag${browserOn ? ' on' : ''}`} onClick={toggleBrowser} title="Show / hide the browser (⌘B). Hiding keeps every tab and its state.">
        <Icon name="browser" size={13} />
        Browser
      </button>
    </header>
  )
}
