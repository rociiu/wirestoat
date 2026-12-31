import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { NetworkRequest, RequestColorTag } from '@shared/types'
import { getHeader } from '@shared/http'
import { siteOf } from '@shared/sites'
import { useUi } from '@/store'
import { useNet } from '@/netStore'
import { useTraffic } from '@/traffic'
import { replayAsFromRequest, sendToIntruder, sendToReplay } from '@/replayStore'
import { useAuthz } from '@/authzStore'
import { Menu, type MenuItem } from '@/components/Menu'
import * as actions from '@/lib/actions'
import { saveRequest } from '@/lib/evidence'
import { addRequestToNote } from '@/lib/noteLinks'
import { runIpc } from '@/lib/runIpc'
import { Inspector } from './Inspector'
import { RequestList } from './RequestList'
import { openComparePicker } from '../compare/pickerStore'

const INSPECTOR_H_KEY = 'wirestoat.inspectorHeight'
const INSPECTOR_W_KEY = 'wirestoat.inspectorWidth'

function readStoredNumber(key: string, fallback: number): number {
  try {
    const n = Number(localStorage.getItem(key))
    return Number.isFinite(n) && n > 0 ? n : fallback
  } catch {
    return fallback
  }
}

function writeStoredNumber(key: string, value: number): void {
  try {
    localStorage.setItem(key, String(value))
  } catch {
    /* ignore storage quota/privacy errors */
  }
}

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

/** Capture number ("#") of every request, in project capture order. */
export function useRequestNumbers(): Map<string, number> {
  const version = useTraffic((s) => s.version)
  return useMemo(() => {
    const m = new Map<string, number>()
    useTraffic.getState().order.forEach((id, i) => m.set(id, i + 1))
    return m
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version])
}

const TAG_COLORS: Array<{ id: RequestColorTag; label: string }> = [
  { id: 'red', label: 'Red' },
  { id: 'orange', label: 'Orange' },
  { id: 'yellow', label: 'Yellow' },
  { id: 'green', label: 'Green' },
  { id: 'blue', label: 'Blue' },
  { id: 'purple', label: 'Purple' }
]

