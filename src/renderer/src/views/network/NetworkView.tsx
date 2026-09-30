import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { filterRequests, QUICK_FILTERS } from '@shared/filter'
import { hasScope } from '@shared/scope'
import type { NetworkRequest } from '@shared/types'
import { getHeader } from '@shared/http'
import { activeTab, useUi } from '@/store'
import { useNet } from '@/netStore'
import { useTraffic } from '@/traffic'
import { replayAsFromRequest, sendToReplay } from '@/replayStore'
import { Icon } from '@/components/Icon'
import { Menu, type MenuItem } from '@/components/Menu'
import * as actions from '@/lib/actions'
import { Inspector } from './Inspector'
import { RequestList } from './RequestList'
import { openComparePicker } from '../compare/pickerStore'

const INSPECTOR_H_KEY = 'tracebit.inspectorHeight'
const INSPECTOR_W_KEY = 'tracebit.inspectorWidth'

export function NetworkView() {
  const net = useNet()
  const tab = useUi(activeTab)
  const scope = useUi((s) => s.scope)
  const sessions = useUi((s) => s.sessions)
  const names = useMemo(() => Object.fromEntries(sessions.map((s) => [s.id, s.name])), [sessions])
  const version = useTraffic((s) => s.version)
  const search = useRef<HTMLInputElement>(null)
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null)
  const openSettings = useUi((s) => s.openSettings)
  // Docked at the bottom the panel is wide and short, so list and inspector sit side by side.
  const sideBySide = useUi((s) => s.dock === 'bottom' || (s.maximized && !s.panelCollapsed))
  const sizeKey = sideBySide ? INSPECTOR_W_KEY : INSPECTOR_H_KEY
  const [inspectorSize, setInspectorSize] = useState(() => Number(localStorage.getItem(sizeKey)) || (sideBySide ? 520 : 300))
  useEffect(() => setInspectorSize(Number(localStorage.getItem(sizeKey)) || (sideBySide ? 520 : 300)), [sizeKey, sideBySide])
  const scoped = hasScope(scope)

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
    return filterRequests(pool, { query: net.query, quick: net.quick, onlyInScope: net.onlyInScope && scoped, identities: names })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [all, net.query, net.quick, net.onlyInScope, net.allTabs, tab?.id, scoped, names])

  // Mark rows with their identity only when the list actually mixes identities.
  const identityMarks = useMemo(() => {
    const ids = new Set(visible.map((r) => r.sessionId))
    if (ids.size < 2) return undefined
    return Object.fromEntries(sessions.map((s) => [s.id, { color: s.color, name: s.name }]))
  }, [visible, sessions])

  const selected = net.selectedId ? all.find((r) => r.id === net.selectedId) : undefined
  const menuReq = menu ? all.find((r) => r.id === menu.id) : undefined

  const onContext = useCallback((id: string, x: number, y: number) => setMenu({ id, x, y }), [])

  const menuItems = (r: NetworkRequest): MenuItem[] => [
    { label: 'Open Details', onClick: () => net.select(r.id) },
    { label: 'Send to Replay', hint: '⇧⌘R', onClick: () => void sendToReplay(r.id) },
    { label: 'Replay As…', onClick: () => void replayAsFromRequest(r.id) },
    { label: 'Compare With…', onClick: () => openComparePicker({ kind: 'request', id: r.id }) },
    { separator: true },
    { label: 'Copy URL', onClick: () => void actions.copyUrl(r) },
    { label: 'Copy as cURL', onClick: () => void actions.copyCurl(r) },
    { label: 'Copy Request', onClick: () => void actions.copyRequest(r) },
    { separator: true },
    { label: 'Decode Authorization Token', disabled: !getHeader(r.headers, 'authorization'), onClick: () => actions.decodeAuthorization(r) },
    { label: 'Filter by Host', onClick: () => actions.filterByHost(r) }
  ]

  const startDrag = (e: React.PointerEvent) => {
    e.currentTarget.setPointerCapture(e.pointerId)
    const start = sideBySide ? e.clientX : e.clientY
    const startSize = inspectorSize
    const max = sideBySide ? window.innerWidth - 320 : window.innerHeight - 260
    const move = (ev: PointerEvent) => setInspectorSize(Math.max(sideBySide ? 280 : 120, Math.min(max, startSize + (start - (sideBySide ? ev.clientX : ev.clientY)))))
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      setInspectorSize((size) => (localStorage.setItem(sizeKey, String(size)), size))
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

      <div className={`net-split${sideBySide ? ' row' : ''}`}>
        <RequestList requests={visible} identities={identityMarks} pageHost={net.allTabs ? null : hostOf(tab?.url)} selectedId={net.selectedId} onSelect={net.select} onContext={onContext} />
        <div className={sideBySide ? 'v-resizer' : 'h-resizer'} onPointerDown={startDrag} />
        <div className="insp-wrap" style={sideBySide ? { width: inspectorSize } : { height: inspectorSize }}>
          <Inspector req={selected} all={all} />
        </div>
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
