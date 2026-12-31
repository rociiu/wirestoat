import http from 'node:http'
import { createHash } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import { describe, expect, it, vi } from 'vitest'
import { runSyncTransform } from '../src/shared/decode'
import { decodeJwt, encodeJwtParts } from '../src/shared/jwt'
import {
  applyCookieJar,
  collectSetCookies,
  extractSetCookie,
  extractValue,
  type SequenceCookieJar
} from '../src/shared/sequence'
import {
  applyPayloadProcessors,
  evaluateGrepExtracts,
  evaluateGrepMatches,
  generateCharRange,
  generateHexRange,
  generateNumbers
} from '../src/shared/intruder'
import { runDecoderStep, signJwtHs256, verifyJwtHs256 } from '../src/main/decoder/crypto'
import { parseServerFrame, WsClientManager } from '../src/main/replay/wsClient'
import { WirestoatDb } from '../src/main/db/database'
import { Controller } from '../src/main/controller'
import { NodeHttpEngine } from '../src/main/replay/engine'
import type { ReplayResponseSnapshot, WsFrame } from '../src/shared/types'

vi.mock('electron', () => ({
  session: { fromPartition: () => ({ cookies: { get: async () => [] }, setProxy: async () => {} }) },
  dialog: {},
  BaseWindow: class {},
  BrowserWindow: class {},
  WebContentsView: class {},
  Menu: {},
  clipboard: {}
}))

describe('Phase 3: Decoder Transform Pipeline & Standard JWT HS256', () => {
  it('runs bidirectional synchronous encoding/decoding transforms accurately', () => {
    expect(runSyncTransform('urlDecode', runSyncTransform('urlEncode', 'a b&c=1'))).toBe('a b&c=1')
    expect(runSyncTransform('doubleUrlDecode', runSyncTransform('doubleUrlEncode', 'a/b?c=1'))).toBe('a/b?c=1')
    expect(runSyncTransform('base64Decode', runSyncTransform('base64Encode', 'hello 世界'))).toBe('hello 世界')
    expect(runSyncTransform('base64UrlDecode', runSyncTransform('base64UrlEncode', 'a+b/c='))).toBe('a+b/c=')
    expect(runSyncTransform('htmlDecode', runSyncTransform('htmlEncode', '<div class="x">&\'</div>'))).toBe('<div class="x">&\'</div>')
    expect(runSyncTransform('hexDecode', runSyncTransform('hexEncode', 'Wirestoat'))).toBe('Wirestoat')
    expect(runSyncTransform('unicodeDecode', runSyncTransform('unicodeEncode', 'AB'))).toBe('AB')
    expect(runSyncTransform('jsonUnescape', runSyncTransform('jsonEscape', 'line1\n"quoted"'))).toBe('line1\n"quoted"')
  })

  it('runs main-process hashes, HMAC, gzip, and deflate steps', () => {
    expect(runDecoderStep('sha256', 'hello')).toBe('2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824')
    expect(runDecoderStep('md5', 'hello')).toBe('5d41402abc4b2a76b9719d911017c592')
    expect(runDecoderStep('hmacSha256', 'message', 'secret')).toHaveLength(64)
    const gz = runDecoderStep('gzipBase64', 'hello wirestoat compression')
    expect(runDecoderStep('gunzipBase64', gz)).toBe('hello wirestoat compression')
    const df = runDecoderStep('deflateBase64', 'hello deflate')
    expect(runDecoderStep('inflateBase64', df)).toBe('hello deflate')
  })

  it('signs and verifies standard HS256 JWTs with constant-time check', () => {
    const parts = encodeJwtParts('{"alg":"HS256","typ":"JWT"}', '{"sub":"user-1","role":"member"}')
    expect(parts.signingInput).toContain('.')

    const token = signJwtHs256('{"typ":"JWT"}', '{"sub":"user-1","role":"member"}', 'my-dev-secret')
    const decoded = decodeJwt(token)
    expect((decoded.header as Record<string, unknown>).alg).toBe('HS256')
    expect((decoded.payload as Record<string, unknown>).sub).toBe('user-1')

    expect(verifyJwtHs256(token, 'my-dev-secret').valid).toBe(true)
    expect(verifyJwtHs256(token, 'wrong-secret').valid).toBe(false)
    expect(verifyJwtHs256(`${parts.headerB64}.${parts.payloadB64}.`, 'my-dev-secret').valid).toBe(false)
  })
})

