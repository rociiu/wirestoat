import { memo, useEffect, useLayoutEffect, useRef } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import type { NetworkRequest } from '@shared/types'
import { formatBytes, formatClock, formatDuration, mimeLabel } from '@shared/format'
import { methodClass, responseSize, statusClass, statusText, typeLabel } from '@/lib/requests'

const ROW_H = 24

const Row = memo(function Row({
  req,
  selected,
  showHost,
  identity,
  onSelect,
  onContext
}: {
  req: NetworkRequest
  selected: boolean
  showHost: boolean
  /** Identity colour + name; only set when traffic from several identities is listed. */
  identity?: { color: string; name: string }
  onSelect: (id: string) => void
  onContext: (id: string, x: number, y: number) => void
}) {
  return (
    <div
      className={`req-row ${statusClass(req)}${selected ? ' selected' : ''}${req.inScope ? '' : ' out-scope'}`}
      onMouseDown={(e) => e.button === 0 && onSelect(req.id)}
      onContextMenu={(e) => {
        e.preventDefault()
        onSelect(req.id)
        onContext(req.id, e.clientX, e.clientY)
      }}
      title={`${req.method} ${req.url}`}
    >
      <span className={`c-method ${methodClass(req.method)}`}>{req.method}</span>
      <span className="c-path">
        {identity && <span className="id-dot" style={{ background: identity.color }} title={`Identity: ${identity.name}`} />}
        <span className="p">{req.path}</span>
        {req.query && <span className="q">?{req.query}</span>}
        {showHost && <span className="h">{req.host}</span>}
      </span>
      <span className="c-status">{statusText(req)}</span>
      <span className="c-type">{typeLabel(req.resourceType)}</span>
      <span className="c-mime">{req.response ? mimeLabel(req.response.mimeType) : ''}</span>
      <span className="c-size">{req.finished ? formatBytes(responseSize(req)) : ''}</span>
      <span className="c-time">{req.finished ? formatDuration(req.duration) : ''}</span>
      <span className="c-when">{formatClock(req.timestamp)}</span>
    </div>
  )
})

export function RequestList({
  requests,
  pageHost,
  identities,
  selectedId,
  onSelect,
  onContext,
  emptyText = 'No requests yet. Browse a target in the Browser (⌘B), or loosen the filters.'
}: {
  emptyText?: string
  requests: NetworkRequest[]
  identities?: Record<string, { color: string; name: string }>
  /** Host of the active page; other hosts get their host shown inline. */
  pageHost: string | null
  selectedId: string | null
  onSelect: (id: string) => void
  onContext: (id: string, x: number, y: number) => void
}) {
  const scroller = useRef<HTMLDivElement>(null)
  const following = useRef(true)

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
    <div className="req-list" tabIndex={0} onKeyDown={onKeyDown}>
      <div className="req-head">
        <span className="c-method">Method</span>
        <span className="c-path">Path</span>
        <span className="c-status">Status</span>
        <span className="c-type">Type</span>
        <span className="c-mime">MIME</span>
        <span className="c-size">Size</span>
        <span className="c-time">Time</span>
        <span className="c-when">Started</span>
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
                  <Row req={req} selected={req.id === selectedId} showHost={req.host !== pageHost} identity={identities?.[req.sessionId]} onSelect={onSelect} onContext={onContext} />
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
