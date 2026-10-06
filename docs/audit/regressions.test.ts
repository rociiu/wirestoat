import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { describe, expect, it, vi } from 'vitest'
import { pickSeenHeaders, applyCredentials, identityMatrix } from '../../src/shared/identity'
import { parseRawRequest } from '../../src/shared/http'
import { sendRequest } from '../../src/main/replay/httpClient'
import { TracebitDb } from '../../src/main/db/database'
import { makeRequest } from '../../tests/helpers'
import { NetworkRecorder } from '../../src/main/capture/recorder'
import { TrafficStore } from '../../src/main/capture/trafficStore'
import { Controller } from '../../src/main/controller'
import type { ReplayAttempt, ReplayRequestSnapshot } from '../../src/shared/types'

vi.mock('electron', () => ({
  session: {}, dialog: {}, BaseWindow: class {}, BrowserWindow: class {},
  WebContentsView: class {}, Menu: {}, clipboard: {}
}))

const request = (): ReplayRequestSnapshot => ({ method: 'GET', url: 'https://example.com/', headers: [], body: '' })
// Isolate controller orchestration from Electron. These are unit reproductions,
// not a claim that native browser behavior was exercised.
const controller = (): any => Object.assign(Object.create(Controller.prototype), { forwarding: new Set(), replaySends: new Set() })