describe('Phase 3: WebSocket Persistence & Loopback RFC 6455 Client', () => {
  it('persists WebSocket frames per project in SQLite', () => {
    const db = new WirestoatDb(':memory:')
    try {
      const p = db.createProject('ws-proj')
      const frames: WsFrame[] = [
        { requestId: 'c1', seq: 1, direction: 'sent', opcode: 1, data: '{"ping":1}', size: 10, truncated: false, timestamp: 100 },
        { requestId: 'c1', seq: 2, direction: 'received', opcode: 1, data: '{"pong":1}', size: 10, truncated: false, timestamp: 101 }
      ]
      db.saveWsFrames(p.id, frames)
      expect(db.listWsFrames(p.id, 'c1')).toHaveLength(2)
      db.clearWsFrames(p.id)
      expect(db.listWsFrames(p.id)).toHaveLength(0)
    } finally {
      db.close()
    }
  })

  it('connects to a loopback WebSocket server, exchanges text and binary frames, and closes cleanly', async () => {
    const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
    const server = http.createServer()
    server.on('upgrade', (req, socket) => {
      const key = req.headers['sec-websocket-key'] as string
      const accept = createHash('sha1').update(`${key}${WS_GUID}`).digest('base64')
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\n' +
          'Upgrade: websocket\r\n' +
          'Connection: Upgrade\r\n' +
          `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
      )
      let buf = Buffer.alloc(0)
      socket.on('data', (chunk: Buffer) => {
        buf = Buffer.concat([buf, chunk])
        for (;;) {
          const frame = parseServerFrame(buf)
          if (!frame) break
          buf = buf.subarray(frame.consumed)
          if (frame.opcode === 0x1 || frame.opcode === 0x2) {
            const header = Buffer.from([0x80 | frame.opcode, frame.payload.length])
            socket.write(Buffer.concat([header, frame.payload]))
          } else if (frame.opcode === 0x8) {
            socket.end()
          }
        }
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as AddressInfo).port

    const received: WsFrame[] = []
    let resolveEcho!: () => void
    const echoSeen = new Promise<void>((r) => { resolveEcho = r })
    const mgr = new WsClientManager((ev) => {
      if (ev.frame?.direction === 'received') {
        received.push(ev.frame)
        if (received.length === 2) resolveEcho()
      }
    })

    try {
      const conn = await mgr.connect(`ws://127.0.0.1:${port}/chat`)
      expect(conn.status).toBe('open')
      mgr.send(conn.id, 'hello ws', false)
      mgr.send(conn.id, Buffer.from([1, 2, 3]).toString('base64'), true)
      await echoSeen
      expect(received[0].opcode).toBe(1)
      expect(received[0].data).toBe('hello ws')
      expect(received[1].opcode).toBe(2)
      expect(Buffer.from(received[1].data, 'base64')).toEqual(Buffer.from([1, 2, 3]))
      mgr.close(conn.id)
    } finally {
      mgr.closeAll()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it('rejects oversized Ping control frames, stops processing after Close, and strips URL credentials', async () => {
    const server = http.createServer()
    const sockets = new Set<import('node:stream').Duplex>()
    server.on('upgrade', (req, socket) => {
      sockets.add(socket)
      socket.once('close', () => sockets.delete(socket))
      if (req.url === '/denied') {
        socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 4\r\n\r\nnope')
        return
      }
      const key = String(req.headers['sec-websocket-key'] ?? '')
      const accept = createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')
      socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
      if (req.url === '/big-ping') {
        // Send a 200-byte Ping (>125 byte RFC 6455 control frame limit)
        const hdr = Buffer.from([0x89, 126, 0x00, 200])
        socket.write(Buffer.concat([hdr, Buffer.alloc(200, 0x41)]))
      } else if (req.url === '/close-then-ping') {
        // Send Close immediately followed by Ping in the same chunk (must not write after end)
        socket.write(Buffer.from([0x88, 0x02, 0x03, 0xe8, 0x89, 0x02, 0x68, 0x69]))
      }
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as AddressInfo).port

    const events: Array<{ status?: string; error?: string }> = []
    const mgr = new WsClientManager((ev) => {
      if (ev.connection) events.push({ status: ev.connection.status, error: ev.connection.error })
    })
    try {
      // Non-101 response rejects cleanly without leaking socket
      await expect(mgr.connect(`ws://127.0.0.1:${port}/denied`)).rejects.toThrow(/403/)

      // Oversized ping triggers protocol error
      const c1 = await mgr.connect(`ws://user:pass@127.0.0.1:${port}/big-ping`)
      expect(c1.url).toBe(`ws://127.0.0.1:${port}/big-ping`)
      await new Promise((r) => setTimeout(r, 40))
      expect(events.some((e) => e.status === 'error' && /control frame/i.test(e.error ?? ''))).toBe(true)

      // Close followed by Ping in same chunk closes cleanly without throwing ERR_STREAM_WRITE_AFTER_END
      const c2 = await mgr.connect(`ws://127.0.0.1:${port}/close-then-ping`)
      await new Promise((r) => setTimeout(r, 40))
      expect(mgr.list().find((x) => x.id === c2.id)?.status).toBe('closed')
    } finally {
      mgr.closeAll()
      for (const s of sockets) s.destroy()
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
})

describe('Phase 3: Automate Cookie Jar, Run History & 401 Session-Refresh Macro', () => {
  it('extracts Set-Cookie values and maintains a per-run cookie jar across steps', () => {
    const res: ReplayResponseSnapshot = {
      status: 200,
      statusText: 'OK',
      httpVersion: 'HTTP/1.1',
      headers: [
        ['Set-Cookie', 'sid=abc123; Path=/; HttpOnly'],
        ['Set-Cookie', 'csrf=tok99; Path=/']
      ],
      body: '{}',
      truncated: false,
      size: 2,
      mimeType: 'application/json'
    }
    expect(extractSetCookie(res, 'sid')).toBe('abc123')
    expect(extractValue({ name: 'c', source: 'cookie', expr: 'csrf' }, res)).toBe('tok99')

    const jar: SequenceCookieJar = new Map()
    collectSetCookies(res, 'https://api.example.com/login', jar)
    const nextReq = applyCookieJar(
      { method: 'GET', url: 'https://api.example.com/me', headers: [['Cookie', 'theme=dark']], body: '' },
      jar
    )
    const cookieHeader = nextReq.headers.find(([k]) => k.toLowerCase() === 'cookie')?.[1] ?? ''
    expect(cookieHeader).toContain('sid=abc123')
    expect(cookieHeader).toContain('csrf=tok99')
    expect(cookieHeader).toContain('theme=dark')
  })

  it('automatically runs a configured 401 refresh sequence in Repeater and retries with updated env', async () => {
    let tokenCalls = 0
    const server = http.createServer((req, res) => {
      res.setHeader('Content-Type', 'application/json')
      if (req.url === '/auth/refresh') {
        tokenCalls++
        res.end(JSON.stringify({ access_token: 'fresh-token-42' }))
        return
      }
      if (req.url === '/api/profile') {
        if (req.headers.authorization === 'Bearer fresh-token-42') {
          res.statusCode = 200
          res.end(JSON.stringify({ ok: true, user: 'alice' }))
        } else {
          res.statusCode = 401
          res.end(JSON.stringify({ error: 'expired' }))
        }
        return
      }
      res.statusCode = 404
      res.end('{}')
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as AddressInfo).port
    const db = new WirestoatDb(':memory:')

    try {
      const fakeUi: any = { isDestroyed: () => false, webContents: { isDestroyed: () => false, send: vi.fn(), isFocused: () => true, focus: () => {} } }
      const ctrl = new Controller(db, fakeUi, new NodeHttpEngine())
      ctrl.addScope(`127.0.0.1:${port}`, 'include')
      db.setEnv(ctrl.workspace.project.id, [{ name: 'api_token', value: 'expired-token', enabled: true }])

      const seq = db.createSequence(ctrl.workspace.project.id, 'Refresh Token')
      db.updateSequence(seq.id, {
        steps: [
          {
            id: 's1',
            name: 'Get fresh token',
            request: { method: 'POST', url: `http://127.0.0.1:${port}/auth/refresh`, headers: [], body: '' },
            extractions: [{ name: 'api_token', source: 'json', expr: 'access_token' }]
          }
        ]
      })

      const replay = await ctrl.createReplay({
        name: 'Profile',
        request: {
          method: 'GET',
          url: `http://127.0.0.1:${port}/api/profile`,
          headers: [['Authorization', 'Bearer {{api_token}}']],
          body: '',
          options: { refreshSequenceId: seq.id }
        }
      })

      const attempt = await ctrl.sendReplay(replay.id, replay.request)
      expect(tokenCalls).toBe(1)
      expect(attempt.response?.status).toBe(200)
      expect(JSON.parse(attempt.response!.body)).toEqual({ ok: true, user: 'alice' })
      expect(attempt.appliedRules).toContain('Refresh macro: Refresh Token')
      expect(ctrl.env().find((v) => v.name === 'api_token')?.value).toBe('fresh-token-42')
    } finally {
      db.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
})

describe('Phase 3: Parameterized Runner Generators, Transforms & Grep', () => {
  it('generates numeric, hex, and char lists and applies transform chains', () => {
    expect(generateNumbers(1, 5, 2, 3)).toEqual(['001', '003', '005'])
    expect(generateHexRange(10, 12, 1, 2)).toEqual(['0a', '0b', '0c'])
    expect(generateCharRange('a', 'd')).toEqual(['a', 'b', 'c', 'd'])

    const out = applyPayloadProcessors('admin', [
      { kind: 'prefix', arg: 'usr_' },
      { kind: 'uppercase' },
      { kind: 'base64UrlEncode' }
    ])
    expect(out).toBe('VVNSX0FETUlO')
  })

  it('evaluates Grep Match and Grep Extract rules against responses', () => {
    const res: ReplayResponseSnapshot = {
      status: 200,
      statusText: 'OK',
      httpVersion: 'HTTP/1.1',
      headers: [['X-Request-Id', 'req-778']],
      body: '{"user":"alice","email":"alice@example.com"}',
      truncated: false,
      size: 44,
      mimeType: 'application/json'
    }
    const matches = evaluateGrepMatches(res, [
      { id: 'm1', label: 'HasEmail', pattern: 'EXAMPLE.COM', ignoreCase: true },
      { id: 'm2', label: 'ReqId', pattern: 'req-\\d+', regex: true },
      { id: 'm3', label: 'Miss', pattern: 'not-present' }
    ])
    expect(matches).toEqual({ m1: true, m2: true, m3: false })

    const extracts = evaluateGrepExtracts(res, [
      { id: 'e1', label: 'Email', pattern: '"email":"([^"]+)"' },
      { id: 'e2', label: 'Req', pattern: 'X-Request-Id:\\s*(\\S+)' }
    ])
    expect(extracts).toEqual({ e1: 'alice@example.com', e2: 'req-778' })
  })
})
