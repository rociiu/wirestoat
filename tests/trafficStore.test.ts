import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TrafficStore } from '../src/main/capture/trafficStore'
import { ByteLru } from '../src/main/util/lru'
import { makeRequest } from './helpers'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('TrafficStore', () => {
  it('coalesces bursts of updates into one UI batch and one DB batch', () => {
    const sent: string[][] = []
    const saved: string[][] = []
    const store = new TrafficStore({ send: (b) => sent.push(b.map((r) => r.id)), persist: (b) => saved.push(b.map((r) => r.id)) })
    const a = makeRequest()
    const b = makeRequest()
    for (let i = 0; i < 10; i++) store.upsert(a)
    store.upsert(b)
    expect(sent).toEqual([])
    vi.advanceTimersByTime(100)
    expect(sent).toEqual([[a.id, b.id]])
    expect(saved).toEqual([])
    vi.advanceTimersByTime(1000)
    expect(saved).toEqual([[a.id, b.id]])
  })
  it('clears by tab and rescopes', () => {
    const sent: number[] = []
    const store = new TrafficStore({ send: (b) => sent.push(b.length), persist: () => {} })
    const a = makeRequest({ tabId: 'a' })
    const b = makeRequest({ tabId: 'b' })
    store.upsert(a)
    store.upsert(b)
    store.flushNow()
    expect(store.clear('a')).toEqual([a.id])
    expect(store.size).toBe(1)
    store.rescope(() => true)
    vi.advanceTimersByTime(100)
    expect(store.get(b.id)!.inScope).toBe(true)
    expect(sent).toEqual([2, 1])
  })
  it('caps memory', () => {
    const store = new TrafficStore({ send: () => {}, persist: () => {}, maxInMemory: 3 })
    const reqs = Array.from({ length: 5 }, () => makeRequest())
    reqs.forEach((r) => store.upsert(r))
    expect(store.all().map((r) => r.id)).toEqual(reqs.slice(2).map((r) => r.id))
  })
})

describe('ByteLru', () => {
  it('evicts least recently used by bytes', () => {
    const c = new ByteLru<string>(10)
    c.set('a', 'A', 4)
    c.set('b', 'B', 4)
    c.get('a')
    c.set('c', 'C', 4)
    expect(c.has('b')).toBe(false)
    expect(c.has('a') && c.has('c')).toBe(true)
    c.set('huge', 'H', 100)
    expect(c.has('huge')).toBe(false)
    expect(c.size).toBe(8)
  })
})
