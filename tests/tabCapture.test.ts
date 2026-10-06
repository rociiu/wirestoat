import { expect, it, vi } from 'vitest'
import { TabCapture } from '../src/main/capture/tabCapture'
import { ByteLru } from '../src/main/util/lru'
import type { BodyResult } from '@shared/types'

function setup() {
  let event!: (method: string, params: unknown, session?: string) => void
  const send = vi.fn(async (_method: string, _params?: unknown, _session?: string): Promise<any> => ({}))
  const error = vi.fn()
  const capture = new TabCapture({ attach() {}, detach() {}, send, onEvent: (cb) => { event = cb } }, { tabId: 't', sessionId: 's', newId: () => 'r', isInScope: () => true, onUpdate() {}, onError: error, bodies: new ByteLru<BodyResult>(64 * 1024 * 1024) })
  return { capture, send, error, event: (method: string, params: unknown) => event(method, params) }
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
