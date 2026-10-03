import { useCallback, useEffect, useMemo, useState } from 'react'
import type { NetworkRequest } from '@shared/types'
import { getHeader } from '@shared/http'
import { siteOf } from '@shared/sites'
import { useUi } from '@/store'
import { useNet } from '@/netStore'
import { useTraffic } from '@/traffic'
import { replayAsFromRequest, sendToReplay } from '@/replayStore'
import { Menu, type MenuItem } from '@/components/Menu'
import * as actions from '@/lib/actions'
import { saveRequest } from '@/lib/evidence'
import { Inspector } from './Inspector'
import { RequestList } from './RequestList'
import { openComparePicker } from '../compare/pickerStore'

const INSPECTOR_H_KEY = 'tracebit.inspectorHeight'
const INSPECTOR_W_KEY = 'tracebit.inspectorWidth'

/** Every captured request of the selected site (all sites by default), in capture order. */
export function useAllRequests(): NetworkRequest[] {
  const version = useTraffic((s) => s.version)
  const site = useUi((s) => s.siteFilter)
  return useMemo(() => {
    const { map, order } = useTraffic.getState()
    const out: NetworkRequest[] = []
    for (const id of order) {
      const r = map.get(id)
      if (r && (site === null || siteOf(r.url) === site)) out.push(r)
    }
    return out
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version, site])
}

/** The same verbs on a request wherever it is listed. */
export function requestMenuItems(r: NetworkRequest): MenuItem[] {
  return [
    { label: 'Send to Replay', hint: '⇧⌘R', onClick: () => void sendToReplay(r.id) },
    { label: 'Replay As…', onClick: () => void replayAsFromRequest(r.id) },
    { label: 'Compare With…', onClick: () => openComparePicker({ kind: 'request', id: r.id }) },
    { label: 'Save to Notebook…', onClick: () => saveRequest(r) },
    { separator: true },
    { label: 'Copy URL', onClick: () => void actions.copyUrl(r) },
    { label: 'Copy as cURL', onClick: () => void actions.copyCurl(r) },
    { label: 'Copy Request', onClick: () => void actions.copyRequest(r) },
    { separator: true },
    { label: 'Decode Authorization Token', disabled: !getHeader(r.headers, 'authorization'), onClick: () => actions.decodeAuthorization(r) },
    { label: 'Filter Requests by Host', onClick: () => (actions.filterByHost(r), useUi.getState().showWorkspace('traffic', 'requests')) },
    { label: 'Show in Requests', onClick: () => actions.revealRequest(r) }
  ]
}

/**
 * Request list + inspector. Side by side when the tool has the full width (browser hidden or
 * docked on top); stacked when the browser sits beside it.
 */
export function RequestSplit({ requests, pageHost, all, emptyText }: { requests: NetworkRequest[]; pageHost: string | null; all: NetworkRequest[]; emptyText?: string }) {
  const net = useNet()
  const sessions = useUi((s) => s.sessions)
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null)
  const sideBySide = useUi((s) => !s.browserShown || s.browserDock === 'top' || s.workspaceTab === 'browser')
  const sizeKey = sideBySide ? INSPECTOR_W_KEY : INSPECTOR_H_KEY
  const [inspectorSize, setInspectorSize] = useState(() => Number(localStorage.getItem(sizeKey)) || (sideBySide ? 520 : 300))
  useEffect(() => setInspectorSize(Number(localStorage.getItem(sizeKey)) || (sideBySide ? 520 : 300)), [sizeKey, sideBySide])

  // Mark rows with their identity only when the list actually mixes identities.
  const identityMarks = useMemo(() => {
    const ids = new Set(requests.map((r) => r.sessionId))
    if (ids.size < 2) return undefined
    return Object.fromEntries(sessions.map((s) => [s.id, { color: s.color, name: s.name }]))
  }, [requests, sessions])

  const selected = net.selectedId ? useTraffic.getState().map.get(net.selectedId) : undefined
  const menuReq = menu ? useTraffic.getState().map.get(menu.id) : undefined
  const onContext = useCallback((id: string, x: number, y: number) => setMenu({ id, x, y }), [])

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
    <div className={`net-split${sideBySide ? ' row' : ''}`}>
      <RequestList requests={requests} identities={identityMarks} pageHost={pageHost} selectedId={net.selectedId} onSelect={net.select} onContext={onContext} emptyText={emptyText} />
      <div className={sideBySide ? 'v-resizer' : 'h-resizer'} onPointerDown={startDrag} />
      <div className="insp-wrap" style={sideBySide ? { width: inspectorSize } : { height: inspectorSize }}>
        <Inspector req={selected} all={all} />
      </div>
      {menu && menuReq && <Menu x={menu.x} y={menu.y} items={requestMenuItems(menuReq)} overlay={false} onClose={() => setMenu(null)} />}
    </div>
  )
}

export function hostOf(url: string | undefined): string | null {
  try {
    return url ? new URL(url).host : null
  } catch {
    return null
  }
}
