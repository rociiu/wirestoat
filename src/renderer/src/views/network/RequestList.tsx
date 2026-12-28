import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import type { NetworkRequest } from '@shared/types'
import { formatBytes, formatClock, formatDuration, mimeLabel } from '@shared/format'
import { methodClass, responseSize, statusClass, statusText, typeLabel } from '@/lib/requests'

const ROW_H = 24

type ColId = 'num' | 'method' | 'site' | 'path' | 'status' | 'size' | 'time' | 'type' | 'mime' | 'session' | 'when'

interface Col {
  id: ColId
  label: string
  width: number
  min: number
  /** Lower numbers are hidden first when the list is too narrow. */
  priority: number
  align?: 'right'
}

/** `path` is the flexible column; the others have resizable fixed widths. */
const COLUMNS: Col[] = [
  { id: 'num', label: '#', width: 48, min: 32, priority: 3, align: 'right' },
  { id: 'method', label: 'Method', width: 56, min: 44, priority: 10 },
  { id: 'site', label: 'Site', width: 140, min: 60, priority: 5 },
  { id: 'path', label: 'Path', width: 0, min: 120, priority: 10 },
  { id: 'status', label: 'Status', width: 50, min: 40, priority: 9 },
  { id: 'size', label: 'Size', width: 62, min: 44, priority: 6, align: 'right' },
  { id: 'time', label: 'Time', width: 62, min: 44, priority: 7, align: 'right' },
  { id: 'type', label: 'Type', width: 52, min: 40, priority: 8 },
  { id: 'mime', label: 'MIME', width: 56, min: 40, priority: 1 },
  { id: 'session', label: 'Session', width: 80, min: 50, priority: 4 },
  { id: 'when', label: 'Started', width: 96, min: 60, priority: 0 }
]

const WIDTHS_KEY = 'wirestoat.trafficColumns'

function loadWidths(): Partial<Record<ColId, number>> {
  try {
    return JSON.parse(localStorage.getItem(WIDTHS_KEY) ?? '{}')
  } catch {
    return {}
  }
}

/** Columns that fit `available` px, dropping the lowest-priority ones first. */
function fitColumns(available: number, widths: Partial<Record<ColId, number>>, optional: Set<ColId>): Col[] {
  let cols = COLUMNS.filter((c) => !optional.has(c.id)).map((c) => ({ ...c, width: c.id === 'path' ? c.min : (widths[c.id] ?? c.width) }))
  const total = (cs: Col[]) => cs.reduce((n, c) => n + c.width + 8, 20)
  while (total(cols) > available && cols.length > 3) {
    const drop = cols.reduce((lo, c) => (c.priority < lo.priority ? c : lo))
    if (drop.priority >= 10) break
    cols = cols.filter((c) => c !== drop)
  }
  return cols
}

const template = (cols: Col[]) => cols.map((c) => (c.id === 'path' ? `minmax(${c.min}px, 1fr)` : `${c.width}px`)).join(' ')

const Row = memo(function Row({
  req,
  cols,
  num,
  selected,
  showHost,
  identity,
  onSelect,
  onContext
}: {
  req: NetworkRequest
  cols: Col[]
  num?: number
  selected: boolean
  showHost: boolean
  /** Identity colour + name. */
  identity?: { color: string; name: string }
  onSelect: (id: string) => void
  onContext: (id: string, x: number, y: number) => void
}) {
  const cell = (id: ColId) => {
    switch (id) {
      case 'num':
        return <span key={id} className="c-num">{num ?? ''}</span>
      case 'method':
        return <span key={id} className={`c-method ${methodClass(req.method)}`}>{req.method}</span>
      case 'site':
        return <span key={id} className="c-site">{req.host}</span>
      case 'path':
        return (
          <span key={id} className="c-path">
            {req.source === 'proxy' && <span className="src-pill" title="Captured via Local Proxy">Proxy</span>}
            <span className="p">{req.path}</span>
            {req.query && <span className="q">?{req.query}</span>}
            {showHost && <span className="h">{req.host}</span>}
            {req.note && <span className="note-pill" title={req.note}>✎ {req.note}</span>}
          </span>
        )
      case 'status':
        return <span key={id} className="c-status">{statusText(req)}</span>
      case 'size':
        return <span key={id} className="c-size">{req.finished ? formatBytes(responseSize(req)) : ''}</span>
      case 'time':
        return <span key={id} className="c-time">{req.finished ? formatDuration(req.duration) : ''}</span>
      case 'type':
        return <span key={id} className="c-type">{typeLabel(req.resourceType)}</span>
      case 'mime':
        return <span key={id} className="c-mime">{req.response ? mimeLabel(req.response.mimeType) : ''}</span>
      case 'session':
        return (
          <span key={id} className="c-session">
            {identity && <span className="id-dot" style={{ background: identity.color }} />}
            {identity?.name}
          </span>
        )
      case 'when':
        return <span key={id} className="c-when">{formatClock(req.timestamp)}</span>
    }
  }
  return (
    <div
      className={`req-row ${statusClass(req)}${selected ? ' selected' : ''}${req.inScope ? '' : ' out-scope'}${req.tagColor ? ` tag-${req.tagColor}` : ''}`}
      style={{ gridTemplateColumns: template(cols) }}
      onMouseDown={(e) => e.button === 0 && onSelect(req.id)}
      onContextMenu={(e) => {
        e.preventDefault()
        onSelect(req.id)
        onContext(req.id, e.clientX, e.clientY)
      }}
      title={`${req.method} ${req.url}${req.note ? `\nNote: ${req.note}` : ''}`}
    >
      {cols.map((c) => cell(c.id))}
    </div>
  )
})

