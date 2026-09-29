import { hasScope } from '@shared/scope'
import { useUi, type WorkspaceTab } from '@/store'
import { useTraffic } from '@/traffic'

const TABS: Array<{ id: WorkspaceTab; label: string }> = [
  { id: 'network', label: 'Network' },
  { id: 'replay', label: 'Replay' },
  { id: 'storage', label: 'Storage' },
  { id: 'decoder', label: 'Decoder' },
  { id: 'compare', label: 'Compare' }
]

export function BottomBar() {
  const { workspaceTab, showWorkspace, panelCollapsed, togglePanel, project, scope } = useUi()
  const total = useTraffic((s) => s.version && s.map.size)
  return (
    <div className="bottombar">
      {TABS.map((t) => (
        <button
          key={t.id}
          className={`wtab${workspaceTab === t.id && !panelCollapsed ? ' active' : ''}`}
          onClick={() => (workspaceTab === t.id && !panelCollapsed ? togglePanel() : showWorkspace(t.id))}
        >
          {t.label}
          {t.id === 'network' && total > 0 && <span className="count">{total}</span>}
        </button>
      ))}
      <div className="spacer" />
      <div className="status">
        <span>{hasScope(scope) ? `Scope · ${scope.filter((r) => r.enabled).length} rule(s)` : 'No scope'}</span>
        <span>Project · {project?.name}</span>
      </div>
    </div>
  )
}
