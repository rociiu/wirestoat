import { activeRuleCount, useRules } from '@/rulesStore'
import { useUi } from '@/store'
import { RulesEditor } from '@/components/RulesEditor'

/** Proxy → Match & Replace: first-class live traffic and replay rewriting workspace. */
export function RulesView() {
  const rules = useRules((s) => s.rules)
  const openSettings = useUi((s) => s.openSettings)
  const active = activeRuleCount(rules)
  const live = rules.filter((r) => r.enabled && r.live).length

  return (
    <div className="rules-view">
      <div className="view-head">
        <h2>Match &amp; Replace</h2>
        <span className="muted">Automatically rewrite headers, URLs, and bodies across Repeater, Intruder, Automate, and live browser traffic.</span>
        <span className="grow" />
        {active > 0 && (
          <span className="tag mono">
            {active} active{live ? ` · ${live} live` : ''}
          </span>
        )}
        <button className="btn sm" onClick={() => openSettings('environment')}>
          Environment Vars…
        </button>
      </div>
      <div className="rules-body">
        <div className="rules-inner">
          <RulesEditor />
        </div>
      </div>
    </div>
  )
}
