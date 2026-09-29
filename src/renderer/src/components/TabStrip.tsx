import { useUi } from '@/store'
import { Icon } from './Icon'

export function TabStrip() {
  const { tabs, activeTabId, sessions } = useUi()
  const api = window.tracebit
  const multiSession = sessions.length > 1

  return (
    <div className="tabstrip drag">
      <div className="tabs">
        {tabs.map((t) => {
          const session = sessions.find((s) => s.id === t.sessionId)
          return (
            <div
              key={t.id}
              className={`tab no-drag${t.id === activeTabId ? ' active' : ''}`}
              onMouseDown={(e) => e.button === 0 && api.tab.activate(t.id)}
              onAuxClick={(e) => e.button === 1 && api.tab.close(t.id)}
              title={`${t.title}\n${t.url}`}
            >
              {t.loading ? (
                <span className="spinner" />
              ) : t.favicon ? (
                <img className="favicon" src={t.favicon} alt="" />
              ) : (
                <span className="favicon" style={{ background: 'var(--bg-active)' }} />
              )}
              <span className="title">{t.title || 'New Tab'}</span>
              {multiSession && session && <span className="dot" style={{ background: session.color }} title={session.name} />}
              <button className="close" onMouseDown={(e) => e.stopPropagation()} onClick={() => api.tab.close(t.id)} aria-label="Close tab">
                <Icon name="close" size={11} />
              </button>
            </div>
          )
        })}
      </div>
      <button className="icon-btn no-drag" style={{ marginBottom: 1 }} onClick={() => api.tab.create({})} aria-label="New tab" title="New tab (⌘T)">
        <Icon name="plus" />
      </button>
    </div>
  )
}
