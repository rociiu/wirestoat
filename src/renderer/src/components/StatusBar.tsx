import { hasScope } from '@shared/scope'
import { activeTab, useUi } from '@/store'
import { useTraffic } from '@/traffic'
import { useIntercept } from '@/interceptStore'
import { useRules, activeRuleCount } from '@/rulesStore'

/**
 * State only — no tools live here. Every item shows one piece of context
 * (capture, scope, identity, project) and opens the place where it is edited.
 */
export function StatusBar() {
  const { project, scope, sessions, openSettings, showWorkspace, setPaletteOpen } = useUi()
  const tab = useUi(activeTab)
  const tabs = useUi((s) => s.tabs)
  const captureErrors = tabs.filter((t) => t.captureError)
  const total = useTraffic((s) => s.version && s.map.size)
  const identity = sessions.find((s) => s.id === tab?.sessionId) ?? sessions[0]
  const rules = scope.filter((r) => r.enabled).length
  const intercept = useIntercept()
  const ruleN = activeRuleCount(useRules((s) => s.rules))

  return (
    <footer className="statusbar">
      <button className={`st-item${captureErrors.length ? ' warn' : ''}`} onClick={() => showWorkspace('traffic', 'requests')} title={captureErrors.length ? captureErrors.map((t) => `${t.title}: ${t.captureError}`).join('\n') : 'Capturing browser traffic'}>
        <span className={`dot ${captureErrors.length ? 'hold' : 'live'}`} />
        {captureErrors.length ? 'Capture degraded' : 'Capturing'}
        <span className="num">{total}</span>
      </button>
      {ruleN > 0 && (
        <button className="st-item warn" onClick={() => openSettings('rules')} title="Rules are rewriting outgoing requests (and live browser traffic for rules marked Live)">
          {ruleN} rule{ruleN === 1 ? '' : 's'} active
        </button>
      )}
      <button className={`st-item${intercept.enabled ? ' warn' : ''}`} onClick={() => (intercept.enabled ? intercept.setOpen(true) : void intercept.toggle())} title="Intercept (⌘I)">
        Intercept: {intercept.enabled ? `ON${intercept.queue.length ? ` · ${intercept.queue.length} held` : ''}` : 'OFF'}
      </button>
      <button className={`st-item${hasScope(scope) ? '' : ' warn'}`} onClick={() => openSettings('scope')} title="Hosts you are authorized to test">
        {hasScope(scope) ? `Scope · ${rules} rule${rules === 1 ? '' : 's'}` : 'No scope set'}
      </button>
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
      <button className="st-item" onClick={() => setPaletteOpen(true)} title="Search traffic and run any command">
        Search &amp; commands <span className="kbd">⌘K</span>
      </button>
    </footer>
  )
}
