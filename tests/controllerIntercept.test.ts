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
