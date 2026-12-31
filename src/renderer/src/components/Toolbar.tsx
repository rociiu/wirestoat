import { useEffect, useRef, useState } from 'react'
import { hasScope, isInScope } from '@shared/scope'
import { activeTab, useUi } from '@/store'
import { Icon } from './Icon'
import { useMenu, type MenuItem } from './Menu'
import * as actions from '@/lib/actions'
import { runIpc } from '@/lib/runIpc'

function displayUrl(url: string): string {
  return url === 'about:blank' ? '' : url
}

function AddressBar() {
  const tab = useUi(activeTab)
  const scope = useUi((s) => s.scope)
  const browserVisible = useUi((s) => s.browserShown || s.workspaceTab === 'browser')
  const [value, setValue] = useState(() => displayUrl(tab?.url ?? ''))
  const [focused, setFocused] = useState(false)
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!focused) setValue(displayUrl(tab?.url ?? ''))
  }, [tab?.url, tab?.id, focused])

  // Sync programmatic navigation (e.g., from Dashboard or Sites) even if the address bar had focus while empty.
  useEffect(() => {
    if (tab?.url && tab.url !== 'about:blank' && (!focused || value === '')) {
      setValue(displayUrl(tab.url))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab?.url])

  // A new blank tab starts with the address bar focused only when the Embedded Browser is visible.
  useEffect(() => {
    if (browserVisible && tab?.url === 'about:blank') input.current?.focus()
  }, [tab?.id, tab?.url, browserVisible])

  useEffect(() => {
    return window.wirestoat.on.shortcut((name) => {
      if (name === 'focusAddress') {
        requestAnimationFrame(() => {
          input.current?.focus()
          input.current?.select()
        })
      }
    })
  }, [])

  const secure = tab?.secure
  const isHttp = tab?.url.startsWith('http:')
  const scoped = tab && tab.url.startsWith('http') && hasScope(scope) ? isInScope(scope, tab.url) : null

  return (
    <form
      className="address no-drag"
      onSubmit={(e) => {
        e.preventDefault()
        if (tab) void runIpc(window.wirestoat.tab.navigate(tab.id, value))
        input.current?.blur()
      }}
    >
      <span className={`lock ${secure ? 'secure' : isHttp ? 'insecure' : ''}`} title={secure ? 'Secure connection (HTTPS)' : isHttp ? 'Not secure (HTTP)' : ''}>
        <Icon name={secure ? 'lock' : 'unlock'} size={13} />
      </span>
      <input
        ref={input}
        value={value}
        spellCheck={false}
        placeholder="Search or enter address"
        onChange={(e) => setValue(e.target.value)}
        onFocus={(e) => {
          setFocused(true)
          e.target.select()
        }}
        onBlur={() => {
          setFocused(false)
          setValue(displayUrl(tab?.url ?? ''))
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            setValue(displayUrl(tab?.url ?? ''))
            input.current?.blur()
          }
        }}
      />
      {tab?.captureError && (
        <button
          type="button"
          className="badge scope-badge out"
          title={`${tab.captureError} — click to re-attach network capture for this tab`}
          onClick={() =>
            void window.wirestoat.tab
              .reattachCapture(tab.id)
              .then(() => useUi.getState().notify('Re-attached tab capture', 'success'))
              .catch((err) => useUi.getState().notify(String(err), 'error'))
          }
        >
          Re-attach capture
        </button>
      )}
      {tab?.certError && (
        <button
          type="button"
          className="badge scope-badge out"
          title={`Certificate error (${tab.certError.error}) — click to trust ${tab.certError.host} for this session and reload`}
          onClick={() => void runIpc(window.wirestoat.browser.allowCertHost(tab.certError!.host))}
        >
          Trust cert: {tab.certError.host}
        </button>
      )}
      {scoped !== null && (
        <button
          type="button"
          className={`badge scope-badge ${scoped ? 'in' : 'out'}`}
          title="Scope status of the current page — click to edit scope"
          onClick={() => useUi.getState().openSettings('scope')}
        >
          {scoped ? 'IN SCOPE' : 'OUT OF SCOPE'}
        </button>
      )}
    </form>
  )
}

function IdentityChip() {
  const { sessions, tabs, activeTabId, openDialog, openSettings } = useUi()
  const tab = tabs.find((t) => t.id === activeTabId)
  const identity = sessions.find((s) => s.id === tab?.sessionId) ?? sessions[0]
  const menu = useMenu()
  if (!identity) return null
  const others = sessions.filter((s) => s.id !== identity.id)
  const hasPage = !!tab && tab.url !== 'about:blank'

  const items: MenuItem[] = [
    { heading: 'Identity for this tab' },
    ...sessions.map((s) => ({
      label: `${s.id === identity.id ? '● ' : '○ '}${s.name}${s.ephemeral ? ' (ephemeral)' : ''}`,
      onClick: () => actions.setTabIdentity(s.id)
    })),
    ...(others.length
      ? ([{ separator: true }, { heading: hasPage ? 'Open this page as' : 'New tab as' }] as MenuItem[]).concat(
          others.map((s) => ({ label: s.name, onClick: () => actions.openPageAs(s.id) }))
        )
      : []),
    { separator: true },
    { label: 'New Identity…', onClick: () => openDialog({ kind: 'newIdentity' }) },
    { label: 'Manage Identities…', onClick: () => openSettings('identities') }
  ]

  return (
    <>
      <button
        className="identity-chip no-drag"
        onClick={(e) => menu.openBelow(e.currentTarget)}
        title="Identity: an isolated browser profile with its own cookies, storage and cache"
      >
        <span className="dot" style={{ background: identity.color }} />
        <span title={identity.name}>{identity.name}</span>
        <Icon name="chevron" size={12} />
      </button>
      {menu.node(items)}
    </>
  )
}

export function Toolbar() {
  const tab = useUi(activeTab)
  const api = window.wirestoat
  const id = tab?.id

  return (
    <div className="toolbar">
      <button className="icon-btn no-drag" disabled={!tab?.canGoBack} onClick={() => id && void runIpc(api.tab.back(id))} aria-label="Back" title="Back (⌘[)">
        <Icon name="back" />
      </button>
      <button className="icon-btn no-drag" disabled={!tab?.canGoForward} onClick={() => id && void runIpc(api.tab.forward(id))} aria-label="Forward" title="Forward (⌘])">
        <Icon name="forward" />
      </button>
      {tab?.loading ? (
        <button className="icon-btn no-drag" onClick={() => id && void runIpc(api.tab.stop(id))} aria-label="Stop loading" title="Stop">
          <Icon name="stop" />
        </button>
      ) : (
        <button className="icon-btn no-drag" disabled={!tab || tab.url === 'about:blank'} onClick={() => id && void runIpc(api.tab.reload(id))} aria-label="Reload" title="Reload (⌘R)">
          <Icon name="reload" />
        </button>
      )}
      <AddressBar key={id} />
      <button
        className="icon-btn no-drag"
        disabled={!tab || tab.url === 'about:blank'}
        onClick={() => id && void runIpc(api.tab.toggleDevTools(id))}
        aria-label="Inspect Page DevTools"
        title="Toggle Page DevTools (⌥⌘I) — capture auto-reattaches when DevTools closes"
      >
        <Icon name="code" />
      </button>
      <IdentityChip />
    </div>
  )
}