describe('Audit: expected behavior currently violated', () => {
  it('A01: does not share credentials between unrelated co.uk domains', () => {
    expect(pickSeenHeaders([{ host: 'victim.co.uk', headers: [['Authorization', 'secret']], updatedAt: 1 }], 'other.co.uk')).toBeUndefined()
  })

  it('A02: sends repeated request headers without dropping the first value', async () => {
    let received: string[] = []
    const server = http.createServer((req, res) => {
      received = req.rawHeaders.filter((_, i) => i > 0 && req.rawHeaders[i - 1].toLowerCase() === 'x-audit')
      res.end('ok')
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      await sendRequest({ ...request(), url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, headers: [['X-Audit', 'one'], ['X-Audit', 'two']] })
      expect(received.join(', ')).toBe('one, two')
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it('A03: preserves CRLF bytes in a raw request body', () => {
    const body = '--boundary\r\nContent-Disposition: form-data; name="x"\r\n\r\nvalue\r\n--boundary--\r\n'
    expect(parseRawRequest(`POST / HTTP/1.1\r\nHost: example.com\r\n\r\n${body}`, request().url).body).toBe(body)
  })

  it('A04: does not silently shorten a saved request body', () => {
    const db = new TracebitDb(':memory:')
    try {
      const project = db.createProject('audit')
      const body = 'x'.repeat(40 * 1024)
      db.saveRequests(project.id, [makeRequest({ method: 'POST', postData: body, hasPostData: true })])
      expect(db.listRequests(project.id)[0].postData?.length).toBe(body.length)
    } finally { db.close() }
  })

  it('A05: never calls truncated responses conclusively the same', () => {
    const attempt = (n: number, size: number): ReplayAttempt => ({
      id: `a${n}`, replayId: 'r', number: n, request: request(), sentAt: 0, durationMs: 0,
      response: { status: 200, statusText: 'OK', httpVersion: 'HTTP/1.1', headers: [], body: 'shared prefix', size, truncated: true, mimeType: 'text/plain' }
    })
    expect(identityMatrix([attempt(1, 300000), attempt(2, 400000)])[1].verdict).not.toBe('same')
  })

  it('A06: no-credentials removes URL userinfo as well as auth headers', () => {
    const result = applyCredentials({ ...request(), url: 'https://alice:secret@example.com/' }, null).request
    expect(new URL(result.url).username).toBe('')
  })

  it('A07: forwarding a held request applies live header rules', async () => {
    const c = controller()
    const resume = vi.fn().mockResolvedValue(undefined)
    c.paused = new Map([['held', { item: { tabId: 't', request: request() }, cdpId: 'cdp' }]])
    c.captures = new Map([['t', { continuePaused: resume }]])
    c.broadcastIntercept = vi.fn()
    c.rules = () => [{ id: 'rule', name: 'live', enabled: true, live: true, match: { host: '', pathContains: '', methods: [] }, actions: [{ type: 'setHeader', name: 'X-Audit', value: 'yes' }] }]
    await c.forwardIntercepted('held')
    expect(resume.mock.calls[0][2]?.headers).toEqual([{ name: 'X-Audit', value: 'yes' }])
  })

  it('A08: a rejected intercept edit stays queued for correction', async () => {
    const c = controller()
    c.paused = new Map([['held', { item: { tabId: 't', request: request() }, cdpId: 'cdp' }]])
    await expect(c.forwardIntercepted('held', { ...request(), url: 'file:///tmp/example' })).rejects.toThrow()
    expect(c.paused.has('held')).toBe(true)
  })

  it('A09: Intruder history stays in its originating project when switched mid-run', async () => {
    const c = controller()
    let firstResult!: () => void
    const observed = new Promise<void>((resolve) => { firstResult = resolve })
    const save = vi.fn()
    c.workspace = { project: { id: 'A' }, scope: [{ id: 's', pattern: 'example.com', enabled: true, kind: 'include' }] }
    c.intruderRun = { id: 'run', cancel: false, abort: new AbortController() }
    c.env = () => []
    c.rules = () => []
    c.engine = { send: async () => ({ durationMs: 1 }) }
    c.send = (_channel: string, progress: any) => { if (progress.results) firstResult() }
    c.db = { listReplays: () => [], saveIntruderRun: save, listRequests: () => [], listSeenAuth: () => new Map() }
    c.traffic = { flushNow() {}, reset() {} }
    c.tabs = { closeAll() {} }
    c.bodies = { clear() {} }
    c.ws = { clear() {} }
    c.auth = { reset() {} }
    c.ensureTab = () => {}
    c.snapshot = () => ({})
    const pending = c.runIntruder('run', '', { rawTemplate: 'GET /§1§ HTTP/1.1\nHost: example.com\n\n', baseUrl: request().url, mode: 'sniper', lists: [['1', '2']], encode: false, delayMs: 1000 })
    await observed
    c.switchProject(() => { c.workspace.project = { id: 'B' } })
    await pending
    expect(save.mock.calls[0][0].projectId).toBe('A')
  })

  it('A10: Stop interrupts the current sequence request', async () => {
    const c = controller()
    let finish!: (value: unknown) => void
    c.sequenceRun = { id: 'run', cancel: false, abort: new AbortController() }
    c.workspace = { project: { id: 'A' }, scope: [{ pattern: 'example.com', enabled: true, kind: 'include' }] }
    c.env = () => []
    c.rules = () => []
    c.send = () => {}
    const send = vi.fn((_request, _options) => new Promise((resolve) => { finish = resolve }))
    c.engine = { send }
    const pending = c.execSequence('run', { steps: [{ id: 'step', request: request(), extractions: [] }] })
    c.stopSequence('run')
    const signal = send.mock.calls[0][1]?.signal
    finish({ durationMs: 1 })
    await pending
    expect(signal?.aborted).toBe(true)
  })

  it('A11: redirect extra-info never overwrites the next hop headers', () => {
    let id = 0
    const rec = new NetworkRecorder({ tabId: 't', sessionId: 's', newId: () => String(++id), isInScope: () => true, onUpdate: () => {} })
    rec.handle('Network.requestWillBeSent', { requestId: 'cdp', timestamp: 1, request: { url: 'https://example.com/first', method: 'GET', headers: { Authorization: 'first' } } })
    rec.handle('Network.requestWillBeSent', { requestId: 'cdp', timestamp: 2, redirectResponse: { status: 302, headers: {} }, request: { url: 'https://example.com/second', method: 'GET', headers: { Authorization: 'second' } } })
    rec.handle('Network.requestWillBeSentExtraInfo', { requestId: 'cdp', headers: { Authorization: 'first' } })
    expect(rec.records.get('2')?.headers).toEqual([['Authorization', 'second']])
  })

  it('A12: clearing traffic prevents an in-flight request from reappearing', () => {
    const traffic = new TrafficStore({ send() {}, persist() {} })
    const rec = new NetworkRecorder({ tabId: 't', sessionId: 's', newId: () => 'r', isInScope: () => true, onUpdate: (r) => traffic.upsert(r) })
    try {
      rec.handle('Network.requestWillBeSent', { requestId: 'cdp', timestamp: 1, request: { url: request().url, method: 'GET', headers: {} } })
      traffic.clear()
      rec.handle('Network.loadingFinished', { requestId: 'cdp', timestamp: 2 })
      expect(traffic.size).toBe(0)
    } finally { traffic.flushNow() }
  })
})
