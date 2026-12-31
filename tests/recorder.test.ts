import { beforeEach, describe, expect, it } from 'vitest'
import { NetworkRecorder, flattenInitiator } from '../src/main/capture/recorder'
import type { NetworkRequest } from '@shared/types'

let seq = 0
let updates: NetworkRequest[]
let rec: NetworkRecorder

beforeEach(() => {
  seq = 0
  updates = []
  rec = new NetworkRecorder({
    tabId: 'tab1',
    sessionId: 'sess1',
    newId: () => `id${++seq}`,
    isInScope: (u) => u.includes('example.com'),
    onUpdate: (r) => updates.push(structuredClone(r))
  })
})

const willBeSent = (id: string, url: string, extra: Record<string, unknown> = {}) => ({
  requestId: id,
  timestamp: 100,
  wallTime: 1_700_000_000,
  type: 'XHR',
  initiator: { type: 'script', stack: { callFrames: [{ functionName: 'add', url: 'https://example.com/cart.js', lineNumber: 83, columnNumber: 4 }] } },
  request: { url, method: 'POST', headers: { 'Content-Type': 'application/json' }, postData: '{"a":1}', hasPostData: true },
  ...extra
})

describe('NetworkRecorder', () => {
  it('records a full request lifecycle', () => {
    rec.handle('Network.requestWillBeSent', willBeSent('1', 'https://example.com/api/cart?x=1'))
    rec.handle('Network.responseReceived', {
      requestId: '1', type: 'Fetch',
      response: { status: 200, statusText: 'OK', headers: { 'content-type': 'application/json' }, mimeType: 'application/json', protocol: 'h2', remoteIPAddress: '1.2.3.4', remotePort: 443,
        timing: { requestTime: 100.01, dnsStart: 1, dnsEnd: 3, connectStart: 3, connectEnd: 13, sslStart: 5, sslEnd: 13, sendStart: 14, sendEnd: 15, receiveHeadersEnd: 45 } }
    })
    rec.handle('Network.dataReceived', { requestId: '1', dataLength: 300, encodedDataLength: 120 })
    rec.handle('Network.loadingFinished', { requestId: '1', timestamp: 100.06, encodedDataLength: 120 })
    const r = [...rec.records.values()][0]
    expect(r).toMatchObject({
      id: 'id1', tabId: 'tab1', sessionId: 'sess1', method: 'POST', host: 'example.com', path: '/api/cart', query: 'x=1',
      resourceType: 'Fetch', finished: true, inScope: true, postData: '{"a":1}'
    })
    expect(r.duration).toBeCloseTo(60, 3)
    expect(r.response).toMatchObject({ status: 200, protocol: 'h2', size: 120, bodySize: 300, mimeType: 'application/json' })
    expect(r.response!.timing).toMatchObject({ dnsMs: 2, sslMs: 8, connectMs: 2, sendMs: 1, waitMs: 30 })
    expect(r.initiator.stack![0]).toMatchObject({ functionName: 'add', lineNumber: 84 })
  })

  it('skips non-http schemes', () => {
    rec.handle('Network.requestWillBeSent', willBeSent('1', 'data:text/plain,hi'))
    rec.handle('Network.requestWillBeSent', willBeSent('2', 'chrome-extension://x/y.js'))
    expect(rec.records.size).toBe(0)
  })

  it('merges ExtraInfo events regardless of ordering', () => {
    rec.handle('Network.requestWillBeSentExtraInfo', { requestId: '1', headers: { Cookie: 'sid=1', ':authority': 'example.com' } })
    rec.handle('Network.requestWillBeSent', willBeSent('1', 'https://example.com/a'))
    rec.handle('Network.responseReceivedExtraInfo', { requestId: '1', headers: { 'set-cookie': 'a=1\nb=2' } })
    rec.handle('Network.responseReceived', { requestId: '1', response: { status: 200, headers: { 'set-cookie': 'a=1' }, mimeType: 'text/html' } })
    const r = [...rec.records.values()][0]
    expect(r.headers).toEqual([['Cookie', 'sid=1']])
    expect(r.response!.headers).toEqual([['set-cookie', 'a=1'], ['set-cookie', 'b=2']])
    // and the other way round
    rec.handle('Network.requestWillBeSent', willBeSent('2', 'https://example.com/b'))
    rec.handle('Network.responseReceived', { requestId: '2', response: { status: 200, headers: {} } })
    rec.handle('Network.responseReceivedExtraInfo', { requestId: '2', headers: { 'set-cookie': 'z=9' } })
    expect([...rec.records.values()][1].response!.headers).toEqual([['set-cookie', 'z=9']])
  })

  it('keeps concurrent requests separate', () => {
    for (const id of ['a', 'b', 'c']) rec.handle('Network.requestWillBeSent', willBeSent(id, `https://example.com/${id}`))
    rec.handle('Network.responseReceived', { requestId: 'b', response: { status: 404, mimeType: 'text/plain', headers: {} } })
    rec.handle('Network.responseReceived', { requestId: 'a', response: { status: 200, mimeType: 'text/plain', headers: {} } })
    const byPath = Object.fromEntries([...rec.records.values()].map((r) => [r.path, r.response?.status]))
    expect(byPath).toEqual({ '/a': 200, '/b': 404, '/c': undefined })
  })

  it('splits redirects into linked records', () => {
    rec.handle('Network.requestWillBeSent', willBeSent('1', 'http://example.com/old', { type: 'Document' }))
    rec.handle('Network.requestWillBeSent', {
      ...willBeSent('1', 'https://example.com/new', { type: 'Document', timestamp: 100.02 }),
      redirectResponse: { status: 301, statusText: 'Moved', headers: { location: 'https://example.com/new' }, mimeType: '' }
    })
    const [a, b] = [...rec.records.values()]
    expect(a.response!.status).toBe(301)
    expect(a.finished).toBe(true)
    expect(b.redirectedFrom).toBe(a.id)
    expect(b.url).toBe('https://example.com/new')
    rec.handle('Network.loadingFinished', { requestId: '1', timestamp: 100.1, encodedDataLength: 5 })
    expect(b.finished).toBe(true)
    expect(a.id).not.toBe(b.id)
  })

  it('records failures and websockets', () => {
    rec.handle('Network.requestWillBeSent', willBeSent('1', 'https://example.com/x'))
    rec.handle('Network.loadingFailed', { requestId: '1', timestamp: 100.5, errorText: 'net::ERR_CONNECTION_REFUSED' })
    expect([...rec.records.values()][0]).toMatchObject({ failed: 'net::ERR_CONNECTION_REFUSED', finished: true })
    rec.handle('Network.webSocketCreated', { requestId: 'ws', url: 'wss://example.com/socket', initiator: { type: 'script' } })
    rec.handle('Network.webSocketHandshakeResponseReceived', { requestId: 'ws', response: { status: 101, headers: { upgrade: 'websocket' } } })
    const ws = [...rec.records.values()][1]
    expect(ws).toMatchObject({ resourceType: 'WebSocket', scheme: 'wss' })
    expect(ws.response!.status).toBe(101)
  })

  it('rescopes existing records', () => {
    rec.handle('Network.requestWillBeSent', willBeSent('1', 'https://example.com/x'))
    const changed = rec.rescope(() => false)
    expect(changed).toHaveLength(1)
    expect([...rec.records.values()][0].inScope).toBe(false)
  })

  it('flattens async stacks and maps initiator request ids', () => {
    const i = flattenInitiator(
      { type: 'script', requestId: 'X', stack: { callFrames: [{ functionName: '', url: 'a.js', lineNumber: 0, columnNumber: 0 }], parent: { description: 'Promise.then', callFrames: [{ functionName: 'go', url: 'b.js', lineNumber: 9, columnNumber: 1 }] } } },
      (id) => (id === 'X' ? 'internal' : undefined)
    )
    expect(i.requestId).toBe('internal')
    expect(i.stack).toEqual([
      { functionName: '(anonymous)', url: 'a.js', lineNumber: 1, columnNumber: 1 },
      { functionName: 'go', url: 'b.js', lineNumber: 10, columnNumber: 2, asyncDescription: 'Promise.then' }
    ])
  })

  it('attaches DOM context from the correlator to script-initiated requests', () => {
    const r2 = new NetworkRecorder({
      tabId: 't', sessionId: 's', newId: () => 'x', isInScope: () => false, onUpdate: () => {},
      correlate: () => ({ eventType: 'click', selector: '#add-to-cart', tag: 'button', deltaMs: 12 })
    })
    r2.handle('Network.requestWillBeSent', willBeSent('1', 'https://example.com/api/cart'))
    expect([...r2.records.values()][0].initiator.dom?.selector).toBe('#add-to-cart')
  })

  it('updates request and response headers on 401 auth retries and 103 Early Hints', () => {
    // 401 retry on same requestId
    rec.handle('Network.requestWillBeSent', willBeSent('auth1', 'https://example.com/protected'))
    rec.handle('Network.requestWillBeSentExtraInfo', { requestId: 'auth1', headers: { Accept: '*/*' } })
    rec.handle('Network.responseReceivedExtraInfo', { requestId: 'auth1', statusCode: 401, headers: { 'www-authenticate': 'Basic realm="x"' } })
    rec.handle('Network.requestWillBeSentExtraInfo', { requestId: 'auth1', headers: { Authorization: 'Basic dXNlcjpwYXNz' } })
    rec.handle('Network.responseReceivedExtraInfo', { requestId: 'auth1', statusCode: 200, headers: { 'set-cookie': 'sid=ok' } })
    rec.handle('Network.responseReceived', { requestId: 'auth1', response: { status: 200, headers: {}, mimeType: 'application/json' } })
    const rAuth = [...rec.records.values()][0]
    expect(rAuth.headers).toEqual([['Authorization', 'Basic dXNlcjpwYXNz']])
    expect(rAuth.response!.headers).toEqual([['set-cookie', 'sid=ok']])

    // 103 Early Hints followed by 200
    rec.handle('Network.requestWillBeSent', willBeSent('eh1', 'https://example.com/page'))
    rec.handle('Network.responseReceivedExtraInfo', { requestId: 'eh1', statusCode: 103, headers: { link: '</app.css>; rel=preload' } })
    rec.handle('Network.responseReceivedExtraInfo', { requestId: 'eh1', statusCode: 200, headers: { 'content-type': 'text/html', 'x-final': 'yes' } })
    rec.handle('Network.responseReceived', { requestId: 'eh1', response: { status: 200, headers: {}, mimeType: 'text/html' } })
    const rHints = [...rec.records.values()][1]
    expect(rHints.response!.headers).toEqual([['content-type', 'text/html'], ['x-final', 'yes']])
  })

  it('preserves early Hop-2 responseExtra when Hop-1 already has responseExtra, handles requestId reuse, non-http redirects, and requestServedFromCache', () => {
    // 1. Early Hop-2 responseExtra preserved when Hop-1 already has responseExtra
    rec.handle('Network.requestWillBeSent', willBeSent('redir1', 'https://example.com/a'))
    rec.handle('Network.requestWillBeSentExtraInfo', { requestId: 'redir1', headers: { Cookie: 'a=1' } })
    rec.handle('Network.responseReceivedExtraInfo', { requestId: 'redir1', statusCode: 302, headers: { location: 'https://example.com/b' } })
    // Hop-2 extras arrive before Hop-2 requestWillBeSent
    rec.handle('Network.requestWillBeSentExtraInfo', { requestId: 'redir1', headers: { Cookie: 'b=2' } })
    rec.handle('Network.responseReceivedExtraInfo', { requestId: 'redir1', statusCode: 200, headers: { 'x-hop2': 'kept' } })
    rec.handle('Network.requestWillBeSent', {
      ...willBeSent('redir1', 'https://example.com/b', { timestamp: 101 }),
      redirectResponse: { status: 302, statusText: 'Found', headers: { location: 'https://example.com/b' }, mimeType: '' }
    })
    rec.handle('Network.responseReceived', { requestId: 'redir1', response: { status: 200, headers: {}, mimeType: 'text/plain' } })
    const [hop1, hop2] = [...rec.records.values()]
    expect(hop1.response!.headers).toEqual([['location', 'https://example.com/b']])
    expect(hop2.headers).toEqual([['Cookie', 'b=2']])
    expect(hop2.response!.headers).toEqual([['x-hop2', 'kept']])

    // 2. Non-redirect requestId reuse replaces the chain instead of attaching ExtraInfo to stale hops
    rec.handle('Network.requestWillBeSent', willBeSent('reuse', 'https://example.com/first'))
    rec.handle('Network.requestWillBeSent', willBeSent('reuse', 'https://example.com/second'))
    rec.handle('Network.requestWillBeSentExtraInfo', { requestId: 'reuse', headers: { Authorization: 'Bearer second' } })
    const reuseRecs = [...rec.records.values()].filter((r) => r.cdpId === 'reuse')
    expect(reuseRecs[0].headers).not.toContainEqual(['Authorization', 'Bearer second'])
    expect(reuseRecs[1].headers).toEqual([['Authorization', 'Bearer second']])

    // 3. Redirect to non-captured scheme still finalizes Hop 1
    rec.handle('Network.requestWillBeSent', willBeSent('nonhttp', 'https://example.com/to-data'))
    rec.handle('Network.requestWillBeSent', {
      ...willBeSent('nonhttp', 'data:text/plain,hello', { timestamp: 102 }),
      redirectResponse: { status: 302, statusText: 'Found', headers: { location: 'data:text/plain,hello' }, mimeType: '' }
    })
    const nonHttpHop = [...rec.records.values()].find((r) => r.cdpId === 'nonhttp')!
    expect(nonHttpHop.finished).toBe(true)
    expect(nonHttpHop.response?.status).toBe(302)

    // 4. requestServedFromCache arriving before responseReceived sets fromCache = true
    rec.handle('Network.requestWillBeSent', willBeSent('cached', 'https://example.com/app.js'))
    rec.handle('Network.requestServedFromCache', { requestId: 'cached' })
    rec.handle('Network.responseReceived', { requestId: 'cached', response: { status: 200, headers: {}, mimeType: 'application/javascript' } })
    const cachedRec = [...rec.records.values()].find((r) => r.cdpId === 'cached')!
    expect(cachedRec.response?.fromCache).toBe(true)
  })
})

describe('NetworkRecorder memory bounds', () => {
  it('prunes the oldest records past the cap', () => {
    const r = new NetworkRecorder({ tabId: 't', sessionId: 's', newId: () => `id${++seq}`, isInScope: () => false, onUpdate: () => {} })
    for (let i = 0; i < 10_050; i++) r.handle('Network.requestWillBeSent', willBeSent(`n${i}`, `https://example.com/${i}`))
    expect(r.records.size).toBeLessThan(10_050)
    expect(r.records.size).toBeGreaterThan(9_000)
    expect(r.cdpToInternal('n0')).toBeUndefined()
    expect(r.cdpToInternal('n10049')).toBeDefined()
  })
})
