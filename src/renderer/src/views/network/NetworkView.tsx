import { useMemo, useRef, type ReactNode } from 'react'
import { filterRequests, matchesQuick, QUICK_FILTERS, type QuickFilter } from '@shared/filter'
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
  const names = useMemo(() => Object.fromEntries(sessions.map((s) => [s.id, s.name])), [sessions])
  const search = useRef<HTMLInputElement>(null)
  const scoped = hasScope(scope)
  const all = useAllRequests()

  const pool = useMemo(
    () => (net.allTabs || !tab ? all : all.filter((r) => r.tabId === tab.id)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [all, net.allTabs, tab?.id]
  )
  const visible = useMemo(
    () => filterRequests(pool, { query: net.query, quick: net.quick, onlyInScope: net.onlyInScope && scoped, identities: names }),
    [pool, net.query, net.quick, net.onlyInScope, scoped, names]
  )
  // Chip counts follow the search and scope filters, so each chip says what clicking it would show.
  const counts = useMemo(() => {
    const base = filterRequests(pool, { query: net.query, quick: 'all', onlyInScope: net.onlyInScope && scoped, identities: names })
    const c = {} as Record<QuickFilter, number>
    for (const f of QUICK_FILTERS) c[f.id] = f.id === 'all' ? base.length : base.reduce((n, r) => n + (matchesQuick(r, f.id) ? 1 : 0), 0)
    return c
  }, [pool, net.query, net.onlyInScope, scoped, names])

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
            placeholder="Filter…  method:POST  status:4xx  host:api.example.com  color:red  has:note  source:proxy"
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
          {QUICK_FILTERS.filter((f) => f.group !== 'meta' || counts[f.id] > 0 || net.quick === f.id).map((f, i, arr) => (
            <span key={f.id} className="chip-slot">
              {i > 0 && f.group !== arr[i - 1].group && <span className="chip-sep" />}
              <button className={`chip${net.quick === f.id ? ' on' : ''}${f.group === 'status' ? ` st-${f.id}` : ''}`} onClick={() => net.setQuick(f.id)} disabled={!counts[f.id] && net.quick !== f.id}>
                {f.label}
                {f.id !== 'all' && counts[f.id] > 0 && <span className="chip-n">{counts[f.id]}</span>}
              </button>
            </span>
          ))}
        </div>
        <span className="grow" />
        <label className="check-sm" title="Show requests from every tab, not just the active one">
          <input type="checkbox" checked={net.allTabs} onChange={(e) => net.setAllTabs(e.target.checked)} />
          All tabs
        </label>
        <span className="muted count-label">{visible.length}{visible.length !== all.length ? ` / ${all.length}` : ''}</span>
        <button className="btn xs ghost" title="Import HTTP Archive (.har) into this project" onClick={() => void actions.importHar()}>
          Import HAR…
        </button>
        <button className="icon-btn sm" title="Clear captured requests" onClick={actions.clearTraffic}>
          <Icon name="trash" size={13} />
        </button>
      </div>
      <RequestSplit requests={visible} all={all} pageHost={net.allTabs ? null : hostOf(tab?.url)} />
    </div>
  )
}