/** The same verbs on a request wherever it is listed. */
export function requestMenuItems(r: NetworkRequest): MenuItem[] {
  const annotate = (patch: { color?: RequestColorTag | null; note?: string }) =>
    void runIpc(window.wirestoat.traffic.setAnnotation(r.id, patch))

  return [
    { label: 'Send to Repeater', hint: '⇧⌘R', onClick: () => void sendToReplay(r.id) },
    { label: 'Send to Intruder', onClick: () => void sendToIntruder(r.id) },
    { label: 'Replay As…', onClick: () => void replayAsFromRequest(r.id) },
    { label: 'Test in Auto-Authz', onClick: () => (void useAuthz.getState().testRequest(r.id), useUi.getState().showWorkspace('authz')) },
    { label: 'Compare With…', onClick: () => openComparePicker({ kind: 'request', id: r.id }) },
    { label: 'Add to Finding…', onClick: () => saveRequest(r) },
    { label: 'Add to Note…', onClick: () => addRequestToNote(r) },
    { separator: true },
    { heading: 'Highlight & Note' },
    ...TAG_COLORS.map((c) => ({
      label: `${r.tagColor === c.id ? '✓ ' : '   '}Highlight ${c.label}`,
      onClick: () => annotate({ color: r.tagColor === c.id ? null : c.id })
    })),
    ...(r.tagColor ? [{ label: '   Clear Highlight', onClick: () => annotate({ color: null }) }] : []),
    {
      label: r.note ? 'Edit Inline Note…' : 'Add Inline Note…',
      onClick: () => useUi.getState().openDialog({ kind: 'requestNote', requestId: r.id, current: r.note ?? '' })
    },
    { separator: true },
    { label: 'Open in Browser', disabled: r.method !== 'GET', onClick: () => actions.openInBrowser(r) },
    { label: 'Copy URL', onClick: () => void actions.copyUrl(r) },
    { label: 'Copy as cURL', onClick: () => void actions.copyCurl(r) },
    { label: 'Copy as Python (requests)', onClick: () => void actions.copyPython(r) },
    { label: 'Copy as fetch', onClick: () => void actions.copyFetch(r) },
    { label: 'Copy as ffuf', onClick: () => void actions.copyFfuf(r) },
    { label: 'Copy Raw Request', onClick: () => void actions.copyRequest(r) },
    { separator: true },
    { label: 'Decode Authorization Token', disabled: !getHeader(r.headers, 'authorization'), onClick: () => actions.decodeAuthorization(r) },
    { label: 'Show Only This Site', onClick: () => (actions.filterBySite(r), useUi.getState().showWorkspace('traffic', 'requests')) },
    { label: 'Filter Requests by Host', onClick: () => (actions.filterByHost(r), useUi.getState().showWorkspace('traffic', 'requests')) },
    { label: 'Show in Traffic', onClick: () => actions.revealRequest(r) }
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
  const [inspectorSize, setInspectorSize] = useState(() => readStoredNumber(sizeKey, sideBySide ? 520 : 300))
  useEffect(() => setInspectorSize(readStoredNumber(sizeKey, sideBySide ? 520 : 300)), [sizeKey, sideBySide])
  const dragCleanupRef = useRef<(() => void) | null>(null)
  useEffect(() => () => dragCleanupRef.current?.(), [])

  // The Session column appears once the project has more than one session.
  const identityMarks = useMemo(
    () => (sessions.length < 2 ? undefined : Object.fromEntries(sessions.map((s) => [s.id, { color: s.color, name: s.name }]))),
    [sessions]
  )
  const numbers = useRequestNumbers()

  const selected = net.selectedId ? useTraffic.getState().map.get(net.selectedId) : undefined
  const menuReq = menu ? useTraffic.getState().map.get(menu.id) : undefined
  const onContext = useCallback((id: string, x: number, y: number) => setMenu({ id, x, y }), [])

  const startDrag = (e: React.PointerEvent) => {
    dragCleanupRef.current?.()
    e.currentTarget.setPointerCapture(e.pointerId)
    const start = sideBySide ? e.clientX : e.clientY
    // A saved size may be clamped after resizing the window or docking the browser.
    const drawer = e.currentTarget.nextElementSibling!.getBoundingClientRect()
    const split = e.currentTarget.parentElement!.getBoundingClientRect()
    const startSize = sideBySide ? drawer.width : drawer.height
    const max = sideBySide ? split.width - 400 : split.height - 90
    const move = (ev: PointerEvent) => setInspectorSize(Math.max(sideBySide ? 280 : 120, Math.min(max, startSize + (start - (sideBySide ? ev.clientX : ev.clientY)))))
    const detach = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
      window.removeEventListener('blur', up)
      dragCleanupRef.current = null
    }
    const up = () => {
      detach()
      setInspectorSize((size) => {
        writeStoredNumber(sizeKey, size)
        return size
      })
    }
    dragCleanupRef.current = detach
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
    window.addEventListener('blur', up)
  }

  return (
    <div className={`net-split${sideBySide ? ' row' : ''}`}>
      <RequestList requests={requests} identities={identityMarks} numbers={numbers} pageHost={pageHost} selectedId={net.selectedId} onSelect={net.select} onContext={onContext} emptyText={emptyText} />
      <div className={sideBySide ? 'v-resizer' : 'h-resizer'} onPointerDown={startDrag} />
      <div className="insp-wrap" style={sideBySide ? { width: inspectorSize } : { height: inspectorSize }}>
        <Inspector req={selected} all={all} />
      </div>
      {menu && menuReq && <Menu x={menu.x} y={menu.y} items={requestMenuItems(menuReq)} onClose={() => setMenu(null)} />}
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
