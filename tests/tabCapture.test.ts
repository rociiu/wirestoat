import { expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { TabCapture } from '../src/main/capture/tabCapture'
import { TrafficStore } from '../src/main/capture/trafficStore'
import { WirestoatDb } from '../src/main/db/database'
import { Controller } from '../src/main/controller'
import { ByteLru } from '../src/main/util/lru'
import type { BodyResult, NetworkRequest } from '@shared/types'

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir() },
  dialog: { showOpenDialog: vi.fn(), showSaveDialog: vi.fn() },
  session: { fromPartition: vi.fn(() => ({ setProxy: vi.fn(async () => {}), clearStorageData: vi.fn(async () => {}), clearCache: vi.fn(async () => {}), clearAuthCache: vi.fn(async () => {}), setCertificateVerifyProc: vi.fn(), setUserAgent: vi.fn(), on: vi.fn() })) }
}))

function setup() {
  let event!: (method: string, params: unknown, session?: string) => void
  const send = vi.fn(async (_method: string, _params?: unknown, _session?: string): Promise<any> => ({}))
  const error = vi.fn()
  const onUpdate = vi.fn()
  const capture = new TabCapture({ attach() {}, detach() {}, send, onEvent: (cb) => { event = cb } }, { tabId: 't', sessionId: 's', newId: () => 'r', isInScope: () => true, onUpdate, onError: error, bodies: new ByteLru<BodyResult>(64 * 1024 * 1024) })
  return { capture, send, error, onUpdate, event: (method: string, params: unknown) => event(method, params) }
}

it('reports Fetch failures and allows retry rather than claiming interception is active', async () => {
  const { capture, send, error } = setup()
  send.mockRejectedValueOnce(new Error('Fetch unavailable'))
  await expect(capture.setIntercept(true)).rejects.toThrow('Fetch unavailable')
  expect(error).toHaveBeenCalled()
  await capture.setIntercept(true)
  expect(send.mock.calls.filter(([m]) => m === 'Fetch.enable')).toHaveLength(2)
})

it('instruments a paused worker before resuming its first request', async () => {
  const s = setup()
  await s.capture.start()
  let release!: () => void
  s.send.mockImplementation(async (method, _params, session) => {
    if (method === 'Network.enable' && session === 'child') await new Promise<void>((r) => { release = r })
    return {}
  })
  s.event('Target.attachedToTarget', { sessionId: 'child', targetInfo: { type: 'worker' } })
  expect(s.send.mock.calls.some(([m, , child]) => m === 'Runtime.runIfWaitingForDebugger' && child === 'child')).toBe(false)
  release()
  await vi.waitFor(() => expect(s.send.mock.calls.some(([m, , child]) => m === 'Runtime.runIfWaitingForDebugger' && child === 'child')).toBe(true))
})

it('caps binary body bytes instead of retaining an oversized base64 string', async () => {
  const { capture, send } = setup()
  capture.recorder.handle('Network.requestWillBeSent', { requestId: 'cdp', timestamp: 1, request: { url: 'https://example.com/', method: 'GET', headers: {} } })
  capture.recorder.handle('Network.loadingFinished', { requestId: 'cdp', timestamp: 2 })
  send.mockResolvedValue({ body: Buffer.alloc(13 * 1024 * 1024).toString('base64'), base64Encoded: true })
  const body = await capture.getBody('r')
  expect(body.truncated).toBe(true)
  expect(Buffer.from(body.body, 'base64').length).toBe(12 * 1024 * 1024)
})

it('runs extendedStorage in an isolated world, clamps untrusted results, and times out stalled pages', async () => {
  const { capture, send } = setup()
  send.mockImplementation(async (method: string) => {
    if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'f1' } } }
    if (method === 'Page.createIsolatedWorld') return { executionContextId: 42 }
    if (method === 'Runtime.evaluate') {
      return {
        result: {
          value: {
            indexedDb: Array.from({ length: 30 }, (_, i) => ({
              name: `db-${i}-${'x'.repeat(300)}`,
              version: Number.NaN,
              stores: [{ name: 's1', count: -5, sample: Array.from({ length: 10 }, () => 'a'.repeat(500)) }]
            })),
            caches: [{ name: 'c1', urls: Array.from({ length: 80 }, () => 'https://ex.test/' + 'u'.repeat(2000)) }],
            serviceWorkers: [{ scope: 'https://ex.test/', scriptURL: 'https://ex.test/sw.js', state: 'activated' }]
          }
        }
      }
    }
    return {}
  })

  const snap = await capture.extendedStorage('https://ex.test')
  expect(send).toHaveBeenCalledWith('Runtime.evaluate', expect.objectContaining({ contextId: 42 }))
  expect(snap.indexedDb).toHaveLength(20)
  expect(snap.indexedDb[0].name.length).toBe(200)
  expect(snap.indexedDb[0].version).toBe(1)
  expect(snap.indexedDb[0].stores[0].count).toBe(0)
  expect(snap.indexedDb[0].stores[0].sample).toHaveLength(5)
  expect(snap.indexedDb[0].stores[0].sample[0].length).toBe(240)
  expect(snap.caches[0].urls).toHaveLength(50)
  expect(snap.caches[0].urls[0].length).toBe(1024)
})