export function RequestList({
  requests,
  pageHost,
  identities,
  numbers,
  selectedId,
  onSelect,
  onContext,
  emptyText = 'No requests yet. Browse a target in the Browser (⌘B), or loosen the filters.'
}: {
  emptyText?: string
  requests: NetworkRequest[]
  identities?: Record<string, { color: string; name: string }>
  /** Capture number per request id (the "#" column). */
  numbers?: Map<string, number>
  /** Host of the active page; other hosts get their host shown inline. */
  pageHost: string | null
  selectedId: string | null
  onSelect: (id: string) => void
  onContext: (id: string, x: number, y: number) => void
}) {
  const scroller = useRef<HTMLDivElement>(null)
  const box = useRef<HTMLDivElement>(null)
  const following = useRef(true)
  const [width, setWidth] = useState(800)
  const [widths, setWidths] = useState(loadWidths)
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const ro = new ResizeObserver(() => setWidth(el.clientWidth))
    ro.observe(el)
    setWidth(el.clientWidth)
    return () => ro.disconnect()
  }, [])
  // Session only matters when the list mixes sessions; # only when numbers are known.
  const hidden = useMemo(() => {
    const h = new Set<ColId>()
    if (!identities) h.add('session')
    if (!numbers) h.add('num')
    return h
  }, [identities, numbers])
  const cols = useMemo(() => fitColumns(width, widths, hidden), [width, widths, hidden])
  const hasSite = cols.some((c) => c.id === 'site')

  const resize = (id: ColId, e: React.PointerEvent) => {
    e.preventDefault()
    e.stopPropagation()
    e.currentTarget.setPointerCapture(e.pointerId)
    const col = cols.find((c) => c.id === id)!
    const startX = e.clientX
    const startW = col.width
    const move = (ev: PointerEvent) => setWidths((w) => ({ ...w, [id]: Math.max(col.min, Math.round(startW + ev.clientX - startX)) }))
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
      window.removeEventListener('blur', up)
      setWidths((w) => {
        try {
          localStorage.setItem(WIDTHS_KEY, JSON.stringify(w))
        } catch {
          /* storage unavailable */
        }
        return w
      })
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
    window.addEventListener('blur', up)
  }

  const virtualizer = useVirtualizer({
    count: requests.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => ROW_H,
    overscan: 14
  })

  // Stick to the newest row while the user is at the bottom.
  useLayoutEffect(() => {
    if (following.current && requests.length) virtualizer.scrollToIndex(requests.length - 1, { align: 'end' })
  }, [requests.length, virtualizer])

  // Keep the selection visible when navigating with the keyboard.
  const selectedIndex = selectedId ? requests.findIndex((r) => r.id === selectedId) : -1
  useEffect(() => {
    if (selectedIndex >= 0 && !following.current) virtualizer.scrollToIndex(selectedIndex, { align: 'auto' })
  }, [selectedIndex, virtualizer])

  const onScroll = () => {
    const el = scroller.current
    if (el) following.current = el.scrollHeight - el.scrollTop - el.clientHeight < ROW_H * 2
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const next = Math.max(0, Math.min(requests.length - 1, (selectedIndex < 0 ? -1 : selectedIndex) + (e.key === 'ArrowDown' ? 1 : -1)))
    if (requests[next]) {
      following.current = false
      onSelect(requests[next].id)
    }
  }

  return (
    <div className="req-list" ref={box} tabIndex={0} onKeyDown={onKeyDown}>
      <div className="req-head" style={{ gridTemplateColumns: template(cols) }}>
        {cols.map((c) => (
          <span key={c.id} className={`c-${c.id}${c.align ? ' right' : ''}`}>
            {c.label}
            {c.id !== 'path' && (
              <span
                className="col-grip"
                onPointerDown={(e) => resize(c.id, e)}
                onDoubleClick={() => setWidths((w) => ({ ...w, [c.id]: COLUMNS.find((x) => x.id === c.id)!.width }))}
              />
            )}
          </span>
        ))}
      </div>
      <div className="req-scroll" ref={scroller} onScroll={onScroll}>
        {requests.length === 0 ? (
          <div className="panel-empty">{emptyText}</div>
        ) : (
          <div style={{ height: virtualizer.getTotalSize(), position: 'relative' }}>
            {virtualizer.getVirtualItems().map((v) => {
              const req = requests[v.index]
              return (
                <div key={req.id} style={{ position: 'absolute', top: 0, left: 0, right: 0, height: ROW_H, transform: `translateY(${v.start}px)` }}>
                  <Row req={req} cols={cols} num={numbers?.get(req.id)} selected={req.id === selectedId} showHost={!hasSite && req.host !== pageHost} identity={identities?.[req.sessionId]} onSelect={onSelect} onContext={onContext} />
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
