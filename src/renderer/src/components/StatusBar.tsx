import { useShallow } from 'zustand/react/shallow'
import { discardFailedDrafts, flushDrafts, useSaveStatus } from '@/lib/drafts'
import { hasScope } from '@shared/scope'
import { activeTab, useUi } from '@/store'
import { useRules, activeRuleCount } from '@/rulesStore'
import { useProxy } from '@/proxyStore'

export function StatusBar() {
  const { project, sessions, scope, tabCount, browserShown, browserDetached, workspaceTab, openSettings, showWorkspace, toggleBrowser } = useUi(
    useShallow((s) => ({
      project: s.project,
      sessions: s.sessions,
      scope: s.scope,
      tabCount: s.tabs.length,
      browserShown: s.browserShown,
      browserDetached: s.browserDetached,
      workspaceTab: s.workspaceTab,
      openSettings: s.openSettings,
      showWorkspace: s.showWorkspace,
      toggleBrowser: s.toggleBrowser
    }))
  )
  const status = useSaveStatus((s) => s.status)
  const tab = useUi(activeTab)
  const identity = sessions.find((s) => s.id === tab?.sessionId) ?? sessions[0]
  const ruleN = activeRuleCount(useRules((s) => s.rules))
  const proxy = useProxy()
  const scoped = hasScope(scope)

  const browserStatus = browserDetached
    ? 'Window'
    : workspaceTab === 'browser'
      ? 'Full view'
      : browserShown
        ? 'Docked'
        : 'Hidden'

  return (
    <footer className="statusbar">
      <div className="st-context">
        <button className="st-item st-project" onClick={() => openSettings('project')} title={`Project — ${project?.name ?? ""}`}>
          <span>{project?.name}</span>
        </button>
        {identity && (
          <button className="st-item" onClick={() => openSettings('identities')} title="Identity used by the active browser tab">
            <span className="dot" style={{ background: identity.color }} />
            <span className="st-name" aria-description={identity.name}>{identity.name}</span>
          </button>
        )}
      </div>
      <button
        className={`st-item${scoped ? '' : ' warn'}`}
        onClick={() => openSettings('scope')}
        title="Target scope rules"
      >
        {scoped ? `Scope: ${scope.filter((r) => r.enabled).length}` : 'Unscoped'}
      </button>
      {ruleN > 0 && (
        <button
          className="st-item warn"
          onClick={() => showWorkspace('rules')}
          title="Match & Replace rules are rewriting outgoing requests (and live browser traffic for rules marked Live)"
        >
          {ruleN} rule{ruleN === 1 ? '' : 's'} active
        </button>
      )}
      {proxy.running && (
        <button className="st-item ok" onClick={() => openSettings('network')} title={`Local HTTP/HTTPS proxy listening on ${proxy.host}:${proxy.port}`}>
          <span className="dot live" />
          Proxy :{proxy.port}
        </button>
      )}
      <button
        className="st-item"
        onClick={toggleBrowser}
        title="Toggle Embedded Browser pane (⌘B)"
      >
        Browser: {tabCount} tab{tabCount === 1 ? '' : 's'} · {browserStatus}
      </button>
      <span className="local-storage" role="status">
        {status === 'failed' ? (
          <>
            <button className="st-item warn" onClick={() => void flushDrafts().catch(() => {})}>Save failed · Retry</button>
            <button className="st-item" onClick={discardFailedDrafts} title="Discard unsaved failed drafts">Discard</button>
          </>
        ) : status === 'saving' ? 'Saving…' : 'Stored locally'}
      </span>
    </footer>
  )
}
