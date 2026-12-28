import http from 'node:http'
import type { AddressInfo } from 'node:net'
import zlib from 'node:zlib'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { sendRequest } from '../src/main/replay/httpClient'
import { WsClientManager } from '../src/main/replay/wsClient'
import { LocalProxyServer } from '../src/main/proxy/localProxy'
import { runDecoderStep, runDecoderStepAsync } from '../src/main/decoder/crypto'
import { WirestoatDb } from '../src/main/db/database'
import { TrafficStore } from '../src/main/capture/trafficStore'
import { Controller } from '../src/main/controller'
import { urlMatchesScope } from '../src/shared/scope'
import { parsePayloads } from '../src/shared/intruder'
import { collectSetCookies, applyCookieJar, sanitizeSteps, type SequenceCookieJar } from '../src/shared/sequence'
import { redactText } from '../src/shared/redaction'
import { normalizePolledCallbacks } from '../src/shared/oast'
import { runSyncTransform } from '../src/shared/decode'
import { applyRules, sanitizeRules } from '../src/shared/rules'
import { DEFAULT_AUTHZ_CONFIG, evaluateAuthzCell } from '../src/shared/authz'
import { parseOpenApi } from '../src/shared/openapi'
import { parseHar, parseCurl } from '../src/shared/importExport'
import { parseIntrospection, buildSampleOperation } from '../src/shared/graphql'
import { parseQuery, matchesQuery } from '../src/shared/filter'
import { buildQueryString } from '../src/shared/http'
import { parseRawResponse } from '../src/shared/intercept'
import { buildSites } from '../src/shared/sites'
import { remapExport } from '../src/shared/transfer'
import { makeRequest } from './helpers'

vi.mock('electron', () => ({
  session: {},
  dialog: {},
  BaseWindow: class {},
  BrowserWindow: class {},
  WebContentsView: class {},
  Menu: {},
  clipboard: {}
}))

const listen = (server: http.Server): Promise<number> =>
  new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)))

const close = (server: http.Server): Promise<void> =>
  new Promise((resolve) => {
    server.closeAllConnections?.()
    server.close(() => resolve())
  })