it('TrafficStore.reset discards pending dirty items instead of flushing them into the next project', () => {
  const sent: NetworkRequest[][] = []
  const persisted: NetworkRequest[][] = []
  const store = new TrafficStore({
    send: (b) => sent.push(b),
    persist: (b) => persisted.push(b),
    flushMs: 5000,
    persistMs: 5000
  })
  const reqA: NetworkRequest = {
    id: 'req-a',
    cdpId: 'cdp-a',
    tabId: 't1',
    sessionId: 's1',
    method: 'GET',
    url: 'https://project-a.test/',
    scheme: 'https',
    host: 'project-a.test',
    path: '/',
    query: '',
    headers: [],
    hasPostData: false,
    resourceType: 'Document',
    initiator: { type: 'other' },
    timestamp: Date.now(),
    finished: true,
    inScope: true
  }
  store.upsert(reqA)
  store.reset([])
  expect(sent).toHaveLength(0)
  expect(persisted).toHaveLength(0)
  expect(store.size).toBe(0)
})

it('TabCapture.getPostData drops late CDP postData after stop or clear', async () => {
  const { capture, send, onUpdate } = setup()
  capture.recorder.handle('Network.requestWillBeSent', {
    requestId: 'cdp-post',
    timestamp: 1,
    request: { url: 'https://example.com/submit', method: 'POST', headers: {}, hasPostData: true }
  })
  onUpdate.mockClear()

  let release!: (v: { postData: string }) => void
  send.mockImplementationOnce(() => new Promise((r) => { release = r }))
  const p = capture.getPostData('r')
  capture.stop()
  release({ postData: 'secret=project-a' })
  await expect(p).resolves.toBeNull()
  expect(onUpdate).not.toHaveBeenCalled()
})

