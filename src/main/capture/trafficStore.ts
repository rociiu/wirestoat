import type { NetworkRequest } from '@shared/types'

export interface TrafficStoreOptions {
  /** Deliver a coalesced batch of changed requests to the UI. */
  send: (batch: NetworkRequest[]) => void
  /** Persist changed requests (metadata only). */
  persist: (batch: NetworkRequest[]) => void
  flushMs?: number
  persistMs?: number
  /** In-memory cap; oldest requests fall out (the DB keeps its own, larger, history). */
  maxInMemory?: number
}

/**
 * Authoritative in-memory list of captured requests for the open project.
 * Updates are coalesced: a request that changes 10 times in 100 ms is sent to
 * the UI once. Persistence runs on its own, slower timer so bursts of traffic
 * never block on the database.
 */
export class TrafficStore {
  private map = new Map<string, NetworkRequest>()
  private cleared = new Set<string>()
  private uiDirty = new Set<string>()
  private dbDirty = new Set<string>()
  private uiTimer: NodeJS.Timeout | null = null
  private dbTimer: NodeJS.Timeout | null = null
  private opts: Required<TrafficStoreOptions>

  constructor(opts: TrafficStoreOptions) {
    this.opts = { flushMs: 100, persistMs: 1000, maxInMemory: 20_000, ...opts }
  }

  get size(): number {
    return this.map.size
  }

  get(id: string): NetworkRequest | undefined {
    return this.map.get(id)
  }

  all(): NetworkRequest[] {
    return [...this.map.values()]
  }

  /** Replace contents (project switch). Does not notify or persist. */
  reset(reqs: NetworkRequest[]): void {
    this.flushNow()
    this.map.clear()
    this.cleared.clear()
    for (const r of reqs) this.map.set(r.id, r)
  }

  upsert(req: NetworkRequest): void {
    if (this.cleared.has(req.id)) return
    this.map.set(req.id, req)
    this.uiDirty.add(req.id)
    this.dbDirty.add(req.id)
    this.schedule()
    if (this.map.size > this.opts.maxInMemory) {
      const drop = this.map.size - this.opts.maxInMemory
      let i = 0
      for (const id of this.map.keys()) {
        if (i++ >= drop) break
        this.map.delete(id)
      }
    }
  }

  /** Remove requests (all, or those of one tab). Returns the removed ids. */
  clear(tabId?: string): string[] {
    const removed: string[] = []
    for (const [id, r] of this.map) {
      if (!tabId || r.tabId === tabId) {
        this.map.delete(id)
        this.cleared.add(id)
        this.uiDirty.delete(id)
        this.dbDirty.delete(id)
        removed.push(id)
      }
    }
    while (this.cleared.size > this.opts.maxInMemory) this.cleared.delete(this.cleared.values().next().value!)
    return removed
  }

  /** Recompute scope for everything and queue changed records. */
  rescope(isInScope: (url: string) => boolean): void {
    for (const r of this.map.values()) {
      const next = isInScope(r.url)
      if (next !== r.inScope) {
        r.inScope = next
        this.uiDirty.add(r.id)
        this.dbDirty.add(r.id)
      }
    }
    this.schedule()
  }

  private schedule(): void {
    if (!this.uiTimer) this.uiTimer = setTimeout(() => this.flushUi(), this.opts.flushMs)
    if (!this.dbTimer) this.dbTimer = setTimeout(() => this.flushDb(), this.opts.persistMs)
  }

  private take(set: Set<string>): NetworkRequest[] {
    const out: NetworkRequest[] = []
    for (const id of set) {
      const r = this.map.get(id)
      if (r) out.push(r)
    }
    set.clear()
    return out
  }

  private flushUi(): void {
    this.uiTimer = null
    const batch = this.take(this.uiDirty)
    if (batch.length) this.opts.send(batch)
  }

  private flushDb(): void {
    this.dbTimer = null
    const batch = this.take(this.dbDirty)
    if (batch.length) this.opts.persist(batch)
  }

  /** Flush both queues immediately (project switch / quit). */
  flushNow(): void {
    if (this.uiTimer) clearTimeout(this.uiTimer)
    if (this.dbTimer) clearTimeout(this.dbTimer)
    this.flushUi()
    this.flushDb()
  }
}
