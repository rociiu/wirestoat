import { useEffect, useRef, useState } from 'react'
import { hasScope, isInScope } from '@shared/scope'
import { activeTab, useUi } from '@/store'
import { Icon } from './Icon'
import { useMenu, type MenuItem } from './Menu'
import { applyAppSnapshot } from '@/lib/snapshot'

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
        <span className={`badge ${scoped ? 'in' : 'out'}`} title="Scope status of the current page">
          {scoped ? 'IN SCOPE' : 'OUT OF SCOPE'}
        </span>
      )}
    </form>
  )
}

function SessionChip() {
  const { sessions, tabs, activeTabId, openDialog } = useUi()
  const tab = tabs.find((t) => t.id === activeTabId)
  const session = sessions.find((s) => s.id === tab?.sessionId) ?? sessions[0]
  const menu = useMenu()
  const api = window.tracebit
  if (!session) return null

  const items: MenuItem[] = [
    { heading: 'Use in this tab' },
    ...sessions.map((s) => ({
      label: `${s.id === session.id ? '● ' : '○ '}${s.name}${s.ephemeral ? ' (ephemeral)' : ''}`,
      onClick: () => tab && api.tab.setSession(tab.id, s.id)
    })),
    { separator: true },
    { heading: 'Open new tab in' },
    ...sessions.map((s) => ({ label: s.name, onClick: () => api.tab.create({ sessionId: s.id }) })),
    { separator: true },
    { label: 'New Session…', onClick: () => openDialog({ kind: 'newSession' }) },
    { label: 'Manage Sessions…', onClick: () => openDialog({ kind: 'sessions' }) }
  ]

  return (
    <>
      <button className="session-chip no-drag" onClick={(e) => menu.openBelow(e.currentTarget)} title="Browser session: separate cookies, storage and cache">
        <span className="label">Session</span>
        <span className="dot" style={{ background: session.color }} />
        <span>{session.name}</span>
        <Icon name="chevron" size={12} />
      </button>
      {menu.node(items)}
    </>
  )
}

function ProjectMenu() {
  const { projects, project, openDialog, notify } = useUi()
  const menu = useMenu()
  const api = window.tracebit
  const items: MenuItem[] = [
    { heading: 'Projects' },
    ...projects.map((p) => ({
      label: `${p.id === project?.id ? '● ' : '   '}${p.name}`,
      onClick: () => {
        if (p.id !== project?.id) void api.project.open(p.id).then((s) => (applyAppSnapshot(s), notify(`Opened ${p.name}`)))
      }
    })),
    { separator: true },
    { label: 'New Project…', onClick: () => openDialog({ kind: 'newProject' }), hint: '⇧⌘N' },
    { label: 'Rename Project…', onClick: () => openDialog({ kind: 'renameProject' }) },
    { label: 'Delete Project…', onClick: () => openDialog({ kind: 'deleteProject' }), disabled: projects.length <= 1 }
  ]
  return (
    <>
      <button className="icon-btn no-drag" onClick={(e) => menu.openBelow(e.currentTarget)} aria-label="Project menu" title="Projects">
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
      <SessionChip />
      <button className={`icon-btn no-drag${panelCollapsed ? '' : ' on'}`} onClick={togglePanel} aria-label="Toggle security panel" title="Toggle security panel (⌘\)">
        <Icon name="panel" />
      </button>
      <ProjectMenu />
    </div>
  )
}
