import { useCallback, useMemo, useRef, useState } from 'react'
import { filterRequests, QUICK_FILTERS } from '@shared/filter'
import { hasScope, isInScope } from '@shared/scope'
import type { NetworkRequest } from '@shared/types'
import { getHeader } from '@shared/http'
import { activeTab, useUi } from '@/store'
import { useNet } from '@/netStore'
import { useTraffic } from '@/traffic'
import { sendToReplay } from '@/replayStore'
import { Icon } from '@/components/Icon'
import { Menu, type MenuItem } from '@/components/Menu'
import * as actions from '@/lib/actions'
import { Inspector } from './Inspector'
import { RequestList } from './RequestList'
import { ScopePopover } from './ScopePopover'
import { openComparePicker } from '../compare/pickerStore'

const INSPECTOR_KEY = 'tracebit.inspectorHeight'

export function NetworkView() {
  const net = useNet()
  const tab = useUi(activeTab)
  const scope = useUi((s) => s.scope)
  const version = useTraffic((s) => s.version)
  const search = useRef<HTMLInputElement>(null)
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null)
  const [scopeOpen, setScopeOpen] = useState(false)
  const [inspectorH, setInspectorH] = useState(() => Number(localStorage.getItem(INSPECTOR_KEY)) || 300)
  const scoped = hasScope(scope)
  const pageScope = scoped && tab?.url.startsWith('http') ? isInScope(scope, tab.url) : null

  const all = useMemo(() => {
    const { map, order } = useTraffic.getState()
    const out: NetworkRequest[] = []
    for (const id of order) {
      const r = map.get(id)
      if (r) out.push(r)
    }
    return out
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version])

  const visible = useMemo(() => {
    const pool = net.allTabs || !tab ? all : all.filter((r) => r.tabId === tab.id)
    return filterRequests(pool, { query: net.query, quick: net.quick, onlyInScope: net.onlyInScope && scoped })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [all, net.query, net.quick, net.onlyInScope, net.allTabs, tab?.id, scoped])

  const selected = net.selectedId ? all.find((r) => r.id === net.selectedId) : undefined
  const menuReq = menu ? all.find((r) => r.id === menu.id) : undefined

  const onContext = useCallback((id: string, x: number, y: number) => setMenu({ id, x, y }), [])

  const menuItems = (r: NetworkRequest): MenuItem[] => [
    { label: 'Open Details', onClick: () => net.select(r.id) },
    { label: 'Send to Replay', hint: '⇧⌘R', onClick: () => void sendToReplay(r.id) },
    { separator: true },
    { label: 'Copy URL', onClick: () => void actions.copyUrl(r) },
    { label: 'Copy as cURL', onClick: () => void actions.copyCurl(r) },
    { label: 'Copy Request', onClick: () => void actions.copyRequest(r) },
    { separator: true },
    { label: 'Decode Authorization Token', disabled: !getHeader(r.headers, 'authorization'), onClick: () => actions.decodeAuthorization(r) },
    { label: 'Compare With…', onClick: () => openComparePicker({ kind: 'request', id: r.id }) },
    { label: 'Filter by Host', onClick: () => actions.filterByHost(r) }
  ]

  const startDrag = (e: React.PointerEvent) => {
    e.currentTarget.setPointerCapture(e.pointerId)
    const startY = e.clientY
    const startH = inspectorH
    const move = (ev: PointerEvent) => setInspectorH(Math.max(120, Math.min(window.innerHeight - 260, startH + (startY - ev.clientY))))
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      setInspectorH((h) => (localStorage.setItem(INSPECTOR_KEY, String(h)), h))
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  return (
    <div className="net-view">
      <div className="net-toolbar">
        <div className="search">
          <Icon name="search" size={13} />
          <input
            ref={search}
            value={net.query}
            onChange={(e) => net.setQuery(e.target.value)}
            placeholder="Filter…  method:POST  status:4xx  host:api.example.com  type:xhr"
            spellCheck={false}
            onKeyDown={(e) => e.key === 'Escape' && (net.setQuery(''), search.current?.blur())}
          />
          {net.query && (
            <button className="icon-btn sm" onClick={() => net.setQuery('')} aria-label="Clear filter">
              <Icon name="close" size={11} />
            </button>
          )}
          <span className="kbd">⌘K</span>
        </div>
        <div className="scope-wrap">
          <button className={`badge scope-btn${pageScope === null ? '' : pageScope ? ' in' : ' out'}`} onClick={() => setScopeOpen((v) => !v)}>
            {scoped ? (pageScope === null ? 'SCOPE' : pageScope ? 'IN SCOPE' : 'OUT OF SCOPE') : '+ Add Scope'}
          </button>
          {scopeOpen && <ScopePopover onClose={() => setScopeOpen(false)} />}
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
        <label className={`check-sm${scoped ? '' : ' disabled'}`} title={scoped ? '' : 'Add a scope rule first'}>
          <input type="checkbox" checked={net.onlyInScope && scoped} disabled={!scoped} onChange={(e) => net.setOnlyInScope(e.target.checked)} />
          Show only in-scope traffic
        </label>
        <label className="check-sm" title="Show requests from every tab, not just the active one">
          <input type="checkbox" checked={net.allTabs} onChange={(e) => net.setAllTabs(e.target.checked)} />
          All tabs
        </label>
        <span className="muted count-label">{visible.length}{visible.length !== all.length ? ` / ${all.length}` : ''}</span>
        <button
          className="icon-btn sm"
          title="Clear captured requests"
          onClick={() => {
            const id = net.allTabs ? undefined : tab?.id
            void window.tracebit.traffic.clear(id).then(() => useTraffic.getState().clear(id))
            net.select(null)
          }}
        >
          <Icon name="trash" size={13} />
        </button>
      </div>

      <RequestList requests={visible} pageHost={net.allTabs ? null : hostOf(tab?.url)} selectedId={net.selectedId} onSelect={net.select} onContext={onContext} />

      <div className="h-resizer" onPointerDown={startDrag} />
      <div className="insp-wrap" style={{ height: inspectorH }}>
        <Inspector req={selected} all={all} />
      </div>

      {menu && menuReq && <Menu x={menu.x} y={menu.y} items={menuItems(menuReq)} overlay={false} onClose={() => setMenu(null)} />}
    </div>
  )
}

function hostOf(url: string | undefined): string | null {
  try {
    return url ? new URL(url).host : null
  } catch {
    return null
  }
}
