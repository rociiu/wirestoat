import type { WsFrame } from '@shared/types'

export interface WsStoreOptions {
  send: (batch: WsFrame[]) => void
  persist?: (batch: WsFrame[]) => void
  flushMs?: number
  /** Oldest frames of a connection are dropped beyond this. */
  maxPerConnection?: number
}

/**
 * WebSocket messages, per connection, optionally persisted per project.
 * Frames reach the UI in coalesced batches like HTTP traffic.
 */
export class WsFrameStore {
  private frames = new Map<string, WsFrame[]>()
  private pending: WsFrame[] = []
  private timer: NodeJS.Timeout | null = null
  private flushMs: number
  private maxPerConnection: number

  constructor(private opts: WsStoreOptions) {
    this.flushMs = opts.flushMs ?? 100
    this.maxPerConnection = opts.maxPerConnection ?? 2000
  }

  reset(initial: WsFrame[]): void {
    this.clear()
    for (const frame of initial) {
      const list = this.frames.get(frame.requestId) ?? []
      list.push(frame)
      if (list.length > this.maxPerConnection) list.splice(0, list.length - this.maxPerConnection)
      this.frames.set(frame.requestId, list)
    }
  }

  add(frame: WsFrame): void {
    const list = this.frames.get(frame.requestId) ?? []
    list.push(frame)
    if (list.length > this.maxPerConnection) list.splice(0, list.length - this.maxPerConnection)
    this.frames.set(frame.requestId, list)
    this.pending.push(frame)
    this.timer ??= setTimeout(() => this.flushNow(), this.flushMs)
  }

  get(requestId: string): WsFrame[] {
    return this.frames.get(requestId) ?? []
  }

  /** Drop frames of connections for which `keep` returns false (all when omitted). */
  clear(keep?: (requestId: string) => boolean): void {
    for (const id of [...this.frames.keys()]) if (!keep?.(id)) this.frames.delete(id)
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
