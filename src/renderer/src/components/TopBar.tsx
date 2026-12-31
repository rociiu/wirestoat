import { useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { hasScope } from '@shared/scope'
import { useUi, type BrowserDock } from '@/store'
import { useTraffic } from '@/traffic'
import { useNet } from '@/netStore'
import { useIntercept } from '@/interceptStore'
import { authzBypassCount, useAuthz } from '@/authzStore'
import { useOast } from '@/oastStore'
import { useProxy } from '@/proxyStore'
import { activeRuleCount, useRules } from '@/rulesStore'
import { formatShortcut } from '@/lib/theme'
import { Icon } from './Icon'
import { useMenu, type MenuItem } from './Menu'
import { compactCount } from './Sidebar'

const DOCKS: Array<{ id: BrowserDock; label: string; icon: 'dockTop' | 'dockLeft' | 'dockRight' }> = [
  { id: 'left', label: 'Browser on the left', icon: 'dockLeft' },
  { id: 'right', label: 'Browser on the right', icon: 'dockRight' },
  { id: 'top', label: 'Browser on top', icon: 'dockTop' }
]

function SiteFilter() {
  const siteFilter = useUi((s) => s.siteFilter)
  const setSiteFilter = useUi((s) => s.setSiteFilter)
  const version = useTraffic((s) => s.version)
  const menu = useMenu()
  const sites = useMemo(() => {
    if (!menu.isOpen) return []
    return [...useTraffic.getState().siteCounts.entries()]
      .map(([host, requests]) => ({ host, requests }))
      .sort((a, b) => b.requests - a.requests || a.host.localeCompare(b.host))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [menu.isOpen, version])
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
 * Intercept status & quick toggle in the global workbench chrome.
 * Off: click enables Intercept (⌘I). On: click opens the Intercept workspace without hiding the browser.
 */
function InterceptToggle() {
  const { enabled, queue, toggle, focusWorkspace } = useIntercept()
  const menu = useMenu()
  if (!enabled)
    return (
      <>
        <button
          className="tb-state no-drag"
          onClick={() => void toggle()}
          onContextMenu={(e) => (e.preventDefault(), menu.openAt(e.clientX, e.clientY))}
          title={`Hold requests before they are sent (${formatShortcut('⌘I')}). Right-click to open Intercept workspace.`}
        >
          <span className="dot off" />
          Intercept
        </button>
        {menu.node([
          { label: 'Turn Intercept On', hint: formatShortcut('⌘I'), onClick: () => void toggle() },
          { label: 'Open Intercept Workspace', onClick: focusWorkspace }
        ])}
      </>
    )
  const items: MenuItem[] = [
    { label: 'Open Intercept Workspace', onClick: focusWorkspace },
    { label: 'Turn Intercept Off', hint: formatShortcut('⌘I'), onClick: () => void toggle() }
  ]
  return (
    <>
      <button
        className="tb-state no-drag intercepting"
        onClick={focusWorkspace}
        onContextMenu={(e) => (e.preventDefault(), menu.openAt(e.clientX, e.clientY))}
        title={`Intercept is on: click to open Intercept workspace, ${formatShortcut('⌘I')} to turn off.`}
      >
        <span className="dot hold" />
        {queue.length ? `Intercepting ${queue.length}` : 'Intercept ON'}
      </button>
      {menu.node(items)}
    </>
  )
}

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

function RulesChip() {
  const rules = useRules((s) => s.rules)
  const showWorkspace = useUi((s) => s.showWorkspace)
  const n = activeRuleCount(rules)
  if (!n) return null
  const live = rules.filter((r) => r.enabled && r.live).length
  return (
    <button
      className="tb-state no-drag"
      onClick={() => showWorkspace('rules')}
      title={`${n} Match & Replace rule(s) active${live ? ` (${live} rewriting live browser traffic)` : ''}`}
    >
      <Icon name="sliders" size={11} />
      {n} rule{n === 1 ? '' : 's'}
    </button>
  )
}

/** Persistent workbench telemetry bar and Embedded Browser launcher. */
export function TopBar() {
  const {
    workspaceTab,
    browserShown,
    browserDock,
    tabs,
    siteFilter,
    toggleBrowser,
    setLayout,
    showWorkspace,
    setPaletteOpen,
    browserDetached,
    toggleBrowserDetached
  } = useUi(
    useShallow((s) => ({
      workspaceTab: s.workspaceTab,
      browserShown: s.browserShown,
      browserDock: s.browserDock,
      tabs: s.tabs,
      siteFilter: s.siteFilter,
      toggleBrowser: s.toggleBrowser,
      setLayout: s.setLayout,
      showWorkspace: s.showWorkspace,
      setPaletteOpen: s.setPaletteOpen,
      browserDetached: s.browserDetached,
      toggleBrowserDetached: s.toggleBrowserDetached
    }))
  )
  const errors = tabs.filter((t) => t.captureError)
  const total = useTraffic((s) => (s.version >= 0 ? s.map.size : 0))
  const visible = useTraffic((s) =>
    s.version >= 0 ? (siteFilter === null ? s.map.size : (s.siteCounts.get(siteFilter) ?? 0)) : 0
  )
  const browserOnly = workspaceTab === 'browser'
  const browserOn = browserOnly || browserShown || browserDetached
  const loadedTabs = tabs.filter((t) => t.url !== 'about:blank').length

  return (
    <header className="topbar drag">
      <button
        className="tb-state no-drag"
        onClick={() => {
          if (errors.length) {
            void Promise.all(errors.map((t) => window.wirestoat.tab.reattachCapture(t.id)))
              .then(() => useUi.getState().notify('Re-attached capture on affected tab(s)', 'success'))
              .catch(() => showWorkspace('traffic', 'requests'))
          } else {
            showWorkspace('traffic', 'requests')
          }
        }}
        title={
          errors.length
            ? `${errors.map((t) => `${t.title}: ${t.captureError}`).join('\n')}\n\nClick to re-attach capture.`
            : 'Every request captured by CDP or Local Proxy is recorded'
        }
      >
        <span className={errors.length ? 'dot hold' : 'dot live'} />
        {errors.length ? 'Capture degraded' : 'Capturing'}
        <span className="num">{compactCount(total)}</span>
        {visible !== total && <span className="muted">({compactCount(visible)} shown)</span>}
      </button>
      <InterceptToggle />
      <AuthzChip />
      <ProxyChip />
      <OastChip />
      <RulesChip />
      <ScopeFilter />
      <SiteFilter />
      <span className="grow" />
      <button className="tb-select tb-search no-drag" onClick={() => setPaletteOpen(true)} title="Search and run any command">
        <Icon name="search" size={12} />
        Search <span className="kbd">{formatShortcut('⌘K')}</span>
      </button>

      {/* Embedded Browser Feature Controls */}
      <div className="tb-browser-cluster no-drag" role="group" aria-label="Embedded browser controls">
        {!browserOnly && !browserDetached && (
          <div className="seg" role="group" aria-label="Browser position">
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
          className={`icon-btn sm${browserDetached ? ' on' : ''}`}
          title={browserDetached ? 'Re-dock the browser into this window' : 'Pop the embedded browser out into its own window'}
          aria-label={browserDetached ? 'Re-dock browser' : 'Detach browser'}
          onClick={toggleBrowserDetached}
        >
          <Icon name={browserDetached ? 'restore' : 'popout'} size={13} />
        </button>
        <button
          className={`tb-toggle${browserOn ? ' on' : ''}`}
          onClick={toggleBrowser}
          title={`Show / hide the Embedded Browser (${formatShortcut('⌘B')}). Hiding keeps every tab and its state.`}
        >
          <Icon name="browser" size={13} />
          Browser
          {browserDetached ? (
            <span className="tb-b-tag">Window</span>
          ) : loadedTabs > 0 ? (
            <span className="tb-b-num">{tabs.length}</span>
          ) : null}
        </button>
      </div>
    </header>
  )
}
