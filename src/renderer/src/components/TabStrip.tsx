import { useLayoutEffect, useRef } from 'react'
import { formatShortcut } from '@/lib/theme'
import { useUi } from '@/store'
import { Icon } from './Icon'

export function TabStrip() {
  const { tabs, activeTabId, sessions } = useUi()
  const api = window.tracebit
  const list = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const el = list.current!
    const reveal = () => el.querySelector('.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    reveal()
    const observer = new ResizeObserver(reveal)
    observer.observe(el)
    return () => observer.disconnect()
  }, [activeTabId, tabs.length])

  return (
    <div className="tabstrip">
      <div className="tabs" ref={list} role="tablist" aria-label="Browser tabs"
        onWheel={e => {
          if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) e.currentTarget.scrollLeft += e.deltaY
        }}
      >
        {tabs.map((t, index) => {
          const session = sessions.find(s => s.id === t.sessionId)
          const active = t.id === activeTabId
          const title = t.title || 'New Tab'
          return (
            <div key={t.id} className={`tab no-drag${active ? ' active' : ''}`}
              onAuxClick={e => e.button === 1 && api.tab.close(t.id)}
              title={`${title}\n${t.url}`}
            >
              <button role="tab" className="tab-select" aria-selected={active} tabIndex={active ? 0 : -1}
                onClick={() => api.tab.activate(t.id)}
                onKeyDown={e => {
                  const next = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: tabs.length - 1 }[e.key]
                  if (typeof next !== 'number') return
                  e.preventDefault()
                  const i = (next + tabs.length) % tabs.length
                  list.current?.querySelectorAll<HTMLButtonElement>('[role=tab]')[i]?.focus()
                  void api.tab.activate(tabs[i].id)
                }}
              >
                {t.loading ? <span className="spinner" /> : t.favicon ? (
                  <img className="favicon" src={t.favicon} alt="" />
                ) : <span className="favicon" style={{ background: 'var(--bg-active)' }} />}
                <span className="title">{title}</span>
                {sessions.length > 1 && session && <span className="dot" style={{ background: session.color }} title={session.name} />}
              </button>
              <button className="close" tabIndex={active ? 0 : -1} onClick={() => api.tab.close(t.id)} aria-label={`Close ${title}`}>
                <Icon name="close" size={11} />
              </button>
            </div>
          )
        })}
      </div>
      <button className="icon-btn no-drag" style={{ marginBottom: 1 }} onClick={() => api.tab.create({})} aria-label="New tab" title={`New tab (${formatShortcut('⌘T')})`}>
        <Icon name="plus" />
      </button>
    </div>
  )
}
