import { hasScope } from '@shared/scope'
import { useUi } from '@/store'
import { Logo } from './Icon'

/** Shown behind the (hidden) page view when the active tab is blank. */
export function StartScreen() {
  const { project, scope, sessions, activeTabId, tabs } = useUi()
  const tab = tabs.find((t) => t.id === activeTabId)
  const session = sessions.find((s) => s.id === tab?.sessionId)
  return (
    <div className="start-screen">
      <div className="inner">
        <Logo size={48} />
        <h1>Tracebit</h1>
        <p>
          Browse, inspect, modify, replay and understand web traffic — without leaving the browser. Press <kbd>⌘L</kbd> and enter a URL to begin.
        </p>
        <div className="facts">
          <span className="badge">Project: {project?.name}</span>
          <span className="badge">Session: {session?.name}</span>
          <span className={`badge ${hasScope(scope) ? 'in' : ''}`}>{hasScope(scope) ? `${scope.filter((r) => r.enabled).length} scope rule(s)` : 'No scope set'}</span>
        </div>
      </div>
    </div>
  )
}
