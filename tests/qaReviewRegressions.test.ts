import { describe, expect, it, vi } from 'vitest'
import http from 'node:http'
import net from 'node:net'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { generateKeyPairSync } from 'node:crypto'
import { WirestoatDb } from '../src/main/db/database'
import { Controller } from '../src/main/controller'
import { sendRequest } from '../src/main/replay/httpClient'
import { signJwt, verifyJwt, type JwtSignAlg } from '../src/main/decoder/crypto'
import type { HttpEngine } from '../src/main/replay/engine'

vi.mock('electron', () => ({
  session: {
    fromPartition: () => ({
      cookies: { get: async () => [] },
      setProxy: async () => {},
      clearStorageData: async () => {},
      clearCache: async () => {},
      clearAuthCache: async () => {}
    })
  },
  dialog: {},
  app: { getPath: () => tmpdir() },
  BaseWindow: class {},
  BrowserWindow: class {},
  WebContentsView: class {
    webContents = {
      isDestroyed: () => true,
      close: () => {},
      on: () => {},
      once: () => {},
      setWindowOpenHandler: () => {},
      navigationHistory: { canGoBack: () => false, canGoForward: () => false }
    }
    setBounds = () => {}
  },
  Menu: {},
  clipboard: {}
}))

function makeFakeUi(): any {
  return {
    isDestroyed: () => false,
    webContents: {
      isDestroyed: () => false,
      send: vi.fn(),
      isFocused: () => true,
      focus: () => {}
    }
  }
}

