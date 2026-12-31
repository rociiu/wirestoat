import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TrafficStore } from '../src/main/capture/trafficStore'
import { AuthTracker, normalizeAuthOrigin } from '../src/main/capture/authTracker'
import { WsFrameStore } from '../src/main/capture/wsStore'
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
  it('caps memory, flushes dirty evicted items, and isolates persist failures', () => {
    const sent: string[][] = []
    const saved: string[][] = []
    const store = new TrafficStore({
      send: (b) => sent.push(b.map((r) => r.id)),
      persist: (b) => saved.push(b.map((r) => r.id)),
      maxInMemory: 3
    })
    const reqs = Array.from({ length: 5 }, () => makeRequest())
    reqs.forEach((r) => store.upsert(r))
    expect(store.all().map((r) => r.id)).toEqual(reqs.slice(2).map((r) => r.id))
    // Dirty items evicted before timer flush must still be flushed to UI and DB
    expect(sent.flat()).toEqual([reqs[0].id, reqs[1].id])
    expect(saved.flat()).toEqual([reqs[0].id, reqs[1].id])

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const faulty = new TrafficStore({
      send: () => {},
      persist: () => { throw new Error('disk full') }
    })
    faulty.upsert(makeRequest())
    expect(() => vi.advanceTimersByTime(1000)).not.toThrow()
    warn.mockRestore()
  })
})

describe('AuthTracker & WsFrameStore bounds', () => {
  it('normalizes wss:/ws: and default :443/:80 ports consistently in AuthTracker', () => {
    expect(normalizeAuthOrigin('wss://API.Example.com:443/socket')).toBe('https://api.example.com')
    expect(normalizeAuthOrigin('ws://api.example.com:80/ws')).toBe('http://api.example.com')
    const t = new AuthTracker(() => {})
    t.observe({
      sessionId: 's1',
      host: 'api.example.com',
      url: 'wss://api.example.com:443/stream',
      headers: [['Authorization', 'Bearer ws-tok']],
      timestamp: 100
    })
    expect(t.records('s1')).toEqual([{ host: 'https://api.example.com', headers: [['authorization', 'Bearer ws-tok']], updatedAt: 100 }])
    t.removeManual('s1', 'https://api.example.com:443/', 'Authorization')
    expect(t.records('s1')).toEqual([])
  })

  it('caps WsFrameStore connections and total bytes and returns shallow copies', () => {
    const store = new WsFrameStore({ send: () => {}, maxPerConnection: 2, maxConnections: 2, maxTotalBytes: 2048 })
    const mk = (requestId: string, seq: number, data: string) => ({
      requestId,
      seq,
      direction: 'received' as const,
      opcode: 1,
      data,
      size: data.length,
      truncated: false,
      timestamp: seq
    })
    store.add(mk('c1', 1, 'a'))
    store.add(mk('c1', 2, 'b'))
    store.add(mk('c1', 3, 'c'))
    const c1 = store.get('c1')
    expect(c1.map((f) => f.seq)).toEqual([2, 3])
    c1.push(mk('c1', 99, 'mutated'))
    expect(store.get('c1').map((f) => f.seq)).toEqual([2, 3])

    store.add(mk('c2', 1, 'd'))
    store.add(mk('c3', 1, 'e'))
    // Oldest connection c1 evicted past maxConnections = 2
    expect(store.get('c1')).toEqual([])
    expect(store.get('c2')).toHaveLength(1)
    expect(store.get('c3')).toHaveLength(1)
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
