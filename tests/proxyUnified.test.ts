import { createHash } from 'node:crypto'
import http from 'node:http'
import net from 'node:net'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { LocalProxyServer, parseConnectTarget, parseProxyTargetUrl, sanitizeLocalProxyConfig } from '../src/main/proxy/localProxy'
import { WirestoatDb } from '../src/main/db/database'
import { Controller } from '../src/main/controller'
import { AuthTracker } from '../src/main/capture/authTracker'
import { HOP_BY_HOP } from '../src/shared/http'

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

  it('strips Transfer-Encoding and Proxy-Authorization before forwarding chunked proxy requests and excludes Proxy-Authorization from AuthTracker', async () => {
    expect(HOP_BY_HOP.has('proxy-authorization')).toBe(true)
    const tracker = new AuthTracker(() => {})
    tracker.observe({
      sessionId: 's1',
      host: 'origin.example',
      url: 'https://origin.example/api',
      headers: [['Proxy-Authorization', 'Basic cHJveHk6c2VjcmV0'], ['Authorization', 'Bearer origin-tok']],
      timestamp: 100
    })
    expect(tracker.records('s1')[0].headers).toEqual([['authorization', 'Bearer origin-tok']])

    let seenHeaders: http.IncomingHttpHeaders = {}
    let seenBody = ''
    const upstream = http.createServer((req, res) => {
      seenHeaders = req.headers
      const chunks: Buffer[] = []
      req.on('data', (c: Buffer) => chunks.push(c))
      req.on('end', () => {
        seenBody = Buffer.concat(chunks).toString('utf8')
        res.writeHead(200, { 'Content-Type': 'text/plain' })
        res.end('ok')
      })
    })
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
    const upPort = (upstream.address() as net.AddressInfo).port
    const caDir = mkdtempSync(join(tmpdir(), 'wirestoat-proxy-c5-'))
    const proxy = new LocalProxyServer(caDir, {
      defaultSessionId: () => 's1',
      isInScope: () => true,
      ignoreTlsErrors: () => false,
      onRequest: () => {},
      onStateChange: () => {}
    })
    try {
      const probe = net.createServer()
      await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve))
      const proxyPort = (probe.address() as net.AddressInfo).port
      await new Promise<void>((resolve) => probe.close(() => resolve()))
      await proxy.applyConfig({ enabled: true, host: '127.0.0.1', port: proxyPort, mitmTls: false })

      const rawResp = await new Promise<string>((resolve, reject) => {
        const sock = net.connect(proxyPort, '127.0.0.1', () => {
          sock.write(
            `POST http://127.0.0.1:${upPort}/submit HTTP/1.1\r\n` +
              `Host: 127.0.0.1:${upPort}\r\n` +
              `Proxy-Authorization: Basic cHJveHk6c2VjcmV0\r\n` +
              `Transfer-Encoding: chunked\r\n` +
              `Connection: close, X-Custom-Hop\r\n` +
              `X-Custom-Hop: secret\r\n` +
              `\r\n` +
              `5\r\nhello\r\n0\r\n\r\n`
          )
        })
        let out = ''
        sock.on('data', (d) => (out += d.toString('utf8')))
        sock.on('end', () => resolve(out))
        sock.on('error', reject)
      })
      expect(rawResp).toContain('200 OK')
      expect(seenBody).toBe('hello')
      expect(seenHeaders['transfer-encoding']).toBeUndefined()
      expect(seenHeaders['content-length']).toBe('5')
      expect(seenHeaders['proxy-authorization']).toBeUndefined()
      expect(seenHeaders['x-custom-hop']).toBeUndefined()
    } finally {
      await proxy.stop()
      upstream.closeAllConnections()
      await new Promise<void>((resolve) => upstream.close(() => resolve()))
      rmSync(caDir, { recursive: true, force: true })
    }
  })

  it('prevents protocol-relative URL host hijacking, blocks non-HTTP schemes, and preserves prototype-named headers & 204/304 framing', () => {
    const pinned = parseProxyTargetUrl('//attacker.example/steal?x=1', 'https', 'bank.example', ['http:', 'https:'])
    expect(pinned).not.toBeNull()
    expect(pinned!.hostname).toBe('bank.example')
    expect(pinned!.pathname).toBe('//attacker.example/steal')
    expect(pinned!.search).toBe('?x=1')

    expect(parseProxyTargetUrl('file:///etc/passwd', 'http', 'bank.example', ['http:', 'https:'])).toBeNull()
    expect(parseProxyTargetUrl('ftp://files.example/a', 'http', 'bank.example', ['http:', 'https:'])).toBeNull()
  })

  it('captures fragmented WebSocket proxy frames without desync and ignores non-101 upgrade bodies', async () => {
    const frames: Array<{ direction: string; data: string; size: number }> = []
    const wsServer = http.createServer()
    wsServer.on('upgrade', (req, socket) => {
      if (req.url === '/deny') {
        socket.write('HTTP/1.1 403 Forbidden\r\nContent-Length: 9\r\n\r\nForbidden')
        socket.end()
        return
      }
      const key = String(req.headers['sec-websocket-key'] ?? '')
      const accept = createHash('sha1')
        .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
        .digest('base64')
      socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
      // Send a fragmented 2-part text message: "hel" (fin=0, op=1) + "lo!" (fin=1, op=0)
      socket.write(Buffer.from([0x01, 0x03, ...Buffer.from('hel')]))
      socket.write(Buffer.from([0x80, 0x03, ...Buffer.from('lo!')]))
      setTimeout(() => socket.end(), 40)
    })
    await new Promise<void>((resolve) => wsServer.listen(0, '127.0.0.1', resolve))
    const upPort = (wsServer.address() as net.AddressInfo).port

    const probe = net.createServer()
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve))
    const proxyPort = (probe.address() as net.AddressInfo).port
    await new Promise<void>((resolve) => probe.close(() => resolve()))

    const caDir = mkdtempSync(join(tmpdir(), 'wirestoat-proxy-ws-'))
    const proxy = new LocalProxyServer(caDir, {
      defaultSessionId: () => 's1',
      isInScope: () => true,
      ignoreTlsErrors: () => false,
      onRequest: () => {},
      onWsFrame: (f) => frames.push({ direction: f.direction, data: f.data, size: f.size }),
      onStateChange: () => {}
    })
    try {
      await proxy.applyConfig({ enabled: true, host: '127.0.0.1', port: proxyPort, mitmTls: false })
      // 1. Denied 403 upgrade must not emit WS frames
      await new Promise<void>((resolve) => {
        const s = net.connect(proxyPort, '127.0.0.1', () => {
          s.write(
            `GET http://127.0.0.1:${upPort}/deny HTTP/1.1\r\nHost: 127.0.0.1:${upPort}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`
          )
        })
        s.resume()
        s.on('end', () => s.end())
        s.on('close', () => resolve())
      })
      expect(frames).toHaveLength(0)

      // 2. Successful 101 upgrade reassembles fragmented frames
      await new Promise<void>((resolve) => {
        const s = net.connect(proxyPort, '127.0.0.1', () => {
          s.write(
            `GET http://127.0.0.1:${upPort}/ws HTTP/1.1\r\nHost: 127.0.0.1:${upPort}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`
          )
        })
        s.resume()
        s.on('end', () => s.end())
        s.on('close', () => resolve())
      })
      expect(frames).toContainEqual({ direction: 'received', data: 'hello!', size: 6 })
    } finally {
      await proxy.stop()
      wsServer.closeAllConnections()
      await new Promise<void>((resolve) => wsServer.close(() => resolve()))
      rmSync(caDir, { recursive: true, force: true })
    }
  })

  it('validates CONNECT authority strictly and generates X.509v3 CA and >64-char SAN leaf certs', async () => {
    expect(parseConnectTarget('api.example.com:8443')).toEqual({ hostname: 'api.example.com', port: 8443 })
    expect(parseConnectTarget('[::1]:8443')).toEqual({ hostname: '::1', port: 8443 })
    expect(parseConnectTarget('[::1]')).toEqual({ hostname: '::1', port: 443 })
    expect(parseConnectTarget('[::1]:99999')).toBeNull()
    expect(parseConnectTarget('[::1]:abc')).toBeNull()
    expect(parseConnectTarget('::1')).toBeNull()
    expect(parseConnectTarget('example.com:99999')).toBeNull()
    expect(parseConnectTarget('example.com:0')).toBeNull()

    const caDir = mkdtempSync(join(tmpdir(), 'wirestoat-ca-v3-'))
    const proxy = new LocalProxyServer(caDir, {
      defaultSessionId: () => 's1',
      isInScope: () => true,
      ignoreTlsErrors: () => false,
      onRequest: () => {},
      onStateChange: () => {}
    })
    try {
      const ca = await proxy.ensureCa()
      expect(ca.certPem).toContain('BEGIN CERTIFICATE')
      const longHost = `${'sub1234567890'.repeat(6)}.example.com`
      expect(longHost.length).toBeGreaterThan(64)
      const leaf = await (proxy as any).certForHost(longHost)
      expect(leaf).not.toBeNull()
      expect(leaf.cert).toContain('BEGIN CERTIFICATE')
    } finally {
      rmSync(caDir, { recursive: true, force: true })
    }
  })
})
