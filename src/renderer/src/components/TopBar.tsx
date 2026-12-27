import { useMemo } from 'react'
import { hasScope } from '@shared/scope'
import { buildSites } from '@shared/sites'
import { useUi, type BrowserDock } from '@/store'
import { useTraffic } from '@/traffic'
import { useNet } from '@/netStore'
import { useIntercept } from '@/interceptStore'
import { authzBypassCount, useAuthz } from '@/authzStore'
import { useOast } from '@/oastStore'
import { useProxy } from '@/proxyStore'
import { formatShortcut } from '@/lib/theme'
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

/**
 * Intercept is state, not a page: always visible here, so a page that stopped loading is never a
 * mystery. Click toggles it when off; when on, it opens the queue.
 */
function InterceptToggle() {
  const { enabled, queue, toggle, setOpen } = useIntercept()
  const menu = useMenu()
  if (!enabled)
    return (
      <button className="tb-state no-drag" onClick={() => void toggle()} title="Hold requests before they are sent (⌘I)">
        <span className="dot off" />
        Intercept
      </button>
    )
  const items: MenuItem[] = [
    { label: 'Show Queue', onClick: () => setOpen(true) },
    { label: 'Turn Intercept Off', hint: '⌘I', onClick: () => void toggle() }
  ]
  return (
    <>
      <button
        className="tb-state no-drag intercepting"
        onClick={() => setOpen(true)}
        onContextMenu={(e) => (e.preventDefault(), menu.openAt(e.clientX, e.clientY))}
        title="Intercept is on: requests wait for you. Click for the queue, ⌘I to turn off."
      >
        <span className="dot hold" />
        {queue.length ? `Intercepting ${queue.length}` : 'Intercepting'}
      </button>
      {menu.node(items)}
    </>
  )
}

/** Live Auto-Authz status chip — shown only when enabled or when bypasses exist (zero clutter). */
function AuthzChip() {
  const { config, entries, activeCount } = useAuthz()
  const showWorkspace = useUi((s) => s.showWorkspace)
  const bypasses = authzBypassCount(entries)
  if (!config.enabled && bypasses === 0) return null
  return (
    <button
      className={`tb-state no-drag${bypasses > 0 ? ' az-warn' : config.enabled ? ' az-live' : ''}`}
      onClick={() => showWorkspace('authz')}
      title={config.enabled ? 'Auto-Authz is actively replaying in-scope requests in the background' : `${bypasses} potential authorization bypass(es) recorded`}
    >
      <span className={`dot${bypasses > 0 ? ' hold' : config.enabled ? ' live' : ' off'}`} />
      Auto-Authz
      {bypasses > 0 && <span className="num">{bypasses}</span>}
      {activeCount > 0 && <span className="muted">({activeCount})</span>}
    </button>
  )
}

function OastChip() {
  const { config, callbacks } = useOast()
  const showWorkspace = useUi((s) => s.showWorkspace)
  if (!config.enabled && callbacks.length === 0) return null
  return (
    <button
      className={`tb-state no-drag${callbacks.length > 0 ? ' az-warn' : ' az-live'}`}
      onClick={() => showWorkspace('oast')}
      title={callbacks.length ? `${callbacks.length} OAST callback(s) received` : 'OAST callback polling active'}
    >
      <span className={`dot${callbacks.length > 0 ? ' hold' : ' live'}`} />
      OAST
      {callbacks.length > 0 && <span className="num">{callbacks.length}</span>}
    </button>
  )
}

function ProxyChip() {
  const { running, host, port } = useProxy()
  const openSettings = useUi((s) => s.openSettings)
  if (!running) return null
  return (
    <button
      className="tb-state no-drag az-live"
      onClick={() => openSettings('network')}
      title={`Local HTTP/HTTPS developer proxy listening on ${host}:${port}`}
    >
      <span className="dot live" />
      Proxy :{port}
    </button>
  )
}

/** Persistent testing state and layout. Capture is state, not a destination. */
export function TopBar() {
  const { workspaceTab, browserShown, browserDock, toggleBrowser, setLayout, showWorkspace, setPaletteOpen, browserDetached, toggleBrowserDetached } = useUi()
  const errors = useUi((s) => s.tabs).filter((t) => t.captureError)
  const total = useTraffic((s) => s.version && s.map.size)
  const visible = useAllRequests().length
  const browserOnly = workspaceTab === 'browser'
  const browserOn = browserOnly || browserShown

  return (
    <header className="topbar drag">
      <button className="tb-state no-drag" onClick={() => showWorkspace('traffic', 'requests')} title={errors.length ? errors.map((t) => `${t.title}: ${t.captureError}`).join('\n') : 'Every request made by every tab is recorded'}>
        <span className={errors.length ? 'dot hold' : 'dot live'} />
        {errors.length ? 'Capture degraded' : 'Capturing'}
        <span className="num">{compactCount(total)}</span>
        {visible !== total && <span className="muted">({compactCount(visible)} shown)</span>}
      </button>
      <InterceptToggle />
      <AuthzChip />
      <ProxyChip />
      <OastChip />
      <ScopeFilter />
      <SiteFilter />
      <span className="grow" />
      <button className="tb-select no-drag" onClick={() => setPaletteOpen(true)} title="Search and run any command">
        <Icon name="search" size={12} />
        Search <span className="kbd">{formatShortcut('⌘K')}</span>
      </button>
      {!browserOnly && !browserDetached && (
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
      <button
        className={`icon-btn sm no-drag${browserDetached ? ' on' : ''}`}
        title={browserDetached ? 'Re-dock the browser into this window' : 'Pop the browser out into its own window'}
        aria-label={browserDetached ? 'Re-dock browser' : 'Detach browser'}
        onClick={toggleBrowserDetached}
      >
        <Icon name={browserDetached ? 'restore' : 'maximize'} size={13} />
      </button>
      <button className={`tb-toggle no-drag${browserOn ? ' on' : ''}`} onClick={toggleBrowser} title="Show / hide the browser (⌘B). Hiding keeps every tab and its state.">
        <Icon name="browser" size={13} />
        Browser
      </button>
    </header>
  )
}