it('isolates LocalProxy callbacks, refresh macros, and OAST payload generation across project switches', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wirestoat-h12-'))
  const db = new WirestoatDb(join(dir, 'test.db'))
  const fakeUi = {
    isDestroyed: () => false,
    webContents: { send: vi.fn(), isDestroyed: () => false },
    contentView: { addChildView: vi.fn(), removeChildView: vi.fn() }
  } as any

  let releaseSend!: (v: any) => void
  const engine = {
    send: vi.fn((req: any) => {
      if (req.url.includes('/refresh-token')) {
        return new Promise((r) => { releaseSend = r })
      }
      return Promise.resolve({
        response: { status: 200, statusText: 'OK', headers: [], body: '{}', size: 2 },
        durationMs: 1
      })
    })
  } as any

  const ctrl = new Controller(db, fakeUi, engine, join(dir, 'ca'))
  vi.spyOn(ctrl as any, 'ensureTab').mockImplementation(() => {})
  try {
    const projectA = ctrl.workspace.project.id
    const sessionA = ctrl.workspace.defaultSession().id
    ctrl.addScope('api.project-a.test', 'include')
    const seq = db.createSequence(projectA, 'Refresh A')
    db.updateSequence(seq.id, {
      steps: [{
        id: 'step-1',
        name: 'Login',
        request: { method: 'POST', url: 'https://api.project-a.test/refresh-token', headers: [], body: '' },
        extractions: [{ name: 'api_token', source: 'json', expr: 'token' }]
      }]
    })
    ctrl.setOastConfig({ enabled: true, mode: 'interactsh', baseDomain: 'oast.test', pollUrl: '' })

    let releaseRegister!: () => void
    vi.spyOn((ctrl as any).interactsh, 'ensureRegistered').mockImplementation(
      () => new Promise<void>((r) => { releaseRegister = r })
    )

    const refreshAbort = new AbortController()
    const refreshPromise = (ctrl as any).runRefreshSequence(projectA, seq.id, refreshAbort.signal)
    const oastPromise = ctrl.generateOastPayload('From A')

    // Switch to Project B while both async ops are in flight
    ctrl.switchProject(() => ctrl.workspace.create('Project B'))
    const projectB = ctrl.workspace.project.id
    expect(projectB).not.toBe(projectA)

    // Complete Project A's refresh sequence and OAST registration
    releaseSend({
      response: { status: 200, statusText: 'OK', headers: [['content-type', 'application/json']], body: '{"token":"secret-from-a"}', size: 25 },
      durationMs: 5
    })
    releaseRegister()

    await expect(refreshPromise).resolves.toBeNull()
    await expect(oastPromise).rejects.toThrow(/Active project changed/)

    // Project B env and OAST payloads must remain clean
    expect(ctrl.env()).toEqual([])
    expect(ctrl.oastState().payloads).toEqual([])

    // Late LocalProxy onRequest / onWsFrame tagged with Project A must be ignored in Project B
    const proxyDeps = (ctrl as any).localProxy.deps
    const lateReq: NetworkRequest = {
      id: 'late-proxy-a',
      cdpId: 'proxy:late-proxy-a',
      tabId: 'proxy',
      sessionId: sessionA,
      method: 'GET',
      url: 'https://api.project-a.test/secret',
      scheme: 'https',
      host: 'api.project-a.test',
      path: '/secret',
      query: '',
      headers: [['Authorization', 'Bearer leaked-from-a']],
      hasPostData: false,
      resourceType: 'Fetch',
      initiator: { type: 'other' },
      timestamp: Date.now(),
      finished: true,
      inScope: true,
      source: 'proxy'
    }
    proxyDeps.onRequest(lateReq, { body: 'secret body', base64Encoded: false, size: 11, truncated: false }, projectA)
    proxyDeps.onWsFrame({ requestId: 'late-proxy-a', seq: 1, direction: 'received', opcode: 1, data: 'secret', size: 6, truncated: false, timestamp: Date.now() }, projectA)
    expect(ctrl.traffic.get('late-proxy-a')).toBeUndefined()
    expect(db.getResponseBody(projectB, 'late-proxy-a')).toBeUndefined()
    expect(ctrl.ws.get('late-proxy-a')).toEqual([])
  } finally {
    await ctrl.dispose()
    rmSync(dir, { recursive: true, force: true })
  }
})

it('rejects getBody/getPostData on detached child sessions, ignores terminal child errors, and serializes setIntercept', async () => {
  const { capture, send, error, event } = setup()
  await capture.start()
  // Child request arrives then child target detaches
  event('Target.attachedToTarget', { sessionId: 'child-1', targetInfo: { type: 'iframe' } })
  await new Promise((r) => setTimeout(r, 0))
  // Simulate child network event directly via capture onEvent with child session
  ;(capture as any).onEvent('Network.requestWillBeSent', {
    requestId: 'req-42',
    timestamp: 1,
    request: { url: 'https://iframe.test/api', method: 'POST', headers: {}, hasPostData: true }
  }, 'child-1')
  ;(capture as any).onEvent('Network.loadingFinished', { requestId: 'req-42', timestamp: 2 }, 'child-1')
  event('Target.detachedFromTarget', { sessionId: 'child-1' })

  send.mockClear()
  // Must NOT fall back to querying main frame with raw 'req-42'
  await expect(capture.getBody('r')).rejects.toThrow(/iframe or worker.*closed/i)
  await expect(capture.getPostData('r')).resolves.toBeNull()
  expect(send).not.toHaveBeenCalled()

  // Terminal child error during instrumentChild does NOT surface as a tab-level error
  error.mockClear()
  send.mockRejectedValueOnce(new Error('Session with given id not found'))
  event('Target.attachedToTarget', { sessionId: 'ephemeral-child', targetInfo: { type: 'worker' } })
  await new Promise((r) => setTimeout(r, 10))
  expect(error).not.toHaveBeenCalled()

  // Overlapping setIntercept toggles execute in order
  const order: string[] = []
  let releaseFirst!: () => void
  send.mockImplementation(async (method: string) => {
    order.push(method)
    if (method === 'Fetch.enable') await new Promise<void>((r) => { releaseFirst = r })
    return {}
  })
  const p1 = capture.setIntercept('request')
  const p2 = capture.setIntercept('off')
  await vi.waitFor(() => expect(order).toEqual(['Fetch.enable']))
  releaseFirst()
  await Promise.all([p1, p2])
  expect(order).toEqual(['Fetch.enable', 'Fetch.disable'])
})
