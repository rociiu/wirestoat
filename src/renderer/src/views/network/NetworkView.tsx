import { useMemo, useRef, type ReactNode } from 'react'
import { filterRequests, QUICK_FILTERS } from '@shared/filter'
import { hasScope } from '@shared/scope'
import { activeTab, useUi } from '@/store'
import { useNet } from '@/netStore'
import { Icon } from '@/components/Icon'
import * as actions from '@/lib/actions'
import { hostOf, RequestSplit, useAllRequests } from './RequestSplit'

/** Traffic → Requests: every captured request, filterable. */
export function NetworkView({ lead }: { lead?: ReactNode }) {
  const net = useNet()
  const tab = useUi(activeTab)
  const scope = useUi((s) => s.scope)
  const sessions = useUi((s) => s.sessions)
  const openSettings = useUi((s) => s.openSettings)
  const names = useMemo(() => Object.fromEntries(sessions.map((s) => [s.id, s.name])), [sessions])
  const search = useRef<HTMLInputElement>(null)
  const scoped = hasScope(scope)
  const all = useAllRequests()

  const visible = useMemo(() => {
    const pool = net.allTabs || !tab ? all : all.filter((r) => r.tabId === tab.id)
    return filterRequests(pool, { query: net.query, quick: net.quick, onlyInScope: net.onlyInScope && scoped, identities: names })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [all, net.query, net.quick, net.onlyInScope, net.allTabs, tab?.id, scoped, names])

  return (
    <div className="net-view">
      <div className="net-toolbar">
        {lead}
        <div className="search">
          <Icon name="search" size={13} />
          <input
            ref={search}
            value={net.query}
            onChange={(e) => net.setQuery(e.target.value)}
            placeholder="Filter…  method:POST  status:4xx  host:api.example.com  identity:alice"
            spellCheck={false}
            onKeyDown={(e) => e.key === 'Escape' && (net.setQuery(''), search.current?.blur())}
          />
          {net.query && (
            <button className="icon-btn sm" onClick={() => net.setQuery('')} aria-label="Clear filter">
              <Icon name="close" size={11} />
            </button>
          )}
          <span className="kbd">⌘F</span>
        </div>
      </div>
      <div className="net-filters">
        <div className="chips">
          {QUICK_FILTERS.map((f) => (
            <button key={f.id} className={`chip${net.quick === f.id ? ' on' : ''}`} onClick={() => net.setQuick(f.id)}>
              {f.label}
            </button>
          ))}
        </div>
        <span className="grow" />
        {scoped ? (
          <label className="check-sm" title="Hide requests to hosts outside the project scope">
            <input type="checkbox" checked={net.onlyInScope} onChange={(e) => net.setOnlyInScope(e.target.checked)} />
            In scope only
          </label>
        ) : (
          <button className="link check-sm" onClick={() => openSettings('scope')} title="Define which hosts you are authorized to test">
            Set scope…
          </button>
        )}
        <label className="check-sm" title="Show requests from every tab, not just the active one">
          <input type="checkbox" checked={net.allTabs} onChange={(e) => net.setAllTabs(e.target.checked)} />
          All tabs
        </label>
        <span className="muted count-label">{visible.length}{visible.length !== all.length ? ` / ${all.length}` : ''}</span>
        <button className="icon-btn sm" title="Clear captured requests" onClick={actions.clearTraffic}>
          <Icon name="trash" size={13} />
        </button>
      </div>
      <RequestSplit requests={visible} all={all} pageHost={net.allTabs ? null : hostOf(tab?.url)} />
    </div>
  )
}