describe('QA Review Regressions', () => {
  it('substitutes {{oast}} automatically in Replay As, Intruder, and Automate Sequences', async () => {
    const db = new WirestoatDb(':memory:')
    const seenUrls: string[] = []
    const engine: HttpEngine = {
      name: 'mock',
      async send(req) {
        seenUrls.push(req.url)
        return {
          durationMs: 5,
          response: {
            status: 200,
            statusText: 'OK',
            httpVersion: 'HTTP/1.1',
            headers: [['Content-Type', 'application/json']],
            body: JSON.stringify({ url: req.url }),
            truncated: false,
            size: req.url.length + 10,
            mimeType: 'application/json'
          }
        }
      }
    }
    const ui = makeFakeUi()
    let intruderDone: (() => void) | null = null
    let seqDone: (() => void) | null = null
    ui.webContents.send = (ch: string, payload: any) => {
      if (ch === 'wirestoat:intruder' && payload?.done) intruderDone?.()
      if (ch === 'wirestoat:sequence' && payload?.done) seqDone?.()
    }
    const ctrl = new Controller(db, ui, engine)
    try {
      ctrl.addScope('api.example.com', 'include')
      ctrl.setOastConfig({ mode: 'webhook', baseDomain: 'https://hooks.example.com/in', pollUrl: 'https://hooks.example.com/poll' })

      // 1. Replay As with {{oast}}
      const rep = await ctrl.createReplay({
        request: { method: 'GET', url: 'https://api.example.com/check?cb={{oast}}', headers: [], body: '' }
      })
      const asAttempts = await ctrl.replayAs(rep.id, rep.request, [null])
      expect(asAttempts).toHaveLength(1)
      expect(asAttempts[0].request.url).toMatch(/^https:\/\/api\.example\.com\/check\?cb=https:\/\/hooks\.example\.com\/in\/tb[a-f0-9]+$/)

      // 2. Intruder with {{oast}} (each job gets a distinct correlation tag)
      const waitIntruder = new Promise<void>((r) => (intruderDone = r))
      const runId = await ctrl.startIntruder(rep.id, {
        rawTemplate: 'GET /probe/§a§?cb={{oast}} HTTP/1.1\r\nHost: api.example.com\r\n\r\n',
        baseUrl: 'https://api.example.com/probe/a?cb={{oast}}',
        mode: 'sniper',
        lists: [['one', 'two']],
        encode: false,
        delayMs: 0,
        concurrency: 2
      })
      await waitIntruder
      const run = db.getIntruderRun(runId)!
      expect(run.results).toHaveLength(2)
      expect(run.results[0].request.url).toContain('https://hooks.example.com/in/tb')
      expect(run.results[1].request.url).toContain('https://hooks.example.com/in/tb')
      expect(run.results[0].request.url).not.toBe(run.results[1].request.url)

      // 3. Automate Sequence with {{oast}}
      const seq = db.createSequence(ctrl.workspace.project.id, 'OAST Seq')
      db.updateSequence(seq.id, {
        steps: [
          {
            id: 's1',
            name: 'Ping',
            request: { method: 'POST', url: 'https://api.example.com/notify', headers: [], body: '{"cb":"{{oast}}"}' },
            extractions: []
          }
        ]
      })
      const waitSeq = new Promise<void>((r) => (seqDone = r))
      ctrl.runSequence(seq.id)
      await waitSeq
      const seqRuns = db.listSequenceRuns(ctrl.workspace.project.id, seq.id)
      expect(seqRuns).toHaveLength(1)
      expect(seqRuns[0].status).toBe('complete')
      expect(seqRuns[0].results[0].request.body).toMatch(/"cb":"https:\/\/hooks\.example\.com\/in\/tb[a-f0-9]+"/)
      expect(seenUrls.length).toBeGreaterThanOrEqual(4)
    } finally {
      ctrl.dispose()
    }
  })

  it('delivers mockResponse when dropIntercepted is called on a Local Proxy response-stage item', async () => {
    const db = new WirestoatDb(':memory:')
    const caDir = mkdtempSync(join(tmpdir(), 'wirestoat-qa-ca-'))
    const target = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ origin: 'real-server' }))
    })
    await new Promise<void>((r) => target.listen(0, '127.0.0.1', r))
    const targetPort = (target.address() as AddressInfo).port

    const probe = http.createServer()
    await new Promise<void>((r) => probe.listen(0, '127.0.0.1', r))
    const proxyPort = (probe.address() as AddressInfo).port
    await new Promise<void>((r) => probe.close(() => r()))

    const ctrl = new Controller(db, makeFakeUi(), undefined, caDir)
    try {
      ctrl.addScope(`127.0.0.1:${targetPort}`, 'include')
      await ctrl.setProxyConfig({ enabled: true, host: '127.0.0.1', port: proxyPort, mitmTls: false })
      await ctrl.setIntercept({ enabled: true, stage: 'response', onlyInScope: true })

      const responsePromise = new Promise<{ status: number; body: string }>((resolve, reject) => {
        const req = http.request(
          {
            host: '127.0.0.1',
            port: proxyPort,
            method: 'GET',
            path: `http://127.0.0.1:${targetPort}/data`,
            headers: { Host: `127.0.0.1:${targetPort}`, Accept: 'application/json' }
          },
          (res) => {
            const chunks: Buffer[] = []
            res.on('data', (c) => chunks.push(c))
            res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }))
          }
        )
        req.on('error', reject)
        req.end()
      })

      // Wait until the response is paused in Intercept queue
      const deadline = Date.now() + 5000
      while (ctrl.interceptState().queue.length === 0 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 20))
      }
      const held = ctrl.interceptState().queue[0]
      expect(held).toBeDefined()
      expect(held.stage).toBe('response')

      await ctrl.dropIntercepted(held.id, {
        status: 201,
        statusText: 'Mocked',
        headers: [['Content-Type', 'application/json']],
        body: JSON.stringify({ mocked: true })
      })

      const clientRes = await responsePromise
      expect(clientRes.status).toBe(201)
      expect(JSON.parse(clientRes.body)).toEqual({ mocked: true })
    } finally {
      await ctrl.setIntercept({ enabled: false })
      await ctrl.setProxyConfig({ enabled: false })
      ctrl.dispose()
      target.closeAllConnections()
      target.close()
      rmSync(caDir, { recursive: true, force: true })
    }
  })

  it('rejects manual Auto-Authz test when no eligible test target is configured', async () => {
    const db = new WirestoatDb(':memory:')
    const ctrl = new Controller(db, makeFakeUi())
    try {
      const def = ctrl.workspace.defaultSession()
      ctrl.addScope('api.example.com', 'include')
      ctrl.setAuthzConfig({ testTargets: [def.id] })
      ctrl.traffic.upsert({
        id: 'req-1',
        cdpId: 'c1',
        tabId: 't1',
        sessionId: def.id,
        method: 'GET',
        url: 'https://api.example.com/me',
        scheme: 'https',
        host: 'api.example.com',
        path: '/me',
        query: '',
        headers: [],
        hasPostData: false,
        resourceType: 'Fetch',
        initiator: { type: 'other' },
        timestamp: Date.now(),
        finished: true,
        inScope: true,
        response: { status: 200, statusText: 'OK', protocol: 'http/1.1', headers: [], mimeType: 'application/json', fromCache: false }
      })
      await expect(ctrl.testRequestInAuthz('req-1')).rejects.toThrow(/Select at least one test identity/i)
    } finally {
      ctrl.dispose()
    }
  })

  it('clears stale Local Proxy sessionId when switching projects', async () => {
    const db = new WirestoatDb(':memory:')
    const ctrl = new Controller(db, makeFakeUi())
    try {
      const bob = ctrl.createSession('Bob', false)
      await ctrl.setProxyConfig({ enabled: false, sessionId: bob.id })
      expect(ctrl.proxyState().sessionId).toBe(bob.id)

      const second = db.createProject('Second Project')
      ctrl.switchProject(() => ctrl.workspace.open(second.id))
      expect(ctrl.proxyState().sessionId).toBeUndefined()
    } finally {
      ctrl.dispose()
    }
  })

  it('rawWire HTTP/1.1 completes immediately on empty chunked responses without waiting for socket close', async () => {
    const srv = net.createServer((socket) => {
      socket.once('data', () => {
        socket.write('HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nContent-Type: text/plain\r\n\r\n0\r\n\r\n')
        // Deliberately leave socket open to verify chunked terminator detection
      })
    })
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r))
    const port = (srv.address() as AddressInfo).port
    try {
      const started = Date.now()
      const res = await sendRequest(
        {
          method: 'GET',
          url: `http://127.0.0.1:${port}/empty-chunked`,
          headers: [['Connection', 'keep-alive']],
          body: '',
          options: { rawWire: true }
        },
        { timeoutMs: 4000 }
      )
      expect(res.error).toBeUndefined()
      expect(res.response?.status).toBe(200)
      expect(res.response?.body).toBe('')
      expect(Date.now() - started).toBeLessThan(1500)
    } finally {
      srv.close()
    }
  })

  it('signs and verifies PS384 and PS512 JWTs cleanly', () => {
    const { publicKey, privateKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
    })
    for (const alg of ['PS256', 'PS384', 'PS512'] as JwtSignAlg[]) {
      const tok = signJwt('{"typ":"JWT"}', JSON.stringify({ sub: alg }), privateKey, alg)
      const verified = verifyJwt(tok, publicKey)
      expect(verified.valid).toBe(true)
      expect(verified.alg).toBe(alg)
    }
  })
})
