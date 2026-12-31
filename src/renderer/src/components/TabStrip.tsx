import { useLayoutEffect, useRef } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { formatShortcut } from '@/lib/theme'
import { runIpc } from '@/lib/runIpc'
import { useUi } from '@/store'
import { Icon } from './Icon'

export function TabStrip() {
  const { tabs, activeTabId, sessions, workspaceTab, browserDetached, toggleBrowser, toggleBrowserOnly, toggleBrowserDetached, showWorkspace } = useUi(
    useShallow((s) => ({
      tabs: s.tabs,
      activeTabId: s.activeTabId,
      sessions: s.sessions,
      workspaceTab: s.workspaceTab,
      browserDetached: s.browserDetached,
      toggleBrowser: s.toggleBrowser,
      toggleBrowserOnly: s.toggleBrowserOnly,
      toggleBrowserDetached: s.toggleBrowserDetached,
      showWorkspace: s.showWorkspace
    }))
  )
  const api = window.wirestoat
  const list = useRef<HTMLDivElement>(null)
  const browserOnly = workspaceTab === 'browser'

  useLayoutEffect(() => {
    const el = list.current!
    const reveal = () => el.querySelector('.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    reveal()
    const observer = new ResizeObserver(reveal)
    observer.observe(el)
    // A renamed background tab can shift the active tab without resizing the strip.
    for (const tab of el.children) observer.observe(tab)
    return () => observer.disconnect()
  }, [activeTabId, tabs.length])

  return (
    <div className="tabstrip">
      <span className="browser-module-pill" title="Embedded Chromium Browser — CDP traffic capture active">
        <Icon name="browser" size={11} />
        Browser
      </span>
      <div
        className="tabs"
        ref={list}
        role="tablist"
        aria-label="Browser tabs"
        onWheel={(e) => {
          const title = (e.target as Element).closest('.title')
          if (title && title.scrollHeight > title.clientHeight) return
          if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) e.currentTarget.scrollLeft += e.deltaY
        }}
      >
        {tabs.map((t, index) => {
          const session = sessions.find((s) => s.id === t.sessionId)
          const active = t.id === activeTabId
          const title = t.title || 'New Tab'
          return (
            <div
              key={t.id}
              className={`tab no-drag${active ? ' active' : ''}`}
              onAuxClick={(e) => e.button === 1 && void runIpc(api.tab.close(t.id))}
              title={`${title}\n${t.url}`}
            >
              <button
                role="tab"
                className="tab-select"
                aria-selected={active}
                tabIndex={active ? 0 : -1}
                onClick={() => void runIpc(api.tab.activate(t.id))}
                onKeyDown={(e) => {
                  const next = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: tabs.length - 1 }[e.key]
                  if (typeof next !== 'number') return
                  e.preventDefault()
                  const i = (next + tabs.length) % tabs.length
                  list.current?.querySelectorAll<HTMLButtonElement>('[role=tab]')[i]?.focus()
                  void runIpc(api.tab.activate(tabs[i].id))
                }}
              >
                {t.loading ? (
                  <span className="spinner" />
                ) : t.favicon && /^data:image\/(png|jpeg|gif|webp|x-icon|vnd\.microsoft\.icon);base64,/i.test(t.favicon) ? (
                  <img className="favicon" src={t.favicon} alt="" />
                ) : (
                  <span className="favicon" style={{ background: 'var(--bg-active)' }} />
                )}
                <span className="title">{title}</span>
                {sessions.length > 1 && session && <span className="dot" style={{ background: session.color }} title={session.name} />}
              </button>
              <button className="close" tabIndex={active ? 0 : -1} onClick={() => void runIpc(api.tab.close(t.id))} aria-label={`Close ${title}`}>
                <Icon name="close" size={11} />
              </button>
            </div>
          )
        })}
      </div>
      <button
        className="icon-btn sm no-drag"
        style={{ marginBottom: 3 }}
        onClick={() => void runIpc(api.tab.create({}))}
        aria-label="New tab"
        title={`New tab (${formatShortcut('⌘T')})`}
      >
        <Icon name="plus" size={13} />
      </button>
      <span className="grow" />
      <div className="tabstrip-actions no-drag">
        <button
          className="icon-btn sm"
          onClick={() => showWorkspace('page', 'overview')}
          title="Open Page Inspector (Overview, Observations, Storage, DOM)"
          aria-label="Inspect page"
        >
          <Icon name="page" size={12} />
        </button>
        <button
          className={`icon-btn sm${browserOnly ? ' on' : ''}`}
          onClick={toggleBrowserOnly}
          title={browserOnly ? 'Return to split workbench (⌘\\)' : 'Expand browser to full workspace (⌘\\)'}
          aria-label={browserOnly ? 'Exit full browser view' : 'Expand browser view'}
        >
          <Icon name={browserOnly ? 'restore' : 'maximize'} size={12} />
        </button>
        {!browserDetached && (
          <button
            className="icon-btn sm"
            onClick={toggleBrowserDetached}
            title="Pop browser out into its own window"
            aria-label="Pop out browser"
          >
            <Icon name="popout" size={12} />
          </button>
        )}
        {!browserOnly && (
          <button
            className="icon-btn sm"
            onClick={toggleBrowser}
            title={`Hide browser pane (${formatShortcut('⌘B')}) — tabs stay alive`}
            aria-label="Hide browser pane"
          >
            <Icon name="close" size={12} />
          </button>
        )}
      </div>
    </div>
  )
}
