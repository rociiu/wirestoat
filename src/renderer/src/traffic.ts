import { create } from 'zustand'
import type { NetworkRequest } from '@shared/types'
import { siteOf } from '@shared/sites'
import { useWs } from './wsStore'

/**
 * Captured traffic lives in a mutable Map (thousands of entries, updated in
 * batches); `version` bumps on every change so selectors can re-derive, while
 * `siteCounts` / `sitesVersion` maintain O(1) site indexes for global chrome.
 */
interface TrafficState {
  map: Map<string, NetworkRequest>
  /** Insertion order (chronological by first sight). */
  order: string[]
  /** Incremental count of requests per site (`host[:port]`). */
  siteCounts: Map<string, number>
  /** Bumps only when the set of distinct sites changes (not on every traffic batch). */
  sitesVersion: number
  version: number
  upsert(batch: NetworkRequest[]): void
  reset(all: NetworkRequest[]): void
  clear(tabId?: string): void
}

function decSite(siteCounts: Map<string, number>, url: string): boolean {
  const host = siteOf(url)
  if (!host) return false
  const n = (siteCounts.get(host) ?? 0) - 1
  if (n <= 0) {
    siteCounts.delete(host)
    return true
  }
  siteCounts.set(host, n)
  return false
}

function incSite(siteCounts: Map<string, number>, url: string): boolean {
  const host = siteOf(url)
  if (!host) return false
  const prev = siteCounts.get(host) ?? 0
  siteCounts.set(host, prev + 1)
  return prev === 0
}

export const useTraffic = create<TrafficState>((set, get) => ({
  map: new Map(),
  order: [],
  siteCounts: new Map(),
  sitesVersion: 0,
  version: 0,
  upsert: (batch) => {
    const { map, order, siteCounts } = get()
    let sitesChanged = false
    for (const r of batch) {
      const prev = map.get(r.id)
      if (!prev) {
        order.push(r.id)
        if (incSite(siteCounts, r.url)) sitesChanged = true
      } else if (prev.url !== r.url) {
        if (decSite(siteCounts, prev.url)) sitesChanged = true
        if (incSite(siteCounts, r.url)) sitesChanged = true
      }
      map.set(r.id, r)
    }
    if (order.length > 20_000) {
      for (const id of order.splice(0, order.length - 20_000)) {
        const old = map.get(id)
        if (old && decSite(siteCounts, old.url)) sitesChanged = true
        map.delete(id)
      }
      useWs.getState().retain((rid) => map.has(rid))
    }
    set((s) => ({
      version: s.version + 1,
      ...(sitesChanged ? { sitesVersion: s.sitesVersion + 1 } : {})
    }))
  },
  reset: (all) => {
    const map = new Map<string, NetworkRequest>()
    const order: string[] = []
    const siteCounts = new Map<string, number>()
    for (const r of all) {
      if (!map.has(r.id)) {
        order.push(r.id)
        incSite(siteCounts, r.url)
      }
      map.set(r.id, r)
    }
    set((s) => ({ map, order, siteCounts, sitesVersion: s.sitesVersion + 1, version: s.version + 1 }))
  },
  clear: (tabId) => {
    const { map, order, siteCounts } = get()
    if (!tabId) return get().reset([])
    let sitesChanged = false
    const keep = order.filter((id) => {
      const r = map.get(id)
      if (!r || r.tabId !== tabId) return true
      if (decSite(siteCounts, r.url)) sitesChanged = true
      map.delete(id)
      return false
    })
    set((s) => ({
      order: keep,
      version: s.version + 1,
      ...(sitesChanged ? { sitesVersion: s.sitesVersion + 1 } : {})
    }))
  }
}))
