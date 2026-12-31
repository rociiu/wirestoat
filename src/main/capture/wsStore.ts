import type { WsFrame } from '@shared/types'

export interface WsStoreOptions {
  send: (batch: WsFrame[]) => void
  persist?: (batch: WsFrame[]) => void
  flushMs?: number
  /** Oldest frames of a connection are dropped beyond this. */
  maxPerConnection?: number
  /** Maximum number of distinct WebSocket connections kept in memory. */
  maxConnections?: number
  /** Maximum total payload bytes buffered across all connections. */
  maxTotalBytes?: number
}

interface ConnectionFrames {
  items: WsFrame[]
  head: number
  bytes: number
}

function frameBytes(frame: WsFrame): number {
  return Math.max(64, Buffer.byteLength(frame.data ?? '', 'utf8'))
}

/**
 * WebSocket messages, per connection, optionally persisted per project.
 * Frames reach the UI in coalesced batches like HTTP traffic.
 */
export class WsFrameStore {
  private frames = new Map<string, ConnectionFrames>()
  private totalBytes = 0
  private pending: WsFrame[] = []
  private timer: NodeJS.Timeout | null = null
  private flushMs: number
  private maxPerConnection: number
  private maxConnections: number
  private maxTotalBytes: number

  constructor(private opts: WsStoreOptions) {
    this.flushMs = opts.flushMs ?? 100
    this.maxPerConnection = Math.max(1, opts.maxPerConnection ?? 2000)
    this.maxConnections = Math.max(1, opts.maxConnections ?? 500)
    this.maxTotalBytes = Math.max(1024, opts.maxTotalBytes ?? 50 * 1024 * 1024)
  }

  private pushToConnection(frame: WsFrame): void {
    const id = frame.requestId
    let entry = this.frames.get(id)
    if (entry) {
      // Refresh LRU order.
      this.frames.delete(id)
      this.frames.set(id, entry)
    } else {
      entry = { items: [], head: 0, bytes: 0 }
      this.frames.set(id, entry)
    }
    const sz = frameBytes(frame)
    entry.items.push(frame)
    entry.bytes += sz
    this.totalBytes += sz

    const count = entry.items.length - entry.head
    if (count > this.maxPerConnection) {
      const drop = count - this.maxPerConnection
      for (let i = 0; i < drop; i++) {
        const old = entry.items[entry.head++]
        const oldSz = frameBytes(old)
        entry.bytes = Math.max(0, entry.bytes - oldSz)
        this.totalBytes = Math.max(0, this.totalBytes - oldSz)
      }
      if (entry.head >= this.maxPerConnection) {
        entry.items = entry.items.slice(entry.head)
        entry.head = 0
      }
    }

    // Enforce global connection count and byte caps by evicting least-recently-active connections.
    while (this.frames.size > this.maxConnections || (this.totalBytes > this.maxTotalBytes && this.frames.size > 1)) {
      const oldestKey = this.frames.keys().next().value
      if (oldestKey === undefined || oldestKey === id) break
      const evicted = this.frames.get(oldestKey)
      this.frames.delete(oldestKey)
      if (evicted) this.totalBytes = Math.max(0, this.totalBytes - evicted.bytes)
    }
  }

  reset(initial: WsFrame[]): void {
    this.clear()
    for (const frame of initial) this.pushToConnection(frame)
  }

  add(frame: WsFrame): void {
    this.pushToConnection(frame)
    this.pending.push(frame)
    this.timer ??= setTimeout(() => this.flushNow(), this.flushMs)
  }

  get(requestId: string): WsFrame[] {
    const entry = this.frames.get(requestId)
    return entry ? entry.items.slice(entry.head) : []
  }

  /** Drop frames of connections for which `keep` returns false (all when omitted). */
  clear(keep?: (requestId: string) => boolean): void {
    for (const [id, entry] of [...this.frames.entries()]) {
      if (!keep?.(id)) {
        this.totalBytes = Math.max(0, this.totalBytes - entry.bytes)
        this.frames.delete(id)
      }
    }
    this.pending = keep ? this.pending.filter((f) => keep(f.requestId)) : []
    if (!this.pending.length && this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  flushNow(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    if (!this.pending.length) return
    const batch = this.pending
    this.pending = []
    this.opts.send(batch)
    try {
      this.opts.persist?.(batch)
    } catch {
      /* persistence failures must not drop live WS frames */
    }
  }
}
