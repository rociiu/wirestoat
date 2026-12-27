import { flushDrafts, useSaveStatus } from '@/lib/drafts'
import { activeTab, useUi } from '@/store'
import { useRules, activeRuleCount } from '@/rulesStore'

export function StatusBar() {
  const { project, sessions, openSettings } = useUi()
  const status = useSaveStatus(s => s.status)
  const tab = useUi(activeTab)
  const identity = sessions.find((s) => s.id === tab?.sessionId) ?? sessions[0]
  const ruleN = activeRuleCount(useRules((s) => s.rules))

  return (
    <footer className="statusbar">
      {ruleN > 0 && (
        <button className="st-item warn" onClick={() => openSettings('rules')} title="Rules are rewriting outgoing requests (and live browser traffic for rules marked Live)">
          {ruleN} rule{ruleN === 1 ? '' : 's'} active
        </button>
      )}
      {identity && (
        <button className="st-item" onClick={() => openSettings('identities')} title="Identity used by the current tab">
          <span className="dot" style={{ background: identity.color }} />
          {identity.name}
        </button>
      )}
      <button className="st-item" onClick={() => openSettings('project')} title="Project — everything is stored locally">
        {project?.name}
      </button>
      <span className="grow" />
      <span className="local-storage" role="status">
        {status === 'failed' ? (
          <button className="st-item warn" onClick={() => void flushDrafts().catch(() => {})}>Save failed · Retry</button>
        ) : status === 'saving' ? 'Saving…' : 'Stored locally'}
      </span>
    </footer>
  )
}
