import { useEffect, useRef, useState } from 'react'
import { hasScope, isInScope } from '@shared/scope'
import { activeTab, useUi } from '@/store'
import { Icon } from './Icon'
import { useMenu, type MenuItem } from './Menu'
import { changeProject } from '@/lib/snapshot'
import * as actions from '@/lib/actions'

function displayUrl(url: string): string {
  return url === 'about:blank' ? '' : url
}

function AddressBar() {
  const tab = useUi(activeTab)
  const scope = useUi((s) => s.scope)
  const [value, setValue] = useState('')
  const [focused, setFocused] = useState(false)
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!focused) setValue(displayUrl(tab?.url ?? ''))
  }, [tab?.url, tab?.id, focused])

  // A new blank tab starts with the address bar focused, like any browser.
  useEffect(() => {
    if (tab?.url === 'about:blank') input.current?.focus()
  }, [tab?.id, tab?.url])

  useEffect(() => {
    return window.tracebit.on.shortcut((name) => {
      if (name === 'focusAddress') {
        input.current?.focus()
        input.current?.select()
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
        if (tab) window.tracebit.tab.navigate(tab.id, value)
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
        <span>{identity.name}</span>
        <Icon name="chevron" size={12} />
      </button>
      {menu.node(items)}
    </>
  )
}

function ProjectMenu() {
  const { projects, project, openDialog, openSettings, setPaletteOpen } = useUi()
  const menu = useMenu()
  const api = window.tracebit
  const items: MenuItem[] = [
    { heading: 'Projects' },
    ...projects.map((p) => ({
      label: `${p.id === project?.id ? '● ' : '   '}${p.name}`,
      onClick: () => {
        if (p.id !== project?.id) void changeProject(`Opening ${p.name}…`, () => api.project.open(p.id), (s) => `Opened ${s.project.name}`)
      }
    })),
    { label: 'New Project…', onClick: () => openDialog({ kind: 'newProject' }), hint: '⇧⌘N' },
    { separator: true },
    { label: 'Project Settings…', onClick: () => openSettings('project') },
    { label: 'Command Palette…', onClick: () => setPaletteOpen(true), hint: '⌘K' }
  ]
  return (
    <>
      <button className="icon-btn no-drag" onClick={(e) => menu.openBelow(e.currentTarget)} aria-label="Project menu" title="Projects and settings">
        <Icon name="more" />
      </button>
      {menu.node(items)}
    </>
  )
}

export function Toolbar() {
  const tab = useUi(activeTab)
  const { panelCollapsed, togglePanel } = useUi()
  const api = window.tracebit
  const id = tab?.id

  return (
    <div className="toolbar drag">
      <button className="icon-btn no-drag" disabled={!tab?.canGoBack} onClick={() => id && api.tab.back(id)} aria-label="Back" title="Back (⌘[)">
        <Icon name="back" />
      </button>
      <button className="icon-btn no-drag" disabled={!tab?.canGoForward} onClick={() => id && api.tab.forward(id)} aria-label="Forward" title="Forward (⌘])">
        <Icon name="forward" />
      </button>
      {tab?.loading ? (
        <button className="icon-btn no-drag" onClick={() => id && api.tab.stop(id)} aria-label="Stop loading" title="Stop">
          <Icon name="stop" />
        </button>
      ) : (
        <button className="icon-btn no-drag" disabled={!tab || tab.url === 'about:blank'} onClick={() => id && api.tab.reload(id)} aria-label="Reload" title="Reload (⌘R)">
          <Icon name="reload" />
        </button>
      )}
      <AddressBar />
      <IdentityChip />
      <button className={`icon-btn no-drag${panelCollapsed ? '' : ' on'}`} onClick={togglePanel} aria-label="Toggle security panel" title="Toggle security panel (⌘\)">
        <Icon name="panel" />
      </button>
      <ProjectMenu />
    </div>
  )
}
