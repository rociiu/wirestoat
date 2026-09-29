import { create } from 'zustand'
import type { NetworkRequest } from '@shared/types'

/**
 * Captured traffic lives in a mutable Map (thousands of entries, updated in
 * batches); `version` bumps on every change so selectors can re-derive.
 */
interface TrafficState {
  map: Map<string, NetworkRequest>
  /** Insertion order (chronological by first sight). */
  order: string[]
  version: number
  upsert(batch: NetworkRequest[]): void
  reset(all: NetworkRequest[]): void
  clear(tabId?: string): void
}

export const useTraffic = create<TrafficState>((set, get) => ({
  map: new Map(),
  order: [],
  version: 0,
  upsert: (batch) => {
    const { map, order } = get()
    for (const r of batch) {
      if (!map.has(r.id)) order.push(r.id)
      map.set(r.id, r)
    }
    set({ version: get().version + 1 })
  },
  reset: (all) => {
    const map = new Map<string, NetworkRequest>()
    const order: string[] = []
    for (const r of all) {
      map.set(r.id, r)
      order.push(r.id)
    }
    set({ map, order, version: get().version + 1 })
  },
  clear: (tabId) => {
    const { map, order } = get()
    if (!tabId) return get().reset([])
    const keep = order.filter((id) => map.get(id)?.tabId !== tabId)
    for (const id of order) if (!keep.includes(id)) map.delete(id)
    set({ order: keep, version: get().version + 1 })
  }
}))
