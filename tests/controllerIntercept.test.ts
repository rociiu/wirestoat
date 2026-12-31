import { expect, it, vi } from 'vitest'
import { Controller } from '../src/main/controller'

vi.mock('electron', () => ({ session: {}, dialog: {}, BaseWindow: class {}, BrowserWindow: class {}, WebContentsView: class {}, Menu: {}, clipboard: {} }))

function setup() {
  const c: any = Object.assign(Object.create(Controller.prototype), { forwarding: new Set() })
  const resume = vi.fn().mockResolvedValue(undefined)
  c.paused = new Map([['q', { item: { tabId: 't', request: { method: 'GET', url: 'https://example.com/', headers: [], body: '' } }, cdpId: 'cdp' }]])
  c.captures = new Map([['t', { continuePaused: resume }]])
  c.rules = () => [{ id: 'r', name: 'r', enabled: true, live: true, match: { host: '', pathContains: '', methods: [] }, actions: [{ type: 'setHeader', name: 'X-Rule', value: '1' }] }]
  c.broadcastIntercept = vi.fn()
  return { c, resume }
}

it('keeps the queued request when the transport rejects continuation', async () => {
  const { c, resume } = setup()
  resume.mockRejectedValueOnce(new Error('CDP failed'))
  await expect(c.forwardIntercepted('q')).rejects.toThrow('CDP failed')
  expect(c.paused.has('q')).toBe(true)
  await c.forwardIntercepted('q')
  expect(c.paused.size).toBe(0)
})

it('applies live rules to Forward All and leaves failures actionable', async () => {
  const { c, resume } = setup()
  resume.mockRejectedValueOnce(new Error('CDP failed'))
  await expect(c.forwardAll()).rejects.toThrow('remain in the queue')
  expect(resume.mock.calls[0][2].headers).toEqual([{ name: 'X-Rule', value: '1' }])
  expect(c.paused.size).toBe(1)
})

it('releases onPausedResponse instead of queueing when Intercept is disabled mid-body-fetch', async () => {
  let releaseBody!: (v: { body: string; base64Encoded: boolean }) => void
  const continueResponse = vi.fn().mockResolvedValue(undefined)
  const capture: any = {
    getPausedResponseBody: vi.fn(() => new Promise((r) => { releaseBody = r })),
    continueResponse,
    fulfillPaused: vi.fn().mockResolvedValue(undefined)
  }
  const c: any = Object.assign(Object.create(Controller.prototype), {
    workspace: { project: { id: 'p1' }, scope: [] },
    intercept: { enabled: true, onlyInScope: false, stage: 'response', filter: { methods: [], resourceTypes: ['Fetch'], urlContains: '', statusFilter: '' } },
    paused: new Map(),
    forwarding: new Set(),
    captures: new Map([['t1', capture]]),
    inScope: () => true,
    rules: () => [],
    env: () => [],
    broadcastIntercept: vi.fn()
  })

  const p = c.onPausedResponse(
    { id: 't1', sessionId: 's1' },
    capture,
    { requestId: 'cdp-1', resourceType: 'Fetch', responseStatusCode: 200, responseStatusText: 'OK', responseHeaders: [{ name: 'content-type', value: 'application/json' }] },
    undefined,
    { method: 'GET', url: 'https://example.com/api', headers: [], body: '' }
  )

  // User disables Intercept while body fetch is still pending
  c.intercept.enabled = false
  releaseBody({ body: '{"ok":true}', base64Encoded: false })
  await p

  expect(c.paused.size).toBe(0)
  expect(continueResponse).toHaveBeenCalledWith('cdp-1', undefined)
})

it('uses continueResponse instead of fulfillPaused for header-only edits on unfetched held responses', async () => {
  const continueResponse = vi.fn().mockResolvedValue(undefined)
  const fulfillPaused = vi.fn().mockResolvedValue(undefined)
  const c: any = Object.assign(Object.create(Controller.prototype), {
    forwarding: new Set(),
    captures: new Map([['t1', { continueResponse, fulfillPaused }]]),
    rules: () => [],
    env: () => [],
    broadcastIntercept: vi.fn(),
    paused: new Map([
      [
        'q204',
        {
          item: {
            id: 'q204',
            tabId: 't1',
            sessionId: 's1',
            resourceType: 'Fetch',
            stage: 'response',
            request: { method: 'DELETE', url: 'https://example.com/item', headers: [], body: '' },
            response: { status: 204, statusText: 'No Content', headers: [['X-Orig', '1']], body: '', base64Encoded: false },
            pausedAt: Date.now()
          },
          cdpId: 'cdp-204',
          cdpSession: undefined,
          bodyFetched: false
        }
      ]
    ])
  })

  await c.forwardIntercepted('q204', undefined, {
    status: 204,
    statusText: 'No Content',
    headers: [['X-Orig', '1'], ['X-Added', 'yes']],
    body: '',
    base64Encoded: false
  })

  expect(fulfillPaused).not.toHaveBeenCalled()
  expect(continueResponse).toHaveBeenCalledWith(
    'cdp-204',
    undefined,
    expect.objectContaining({
      responseCode: 204,
      responseHeaders: [
        { name: 'X-Orig', value: '1' },
        { name: 'X-Added', value: 'yes' }
      ]
    })
  )
  expect(c.paused.size).toBe(0)
})

it('evicts held LocalProxy intercept items when the client socket disconnects', async () => {
  const c: any = Object.assign(Object.create(Controller.prototype), {
    workspace: { project: { id: 'p1' }, scope: [] },
    intercept: { enabled: true, onlyInScope: false, stage: 'both', filter: { methods: [], resourceTypes: ['Fetch'], urlContains: '', statusFilter: '' } },
    paused: new Map(),
    inScope: () => true,
    rules: () => [],
    env: () => [],
    broadcastIntercept: vi.fn()
  })

  const abort = new AbortController()
  const decisionP = c.onProxyRequest(
    { method: 'GET', url: 'https://example.com/slow', headers: [], body: '' },
    { resourceType: 'Fetch', sessionId: 's1', projectId: 'p1', signal: abort.signal }
  )
  expect(c.paused.size).toBe(1)
  abort.abort()
  await expect(decisionP).resolves.toEqual({ action: 'drop' })
  expect(c.paused.size).toBe(0)
})
