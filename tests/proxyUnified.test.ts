import { describe, expect, it, vi } from 'vitest'
import { sanitizeLocalProxyConfig } from '../src/main/proxy/localProxy'
import { WirestoatDb } from '../src/main/db/database'
import { Controller } from '../src/main/controller'

vi.mock('electron', () => ({
  session: { fromPartition: () => ({ cookies: { get: async () => [] }, setProxy: async () => {} }) },
  dialog: {},
  BaseWindow: class {},
  BrowserWindow: class {},
  WebContentsView: class {},
  Menu: {},
  clipboard: {}
}))

describe('Unified Local Proxy with Intercept, Rules, and Identity', () => {
  it('sanitizes proxy config including optional sessionId', () => {
    expect(sanitizeLocalProxyConfig({ enabled: true, host: '127.0.0.1', port: 8888, mitmTls: true, sessionId: 'sess-2' })).toEqual({
      enabled: true,
      host: '127.0.0.1',
      port: 8888,
      mitmTls: true,
      sessionId: 'sess-2'
    })
  })

  it('applies live Match & Replace rules to Local Proxy requests and responses when Intercept is OFF', async () => {
    const db = new WirestoatDb(':memory:')
    try {
      const fakeUi: any = { isDestroyed: () => false, webContents: { isDestroyed: () => false, send: vi.fn(), isFocused: () => true, focus: () => {} } }
      const ctrl = new Controller(db, fakeUi)
      db.setRules(ctrl.workspace.project.id, [
        {
          id: 'r1',
          name: 'ProxyRules',
          enabled: true,
          live: true,
          match: { host: 'api.example.com', pathContains: '', methods: [] },
          actions: [
            { type: 'setHeader', name: 'X-Proxy-Rule', value: 'yes' },
            { type: 'replaceResponseBody', name: '"debug":false', value: '"debug":true' }
          ]
        }
      ])

      const reqDec = await (ctrl as any).onProxyRequest(
        { method: 'GET', url: 'https://api.example.com/v1/info', headers: [], body: '' },
        { resourceType: 'Fetch', sessionId: ctrl.workspace.defaultSession().id }
      )
      expect(reqDec.action).toBe('forward')
      expect(reqDec.request.headers).toContainEqual(['X-Proxy-Rule', 'yes'])

      expect((ctrl as any).proxyWantsResponseHook({ method: 'GET', url: 'https://api.example.com/v1/info', headers: [], body: '' }, 'Fetch')).toBe(true)

      const resDec = await (ctrl as any).onProxyResponse(
        { method: 'GET', url: 'https://api.example.com/v1/info', headers: [], body: '' },
        { status: 200, statusText: 'OK', headers: [['Content-Type', 'application/json']], body: '{"debug":false}' },
        { resourceType: 'Fetch', sessionId: ctrl.workspace.defaultSession().id }
      )
      expect(resDec.action).toBe('forward')
      expect(resDec.modified).toBe(true)
      expect(resDec.response.body).toBe('{"debug":true}')
    } finally {
      db.close()
    }
  })

  it('holds Local Proxy requests & responses in Intercept queue and supports edit, mock, drop, and forwardAll', async () => {
    const db = new WirestoatDb(':memory:')
    try {
      const fakeUi: any = { isDestroyed: () => false, webContents: { isDestroyed: () => false, send: vi.fn(), isFocused: () => true, focus: () => {} } }
      const ctrl = new Controller(db, fakeUi)
      ctrl.addScope('api.example.com', 'include')
      await ctrl.setIntercept({ enabled: true, onlyInScope: true, stage: 'both' })

      // 1. Request held & forwarded with edit
      const p1 = (ctrl as any).onProxyRequest(
        { method: 'POST', url: 'https://api.example.com/pay', headers: [], body: '{"amt":100}' },
        { resourceType: 'Fetch', sessionId: ctrl.workspace.defaultSession().id }
      )
      expect(ctrl.interceptState().queue).toHaveLength(1)
      const id1 = ctrl.interceptState().queue[0].id
      await ctrl.forwardIntercepted(id1, { method: 'POST', url: 'https://api.example.com/pay', headers: [], body: '{"amt":1}' })
      const d1 = await p1
      expect(d1.action).toBe('forward')
      expect(d1.request.body).toBe('{"amt":1}')

      // 2. Request held & dropped with mock response
      const p2 = (ctrl as any).onProxyRequest(
        { method: 'GET', url: 'https://api.example.com/license', headers: [], body: '' },
        { resourceType: 'Fetch', sessionId: ctrl.workspace.defaultSession().id }
      )
      const id2 = ctrl.interceptState().queue[0].id
      await ctrl.dropIntercepted(id2, { status: 200, statusText: 'OK', headers: [['Content-Type', 'application/json']], body: '{"valid":true}' })
      const d2 = await p2
      expect(d2.action).toBe('mock')
      expect(d2.response.body).toBe('{"valid":true}')

      // 3. Response held & edited
      const p3 = (ctrl as any).onProxyResponse(
        { method: 'GET', url: 'https://api.example.com/me', headers: [], body: '' },
        { status: 403, statusText: 'Forbidden', headers: [['Content-Type', 'application/json']], body: '{"admin":false}' },
        { resourceType: 'Fetch', sessionId: ctrl.workspace.defaultSession().id }
      )
      const id3 = ctrl.interceptState().queue[0].id
      await ctrl.forwardIntercepted(id3, undefined, { status: 200, statusText: 'OK', headers: [['Content-Type', 'application/json']], body: '{"admin":true}' })
      const d3 = await p3
      expect(d3.action).toBe('forward')
      expect(d3.modified).toBe(true)
      expect(d3.response.status).toBe(200)
      expect(d3.response.body).toBe('{"admin":true}')

      // 4. Turning Intercept OFF releases held proxy items safely
      const p4 = (ctrl as any).onProxyRequest(
        { method: 'GET', url: 'https://api.example.com/wait', headers: [], body: '' },
        { resourceType: 'Fetch', sessionId: ctrl.workspace.defaultSession().id }
      )
      await ctrl.setIntercept({ enabled: false })
      const d4 = await p4
      expect(d4.action).toBe('forward')
      expect(ctrl.interceptState().queue).toHaveLength(0)
    } finally {
      db.close()
    }
  })
})
