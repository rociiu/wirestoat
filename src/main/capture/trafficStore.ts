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
    if (this.uiTimer) clearTimeout(this.uiTimer)
    if (this.dbTimer) clearTimeout(this.dbTimer)
    this.uiTimer = null
    this.dbTimer = null
    this.uiDirty.clear()
    this.dbDirty.clear()
    this.map.clear()
    this.cleared.clear()
    for (const r of reqs) this.map.set(r.id, r)
  }

  upsert(req: NetworkRequest): void {
    if (this.cleared.has(req.id)) return
    const prev = this.map.get(req.id)
    let next = req
    if (prev) {
      const keepColor = req.tagColor === undefined && prev.tagColor !== undefined
      const keepNote = req.note === undefined && prev.note !== undefined
      if (keepColor || keepNote) {
        next = {
          ...req,
          ...(keepColor ? { tagColor: prev.tagColor } : {}),
          ...(keepNote ? { note: prev.note } : {})
        }
      }
    }
    this.map.set(next.id, next)
    this.uiDirty.add(next.id)
    this.dbDirty.add(next.id)
    this.schedule()
    if (this.map.size > this.opts.maxInMemory) {
      const drop = this.map.size - this.opts.maxInMemory
      const evictedUi: NetworkRequest[] = []
      const evictedDb: NetworkRequest[] = []
      let i = 0
      for (const [id, r] of this.map) {
        if (i++ >= drop) break
        if (this.uiDirty.delete(id)) evictedUi.push(r)
        if (this.dbDirty.delete(id)) evictedDb.push(r)
        this.map.delete(id)
      }
      if (evictedUi.length) {
        try {
          this.opts.send(evictedUi)
        } catch {
          /* UI flush failures must not break capture */
        }
      }
      if (evictedDb.length) {
        try {
          this.opts.persist(evictedDb)
        } catch {
          /* DB persist failures must not crash eviction */
        }
      }
    }
  }

  /** Explicitly update or clear a request's highlight color tag / inline note without being overwritten by live updates. */
  annotate(id: string, patch: { color?: NetworkRequest['tagColor'] | null; note?: string }): NetworkRequest | null {
    const existing = this.map.get(id)
    if (!existing) return null
    const updated: NetworkRequest = { ...existing }
    if (patch.color !== undefined) {
      if (patch.color) updated.tagColor = patch.color
      else delete updated.tagColor
    }
    if (patch.note !== undefined) {
      const trimmed = patch.note.trim().slice(0, 1000)
      if (trimmed) updated.note = trimmed
      else delete updated.note
    }
    this.map.set(id, updated)
    this.uiDirty.add(id)
    this.dbDirty.add(id)
    this.schedule()
    return updated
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
    if (batch.length) {
      try {
        this.opts.send(batch)
      } catch {
        /* ignore UI send errors during shutdown */
      }
    }
  }

  private flushDb(): void {
    this.dbTimer = null
    const batch = this.take(this.dbDirty)
    if (batch.length) {
      try {
        this.opts.persist(batch)
      } catch (e) {
        console.warn('[traffic] persist failed:', e instanceof Error ? e.message : e)
      }
    }
  }

  /** Flush both queues immediately (project switch / quit). */
  flushNow(): void {
    if (this.uiTimer) clearTimeout(this.uiTimer)
    if (this.dbTimer) clearTimeout(this.dbTimer)
    this.flushUi()
    this.flushDb()
  }
}