describe('QA Audit Regressions', () => {
  it('strips custom auth headers on cross-origin redirect and enforces canFollowUrl', async () => {
    const seenHeaders: Record<string, string | undefined>[] = []
    const target = http.createServer((req, res) => {
      seenHeaders.push({
        authorization: req.headers['authorization'],
        xSessionToken: req.headers['x-session-token'] as string | undefined,
        xApiKey: req.headers['x-api-key'] as string | undefined,
        xKeep: req.headers['x-keep'] as string | undefined
      })
      res.end('target-ok')
    })
    const targetPort = await listen(target)

    const source = http.createServer((req, res) => {
      if (req.url === '/redir') {
        res.statusCode = 302
        res.setHeader('Location', `http://127.0.0.1:${targetPort}/secret`)
        res.setHeader('Set-Cookie', 'sid=login123; Path=/')
        res.end()
        return
      }
      res.end('src-ok')
    })
    const sourcePort = await listen(source)

    try {
      const hops: string[] = []
      const res = await sendRequest(
        {
          method: 'GET',
          url: `http://127.0.0.1:${sourcePort}/redir`,
          headers: [
            ['Authorization', 'Bearer topsecret'],
            ['X-Session-Token', 'sess-secret'],
            ['X-Api-Key', 'key-secret'],
            ['X-Keep', 'public']
          ],
          body: ''
        },
        {
          followRedirects: true,
          onRedirectHop: (_resp, fromUrl, _nextUrl, nextHeaders) => {
            hops.push(fromUrl)
            return nextHeaders
          }
        }
      )
      expect(res.response?.body).toBe('target-ok')
      expect(hops).toEqual([`http://127.0.0.1:${sourcePort}/redir`])
      expect(seenHeaders.length).toBe(1)
      expect(seenHeaders[0].authorization).toBeUndefined()
      expect(seenHeaders[0].xSessionToken).toBeUndefined()
      expect(seenHeaders[0].xApiKey).toBeUndefined()
      expect(seenHeaders[0].xKeep).toBe('public')

      // canFollowUrl stops at the out-of-scope redirect boundary without requesting target again
      const blocked = await sendRequest(
        {
          method: 'GET',
          url: `http://127.0.0.1:${sourcePort}/redir`,
          headers: [],
          body: ''
        },
        {
          followRedirects: true,
          canFollowUrl: (u) => new URL(u).port === String(sourcePort)
        }
      )
      expect(blocked.response?.status).toBe(302)
      expect(seenHeaders.length).toBe(1) // target was NOT hit a second time!
    } finally {
      await close(source)
      await close(target)
    }
  })

  it('re-assembles RFC 6455 fragmented WebSocket frames and aborts in-flight handshakes', async () => {
    const server = http.createServer()
    const sockets = new Set<import('node:stream').Duplex>()
    server.on('upgrade', (req, socket) => {
      sockets.add(socket)
      socket.on('close', () => sockets.delete(socket))
      if (req.url === '/hang') return // never answer handshake
      const key = req.headers['sec-websocket-key'] as string
      const accept = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\n' +
          'Upgrade: websocket\r\n' +
          'Connection: Upgrade\r\n' +
          `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
      )
      // Send a 2-part fragmented text message: "hello " (FIN=0, op=1) + "world" (FIN=1, op=0)
      const p1 = Buffer.from('hello ')
      const p2 = Buffer.from('world')
      const f1 = Buffer.concat([Buffer.from([0x01, p1.length]), p1])
      const f2 = Buffer.concat([Buffer.from([0x80, p2.length]), p2])
      socket.write(Buffer.concat([f1, f2]))
    })
    const port = await listen(server)
    const frames: string[] = []
    const mgr = new WsClientManager((ev) => {
      if (ev.frame) frames.push(ev.frame.data)
    })

    try {
      const conn = await mgr.connect(`ws://127.0.0.1:${port}/frag`)
      for (let i = 0; i < 40 && frames.length === 0; i++) await new Promise((r) => setTimeout(r, 15))
      expect(frames).toEqual(['hello world'])
      mgr.close(conn.id)

      // Abort a hanging handshake immediately on closeAll() — must reject promptly, never hang
      const hanging = mgr.connect(`ws://127.0.0.1:${port}/hang`)
      await new Promise((r) => setTimeout(r, 20))
      expect(mgr.list().some((c) => c.status === 'connecting')).toBe(true)
      mgr.closeAll()
      await expect(hanging).rejects.toThrow(/closed/i)
    } finally {
      mgr.closeAll()
      for (const s of sockets) s.destroy()
      await close(server)
    }
  })

  it('local proxy decompresses gzip responses for capture and reverts enabled on bind failure', async () => {
    const upstream = http.createServer((_req, res) => {
      const gz = zlib.gzipSync(Buffer.from('{"hello":"decompressed"}'))
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip', 'Content-Length': String(gz.length) })
      res.end(gz)
    })
    const upPort = await listen(upstream)

    const dir = mkdtempSync(join(tmpdir(), 'wirestoat-qa-proxy-'))
    const captured: { req: any; body?: any }[] = []
    const states: any[] = []
    const proxy = new LocalProxyServer(dir, {
      defaultSessionId: () => 's1',
      isInScope: () => true,
      ignoreTlsErrors: () => true,
      onRequest: (req, body) => captured.push({ req, body }),
      onStateChange: (st) => states.push(st)
    })

    try {
      const probe = http.createServer()
      const freePort = await listen(probe)
      await close(probe)

      const started = await proxy.applyConfig({ enabled: true, host: '127.0.0.1', port: freePort, mitmTls: false })
      expect(started.running).toBe(true)

      await new Promise<void>((resolve, reject) => {
        const req = http.request(
          { host: '127.0.0.1', port: freePort, path: `http://127.0.0.1:${upPort}/gz`, method: 'GET' },
          (res) => {
            res.resume()
            res.on('end', resolve)
          }
        )
        req.on('error', reject)
        req.end()
      })

      for (let i = 0; i < 40 && captured.length === 0; i++) await new Promise((r) => setTimeout(r, 15))
      expect(captured.length).toBe(1)
      expect(captured[0].body?.body).toBe('{"hello":"decompressed"}')
      expect(captured[0].body?.base64Encoded).toBe(false)

      // Bind conflict reverts enabled: false and notifies listener
      const blocker = http.createServer()
      const busyPort = await listen(blocker)
      try {
        const proxy2 = new LocalProxyServer(dir, {
          defaultSessionId: () => 's1',
          isInScope: () => true,
          ignoreTlsErrors: () => true,
          onRequest: () => {},
          onStateChange: (s) => states.push(s)
        })
        await expect(proxy2.applyConfig({ enabled: true, host: '127.0.0.1', port: busyPort, mitmTls: false })).rejects.toThrow()
        expect(proxy2.state().enabled).toBe(false)
        expect(proxy2.state().running).toBe(false)
        expect(proxy2.state().error).toBeTruthy()
      } finally {
        await close(blocker)
      }
    } finally {
      await proxy.stop()
      rmSync(dir, { recursive: true, force: true })
      await close(upstream)
    }
  })

  it('enforces scope default ports, filter = values, buildQueryString {{var}}, and OpenAPI $ref/form/relative server', () => {
    expect(urlMatchesScope('example.com:443', 'https://example.com/api')).toBe(true)
    expect(urlMatchesScope('example.com:80', 'http://example.com/api')).toBe(true)
    expect(urlMatchesScope('example.com:8443', 'https://example.com/api')).toBe(false)
    expect(urlMatchesScope('example.com:8443', 'https://example.com:8443/api')).toBe(true)

    const query = parseQuery('header:x-sig=abc=def==')
    expect(matchesQuery(makeRequest({ headers: [['X-Sig', 'abc=def==']] }), query, {})).toBe(true)

    expect(buildQueryString([['token', '{{auth_token}}'], ['q', 'a b']])).toBe('token={{auth_token}}&q=a%20b')

    const items = parseOpenApi({
      openapi: '3.0.0',
      info: { title: 'Demo' },
      servers: [{ url: '/api/v1' }],
      components: {
        schemas: {
          Login: {
            type: 'object',
            properties: { user: { type: 'string', example: 'alice' }, pass: { type: 'string', example: 's3cr3t' } }
          }
        }
      },
      paths: {
        '/login': {
          post: {
            requestBody: {
              content: {
                'application/x-www-form-urlencoded': { schema: { $ref: '#/components/schemas/Login' } }
              }
            }
          }
        }
      }
    })
    expect(items[0].request.url).toBe('https://api.example.com/api/v1/login')
    expect(items[0].request.headers).toContainEqual(['Content-Type', 'application/x-www-form-urlencoded'])
    expect(items[0].request.body).toBe('user=alice&pass=s3cr3t')
  })

  it('handles Intruder CRLF payloads, SSTI isolation, and Sniper selective URL encoding', async () => {
    expect(parsePayloads('one\r\ntwo\r\nthree\r\n')).toEqual(['one', 'two', 'three'])

    const sentUrls: string[] = []
    const sentBodies: string[] = []
    const c: any = Object.assign(Object.create(Controller.prototype), {
      workspace: { project: { id: 'p1' }, scope: [{ id: 's1', pattern: 'target.test', enabled: true, kind: 'include' }] },
      env: () => [{ name: 'secret', value: 'LEAKED_ENV', enabled: true }],
      rules: () => [],
      scopedTransportOptions: () => ({}),
      send: () => {},
      db: { saveIntruderRun: vi.fn(), listReplays: () => [] },
      engine: {
        send: async (req: any) => {
          sentUrls.push(req.url)
          sentBodies.push(req.body)
          return {
            durationMs: 1,
            response: {
              status: 200,
              statusText: 'OK',
              httpVersion: 'HTTP/1.1',
              headers: [],
              body: 'ok',
              size: 2,
              truncated: false,
              mimeType: 'text/plain'
            }
          }
        }
      }
    })
    c.intruderRun = { id: 'r1', cancel: false, abort: new AbortController() }
    await c.runIntruder('r1', 'rep1', {
      rawTemplate: 'POST /items?a=§1§&b=§keep raw§ HTTP/1.1\r\nHost: target.test\r\n\r\nstatic={{secret}}&inject=§x§',
      baseUrl: 'https://target.test/',
      mode: 'sniper',
      lists: [['{{secret}} & 1']],
      encode: true,
      delayMs: 0
    })
    // Position 0 gets encoded payload; position 1 keeps un-encoded marker default (not double-encoded); static {{secret}} resolves once, injected {{secret}} does NOT expand!
    expect(sentUrls.length).toBe(3)
    expect(sentUrls[0]).toContain('a=%7B%7Bsecret%7D%7D%20%26%201')
    expect(sentUrls[0]).toContain('b=keep raw')
    expect(sentBodies[2]).toBe('static=LEAKED_ENV&inject=%7B%7Bsecret%7D%7D%20%26%201')
  })

  it('handles Sequence cookie jar Expires/Domain/host-only, multi-Cookie headers, and sanitizeSteps fields', () => {
    const jar: SequenceCookieJar = new Map()
    collectSetCookies(
      {
        status: 200,
        statusText: 'OK',
        httpVersion: 'HTTP/1.1',
        headers: [
          ['Set-Cookie', 'hostonly=1; Path=/'],
          ['Set-Cookie', 'sub=2; Domain=example.com; Path=/'],
          ['Set-Cookie', 'evil=3; Domain=other.com; Path=/'],
          ['Set-Cookie', 'expired=4; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/']
        ],
        body: '',
        size: 0,
        truncated: false,
        mimeType: 'text/plain'
      },
      'https://app.example.com/login',
      jar
    )
    expect(jar.get('app.example.com')?.get('hostonly')).toBe('1')
    expect(jar.get('.example.com')?.get('sub')).toBe('2')
    expect(jar.get('.other.com')).toBeUndefined()
    expect(jar.get('app.example.com')?.get('expired')).toBeUndefined()

    // On sibling host api.example.com, host-only cookie must NOT be sent, domain cookie IS sent
    const applied = applyCookieJar(
      {
        method: 'GET',
        url: 'https://api.example.com/me',
        headers: [['Cookie', 'a=1'], ['Cookie', 'b=2']],
        body: ''
      },
      jar
    )
    const cookieHeaders = applied.headers.filter(([k]) => k.toLowerCase() === 'cookie')
    expect(cookieHeaders.length).toBe(1)
    expect(cookieHeaders[0][1]).toContain('a=1')
    expect(cookieHeaders[0][1]).toContain('b=2')
    expect(cookieHeaders[0][1]).toContain('sub=2')
    expect(cookieHeaders[0][1]).not.toContain('hostonly=1')

    const sanitized = sanitizeSteps([
      {
        id: 'st1',
        name: 'Login',
        request: {
          method: 'POST',
          url: 'https://app.example.com/login',
          headers: [['Content-Type', 'application/octet-stream'], [123, 'bad']],
          body: '',
          bodyBase64: 'AQID',
          target: { protocol: 'https:', host: '127.0.0.1', port: 8443 },
          options: { followRedirects: false, http2: true }
        },
        extractions: []
      }
    ])
    expect(sanitized[0].request.bodyBase64).toBe('AQID')
    expect(sanitized[0].request.target).toEqual({ protocol: 'https:', host: '127.0.0.1', port: 8443 })
    expect(sanitized[0].request.headers).toEqual([['Content-Type', 'application/octet-stream']])
    expect(sanitized[0].request.options).toEqual({ followRedirects: false, http2: true })
  })

  it('redacts custom auth headers, unsigned JWTs, and preserves Set-Cookie attributes', () => {
    const raw = [
      'X-Session-Token: secret-session-999',
      'X-Amz-Security-Token: aws-tok-xyz',
      'Set-Cookie: sid=supersecret; HttpOnly; Secure; Path=/',
      'Token: eyJhbGciOiJub25lIn0.eyJzdWIiOiIxMjM0NTY3ODkwIn0.'
    ].join('\n')
    const { text, count } = redactText(raw)
    expect(text).not.toContain('secret-session-999')
    expect(text).not.toContain('aws-tok-xyz')
    expect(text).not.toContain('supersecret')
    expect(text).toContain('HttpOnly; Secure; Path=/')
    expect(text).not.toContain('eyJhbGciOiJub25lIn0')
    expect(count).toBeGreaterThanOrEqual(4)
  })

  it('handles decoder edge cases, OAST dedup/timestamps, rules Host rewrite, HAR/cURL, GraphQL depth, Authz 5xx, and binary raw responses', async () => {
    expect(runSyncTransform('htmlDecode', '&#999999999; &#x110000; &#65;')).toBe('&#999999999; &#x110000; A')
    expect(runSyncTransform('unicodeEncode', '😀')).toBe('\\ud83d\\ude00')
    expect(runSyncTransform('jsonUnescape', 'a\\\\"b')).toBe('a\\"b')
    expect(await runDecoderStepAsync('sha256', 'hello')).toBe(runDecoderStep('sha256', 'hello'))

    const [cb1] = normalizePolledCallbacks(
      [{ protocol: 'http', 'full-id': 'abc', timestamp: 1700000000, 'raw-request': 'GET /' }],
      []
    )
    const [cb2] = normalizePolledCallbacks(
      [{ protocol: 'dns', 'full-id': 'other', timestamp: 1700000001 }, { protocol: 'http', 'full-id': 'abc', timestamp: 1700000000, 'raw-request': 'GET /' }],
      []
    ).slice(1)
    expect(cb1?.id).toBe(cb2?.id)
    expect(cb1?.timestamp).toBe(1700000000 * 1000)

    const rules = sanitizeRules([
      {
        id: 'r1',
        name: 'rewrite',
        enabled: true,
        live: false,
        match: { host: '', pathContains: '', methods: [] },
        actions: [
          { type: 'rewriteUrl', name: 'old.test', value: 'new.test:8443', regex: false },
          { type: 'replaceRequestBody', name: '  foo  ', value: 'bar', regex: false }
        ]
      }
    ])
    expect(rules[0].actions[1].name).toBe('  foo  ')
    const applied = applyRules(
      { method: 'GET', url: 'https://old.test/path', headers: [['Host', 'old.test']], body: '  foo  ' },
      rules
    )
    expect(applied.request.url).toBe('https://new.test:8443/path')
    expect(applied.request.headers.find(([k]) => k.toLowerCase() === 'host')?.[1]).toBe('new.test:8443')
    expect(applied.request.body).toBe('bar')

    expect(
      evaluateAuthzCell(
        { status: 200, size: 100, body: '{"ok":true}' },
        {
          response: {
            status: 500,
            statusText: 'Internal Server Error',
            httpVersion: 'HTTP/1.1',
            headers: [],
            body: 'Internal Server Error',
            size: 21,
            truncated: false,
            mimeType: 'text/plain'
          }
        },
        DEFAULT_AUTHZ_CONFIG.detector
      ).verdict
    ).toBe('inconclusive')

    const harRes = parseHar(
      {
        log: {
          entries: [
            {
              request: { method: 'GET', url: 'https://app.test/a', headers: [] },
              response: {
                status: 200,
                headers: [],
                content: { mimeType: 'application/json', text: Buffer.from('{"a":1}').toString('base64'), encoding: 'base64' }
              }
            }
          ]
        }
      },
      { sessionId: 's1', isInScope: () => true, newId: () => 'har-1' }
    )
    expect(harRes.bodies.get('har-1')).toMatchObject({ body: '{"a":1}', base64Encoded: false, size: 7 })

    const curlReq = parseCurl("curl -G 'https://app.test/search' --data-urlencode 'q=a b'")
    expect(curlReq.url).toBe('https://app.test/search?q=a%20b')

    const schema = parseIntrospection(
      {
        data: {
          __schema: {
            queryType: { name: 'Query' },
            types: [
              { kind: 'OBJECT', name: 'Query', fields: [{ name: 'node', args: [], type: { kind: 'OBJECT', name: 'Node' } }] },
              { kind: 'OBJECT', name: 'Node', fields: [{ name: 'child', args: [], type: { kind: 'OBJECT', name: 'Node' } }] }
            ]
          }
        }
      },
      'https://app.test/graphql'
    )
    const op = buildSampleOperation(schema, 'query', 'node')
    expect(op.query).toContain('__typename')

    const parsedBin = parseRawResponse('HTTP/1.1 200 OK\r\nContent-Type: image/png\r\n\r\nAQID', {
      status: 200,
      statusText: 'OK',
      headers: [],
      body: 'AQID',
      base64Encoded: true
    })
    expect(parsedBin.base64Encoded).toBe(true)

    const sites = buildSites([makeRequest({ url: 'http://plain.local/x', host: 'plain.local' })], [])
    expect(sites[0].scheme).toBe('http')
  })

  it('preserves traffic annotations on upsert, clears Finding severity in SQLite, and preserves full project export/import', () => {
    const db = new WirestoatDb(':memory:')
    try {
      const p = db.createProject('QA Export')
      const req1 = makeRequest({ id: 'req-1', url: 'http://app.test/1', host: 'app.test' })
      const req2 = makeRequest({ id: 'req-2', url: 'http://app.test/2', host: 'app.test', redirectedFrom: 'req-1' })
      db.saveRequests(p.id, [req1, req2])
      db.saveWsFrames(p.id, [{ requestId: 'req-1', seq: 1, timestamp: 1, direction: 'sent', opcode: 1, data: 'hi', size: 2, truncated: false }])
      db.saveAuthzEntry(p.id, {
        id: 'az-1',
        sourceRequestId: 'req-1',
        timestamp: 1,
        method: 'GET',
        url: 'http://app.test/1',
        host: 'app.test',
        path: '/1',
        baselineSessionId: 's1',
        baselineSessionName: 'Admin',
        baselineStatus: 200,
        baselineSize: 10,
        baselineRequest: { method: 'GET', url: 'http://app.test/1', headers: [], body: '' },
        cells: [],
        overall: 'inconclusive'
      })
      const finding = db.createFinding(p.id, 'F1', [{ kind: 'authz', entryId: 'az-1', summary: 'Authz ev' }])
      db.updateFinding(finding.id, { severity: 'High' })
      expect(db.listFindings(p.id)[0].severity).toBe('High')
      db.updateFinding(finding.id, { severity: null })
      expect(db.listFindings(p.id)[0].severity).toBeUndefined()

      // TrafficStore preserves annotations on live upsert
      const store = new TrafficStore({ send: () => {}, persist: () => {} })
      store.reset([])
      store.upsert(req1)
      store.annotate('req-1', { color: 'red', note: 'keep me' })
      store.upsert({ ...req1, response: { status: 201, statusText: 'Created', headers: [], mimeType: 'text/plain', protocol: 'http/1.1', fromCache: false, size: 0 } })
      expect(store.get('req-1')?.tagColor).toBe('red')
      expect(store.get('req-1')?.note).toBe('keep me')

      // Export & import preserves authzEntries, wsFrames, redirectedFrom & remaps IDs
      const exported = db.exportProject(p.id)
      expect(exported.authzEntries?.length).toBe(1)
      expect(exported.wsFrames?.length).toBe(1)
      const remapped = remapExport(exported, 'p-new', randomUUID)
      expect(remapped.requests[1].redirectedFrom).toBe(remapped.requests[0].id)
      const imported = db.importProject(exported)
      expect(db.listAuthzEntries(imported.id).length).toBe(1)
      expect(db.listWsFrames(imported.id).length).toBe(1)
      const impFinding = db.listFindings(imported.id)[0]
      expect(impFinding.evidence[0].kind).toBe('authz')
      if (impFinding.evidence[0].kind === 'authz') {
        expect(impFinding.evidence[0].entryId).toBe(db.listAuthzEntries(imported.id)[0].id)
      }
    } finally {
      db.close()
    }
  })
})
