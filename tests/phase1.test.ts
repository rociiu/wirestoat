import http from 'node:http'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { isInScope, normalizeScopePattern, urlMatchesScope } from '@shared/scope'
import { parseRawRequest, toFetch, toFfuf, toPythonRequests } from '@shared/http'
import { applyRules, type Rule } from '@shared/rules'
import { observe } from '@shared/observations'
import { buildHar, parseCurl, parseHar } from '@shared/importExport'
import type { NetworkRequest, ScopeRule } from '@shared/types'
import { sendRequest } from '../src/main/replay/httpClient'
import { WirestoatDb } from '../src/main/db/database'
import { makeRequest } from './helpers'

const scopeRule = (pattern: string, kind: 'include' | 'exclude' = 'include'): ScopeRule => ({
  id: pattern,
  projectId: 'p',
  pattern,
  kind,
  enabled: true
})

describe('Phase 1 — path, scheme, and regex scope rules', () => {
  it('supports host + path prefix and glob exclusions', () => {
    const rules = [scopeRule('*.example.com/api/*'), scopeRule('*.example.com/api/logout*', 'exclude')]
    expect(isInScope(rules, 'https://app.example.com/api/orders/1')).toBe(true)
    expect(isInScope(rules, 'https://app.example.com/marketing')).toBe(false)
    expect(isInScope(rules, 'https://app.example.com/api/logout')).toBe(false)
    expect(isInScope(rules, 'https://app.example.com/api/logout?next=/')).toBe(false)
  })

  it('supports scheme-scoped rules and regex rules', () => {
    const httpsOnly = [scopeRule('https://example.com/admin')]
    expect(isInScope(httpsOnly, 'https://example.com/admin/users')).toBe(true)
    expect(isInScope(httpsOnly, 'http://example.com/admin/users')).toBe(false)

    const regexRules = [scopeRule('re:^https://api\\.example\\.com/v[12]/')]
    expect(isInScope(regexRules, 'https://api.example.com/v1/items')).toBe(true)
    expect(isInScope(regexRules, 'https://api.example.com/v2/items')).toBe(true)
    expect(isInScope(regexRules, 'https://api.example.com/v3/items')).toBe(false)
    expect(urlMatchesScope('re:[invalid(', 'https://example.com/')).toBe(false)
    expect(normalizeScopePattern('  HTTPS://API.Example.com/V1/Users#frag  ')).toBe('https://api.example.com/V1/Users')
  })
})

describe('Phase 1 — Rules {{vars}} resolution & observations CORS guard', () => {
  it('substitutes {{vars}} inside rule actions and enforces strict mode', () => {
    const rule: Rule = {
      id: 'r1',
      name: 'Bounty header',
      enabled: true,
      live: true,
      match: { host: '*.example.com', pathContains: '', methods: [] },
      actions: [{ type: 'setHeader', name: 'X-Bug-Bounty', value: 'hacker-{{handle}}' }]
    }
    const req = { method: 'GET', url: 'https://api.example.com/me', headers: [], body: '' }
    const ok = applyRules(req, [rule], { env: [{ name: 'handle', value: 'alice', enabled: true }], strictVars: true })
    expect(ok.request.headers).toContainEqual(['X-Bug-Bounty', 'hacker-alice'])
    expect(ok.applied).toEqual(['Bounty header: set X-Bug-Bounty'])

    expect(() => applyRules(req, [rule], { env: [], strictVars: true })).toThrow(/Undefined variable/)
    // Non-strict (live browser traffic) never throws on missing var
    const liveRes = applyRules(req, [rule], { env: [], strictVars: false })
    expect(liveRes.request.headers).toContainEqual(['X-Bug-Bounty', 'hacker-{{handle}}'])
  })

  it('does not crash observations() on malformed reflected Origin headers', () => {
    const badCors: NetworkRequest = makeRequest({
      url: 'https://api.example.com/me',
      host: 'api.example.com',
      headers: [['Origin', 'not-a-valid-url']],
      response: {
        status: 200,
        statusText: 'OK',
        protocol: 'http/1.1',
        headers: [
          ['Access-Control-Allow-Origin', 'not-a-valid-url'],
          ['Access-Control-Allow-Credentials', 'true']
        ],
        mimeType: 'application/json',
        fromCache: false
      }
    })
    const list = observe([badCors])
    expect(list.some((o) => o.key.startsWith('cors-reflect@'))).toBe(true)
  })
})

describe('Phase 1 — cURL import, HAR import, and multi-format code export', () => {
  it('parses complex multiline cURL commands', () => {
    const cmd = `curl -X PATCH 'https://api.example.com/v1/users/42' \\
      -H 'Authorization: Bearer tok_123' \\
      -b 'sid=abc' \\
      --json '{"role":"admin"}' \\
      -k -L --http2`
    const parsed = parseCurl(cmd)
    expect(parsed.method).toBe('PATCH')
    expect(parsed.url).toBe('https://api.example.com/v1/users/42')
    expect(parsed.headers).toContainEqual(['Authorization', 'Bearer tok_123'])
    expect(parsed.headers).toContainEqual(['Cookie', 'sid=abc'])
    expect(parsed.headers).toContainEqual(['Content-Type', 'application/json'])
    expect(parsed.body).toBe('{"role":"admin"}')
    expect(parsed.options).toEqual({ ignoreTlsErrors: true, followRedirects: true, http2: true })
  })

  it('parses cURL -G query data and -u basic auth', () => {
    const parsed = parseCurl(`curl -G -u alice:secret -d 'a=1' -d 'b=2' https://example.com/search`)
    expect(parsed.method).toBe('GET')
    expect(parsed.url).toBe('https://example.com/search?a=1&b=2')
    expect(parsed.headers).toContainEqual(['Authorization', `Basic ${Buffer.from('alice:secret').toString('base64')}`])
    expect(parsed.body).toBe('')
  })

  it('imports HAR 1.2 entries with bodies and scope evaluation', () => {
    let seq = 0
    const har = {
      log: {
        version: '1.2',
        entries: [
          {
            startedDateTime: '2026-10-06T10:00:00.000Z',
            time: 42,
            request: {
              method: 'POST',
              url: 'https://api.example.com/orders',
              headers: [{ name: 'Content-Type', value: 'application/json' }],
              postData: { text: '{"item":1}' }
            },
            response: {
              status: 201,
              statusText: 'Created',
              httpVersion: 'HTTP/2',
              headers: [{ name: 'Content-Type', value: 'application/json' }],
              content: { size: 11, mimeType: 'application/json', text: '{"id":1001}' }
            }
          }
        ]
      }
    }
    const res = parseHar(har, { sessionId: 's1', isInScope: (u) => u.includes('example.com'), newId: () => `id-${++seq}` })
    expect(res.requests).toHaveLength(1)
    expect(res.requests[0].inScope).toBe(true)
    expect(res.requests[0].source).toBe('import')
    expect(res.requests[0].postData).toBe('{"item":1}')
    expect(res.bodies.get('id-1')?.body).toBe('{"id":1001}')

    // M-14 cURL edge cases: single-quoted backslash-newline, --flag=val, attached flags, additive -b, empty -d "", -F/-w/--cert skipping, header ; and :
    const edgeCurl = parseCurl(
      `curl -F 'file=@a.png' --cert client.pem -w '%{http_code}' --header='X-One: 1' -H'X-Drop: old' -H 'X-Drop:' -H 'X-Empty;' -b 'a=1' -b 'b=2' -d '' https://api.test/submit`
    )
    expect(edgeCurl.url).toBe('https://api.test/submit')
    expect(edgeCurl.method).toBe('POST')
    expect(edgeCurl.headers).toContainEqual(['X-One', '1'])
    expect(edgeCurl.headers).toContainEqual(['X-Empty', ''])
    expect(edgeCurl.headers.some(([k]) => k === 'X-Drop')).toBe(false)
    expect(edgeCurl.headers).toContainEqual(['Cookie', 'a=1; b=2'])

    const quotedSlash = parseCurl(`curl -d 'line1\\\nline2' https://api.test/raw`)
    expect(quotedSlash.body).toBe('line1\\\nline2')

    // M-14 HAR edge cases: postData.params, wss://, invalid timestamps in buildHar
    const har2 = parseHar(
      {
        log: {
          entries: [
            {
              request: {
                method: 'POST',
                url: 'https://api.test/form',
                headers: [],
                postData: { params: [{ name: 'k', value: 'a b' }] }
              },
              response: { status: 200, headers: [], content: { text: 'ok' } }
            },
            {
              request: { method: 'GET', url: 'wss://api.test/socket', headers: [] },
              response: { status: 101, headers: [], content: {} }
            }
          ]
        }
      },
      { sessionId: 's1', isInScope: () => true, newId: () => `id-${++seq}` }
    )
    expect(har2.requests).toHaveLength(2)
    expect(har2.requests[0].postData).toBe('k=a%20b')
    expect(har2.requests[1].resourceType).toBe('WebSocket')
    expect(() => buildHar([{ ...har2.requests[0], timestamp: Number.NaN }], () => undefined)).not.toThrow()
  })

  it('exports Python requests, fetch, and ffuf respecting decoupled target', () => {
    const req = {
      method: 'POST',
      url: 'https://victim.test/reset',
      target: { protocol: 'https:' as const, host: '10.0.0.5', port: 8443 },
      headers: [['Host', 'evil.test'], ['Content-Type', 'application/json']] as Array<[string, string]>,
      body: '{"email":"a@b.c"}',
      options: { ignoreTlsErrors: true, followRedirects: true }
    }
    expect(toPythonRequests(req)).toContain('https://10.0.0.5:8443/reset')
    expect(toPythonRequests(req)).toContain('verify=False')
    expect(toFetch(req)).toContain('https://10.0.0.5:8443/reset')
    expect(toFfuf(req)).toContain("ffuf -u 'https://10.0.0.5:8443/reset'")
    expect(toFfuf(req)).toContain("'Host: evil.test'")
  })
})

describe('Phase 1 — HTTP transport (Host decoupling, redirects, binary, proxy, DB persistence)', () => {
  let targetServer: http.Server
  let targetPort: number
  let proxyServer: http.Server
  let proxyPort: number
  let proxyHits = 0

  beforeAll(async () => {
    targetServer = http.createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (c: Buffer) => chunks.push(c))
      req.on('end', () => {
        const body = Buffer.concat(chunks)
        if (req.url === '/echo-host') {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ host: req.headers.host, path: req.url }))
          return
        }
        if (req.url === '/echo-binary') {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ hex: body.toString('hex') }))
          return
        }
        if (req.url === '/redir-1') {
          res.writeHead(302, { Location: '/redir-2' })
          res.end('hop1')
          return
        }
        if (req.url === '/redir-2') {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ method: req.method, auth: req.headers.authorization ?? null }))
          return
        }
        res.writeHead(200, { 'Content-Type': 'text/plain' })
        res.end('ok')
      })
    })
    await new Promise<void>((r) => targetServer.listen(0, '127.0.0.1', () => r()))
    targetPort = (targetServer.address() as { port: number }).port

    proxyServer = http.createServer((req, res) => {
      proxyHits++
      const targetUrl = new URL(req.url!)
      const fwd = http.request(
        {
          host: targetUrl.hostname,
          port: Number(targetUrl.port) || 80,
          path: targetUrl.pathname + targetUrl.search,
          method: req.method,
          headers: { ...req.headers, 'x-via-proxy': 'yes' }
        },
        (up) => {
          res.writeHead(up.statusCode ?? 200, up.headers)
          up.pipe(res)
        }
      )
      req.pipe(fwd)
    })
    await new Promise<void>((r) => proxyServer.listen(0, '127.0.0.1', () => r()))
    proxyPort = (proxyServer.address() as { port: number }).port
  })

  afterAll(async () => {
    await Promise.all([
      new Promise<void>((r) => targetServer.close(() => r())),
      new Promise<void>((r) => proxyServer.close(() => r()))
    ])
  })

  it('decouples TCP target from edited Host header', async () => {
    const pinned = { protocol: 'http:' as const, host: '127.0.0.1', port: targetPort }
    const parsed = parseRawRequest('GET /echo-host HTTP/1.1\nHost: evil.attacker.test\n\n', `http://127.0.0.1:${targetPort}/`, {
      preserveTarget: pinned
    })
    expect(parsed.target).toEqual(pinned)
    const sent = await sendRequest(parsed)
    expect(sent.error).toBeUndefined()
    expect(JSON.parse(sent.response!.body)).toEqual({ host: 'evil.attacker.test', path: '/echo-host' })
  })

  it('follows redirects when enabled and records hop chain', async () => {
    const noFollow = await sendRequest({
      method: 'POST',
      url: `http://127.0.0.1:${targetPort}/redir-1`,
      headers: [['Authorization', 'Bearer tok']],
      body: 'hi'
    })
    expect(noFollow.response?.status).toBe(302)
    expect(noFollow.response?.redirects).toBeUndefined()

    const followed = await sendRequest({
      method: 'POST',
      url: `http://127.0.0.1:${targetPort}/redir-1`,
      headers: [['Authorization', 'Bearer tok']],
      body: 'hi',
      options: { followRedirects: true }
    })
    expect(followed.response?.status).toBe(200)
    expect(followed.response?.redirects).toHaveLength(1)
    expect(JSON.parse(followed.response!.body)).toEqual({ method: 'GET', auth: 'Bearer tok' })
  })

  it('preserves exact binary bytes via bodyBase64', async () => {
    const rawBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0xfe, 0x01])
    const sent = await sendRequest({
      method: 'POST',
      url: `http://127.0.0.1:${targetPort}/echo-binary`,
      headers: [['Content-Type', 'application/octet-stream']],
      body: '',
      bodyBase64: rawBytes.toString('base64')
    })
    expect(sent.error).toBeUndefined()
    expect(JSON.parse(sent.response!.body)).toEqual({ hex: rawBytes.toString('hex') })
  })

  it('routes through HTTP upstream proxy and respects proxyBypass', async () => {
    proxyHits = 0
    const proxied = await sendRequest(
      { method: 'GET', url: `http://127.0.0.1:${targetPort}/echo-host`, headers: [], body: '' },
      { upstreamProxy: `http://127.0.0.1:${proxyPort}`, proxyBypass: '' }
    )
    expect(proxied.response?.status).toBe(200)
    expect(proxyHits).toBe(1)

    const bypassed = await sendRequest(
      { method: 'GET', url: `http://127.0.0.1:${targetPort}/echo-host`, headers: [], body: '' },
      { upstreamProxy: `http://127.0.0.1:${proxyPort}`, proxyBypass: '127.0.0.1,localhost' }
    )
    expect(bypassed.response?.status).toBe(200)
    expect(proxyHits).toBe(1)
  })

  it('persists appliedRules on replay attempts and network settings in SQLite', () => {
    const db = new WirestoatDb(':memory:')
    const proj = db.createProject('Phase1')
    const replay = db.createReplay(proj.id, 'Test', { method: 'GET', url: 'https://example.com/', headers: [], body: '' })
    const attempt = db.addAttempt(replay.id, {
      request: replay.request,
      sentAt: Date.now(),
      durationMs: 12,
      appliedRules: ['Bounty header: set X-Bug-Bounty']
    })
    expect(attempt.appliedRules).toEqual(['Bounty header: set X-Bug-Bounty'])
    expect(db.listAttempts(replay.id)[0].appliedRules).toEqual(['Bounty header: set X-Bug-Bounty'])

    const saved = db.setNetworkSettings(proj.id, {
      upstreamProxy: 'socks5://127.0.0.1:1080',
      proxyBypass: 'localhost',
      ignoreTlsErrors: true,
      defaultHttp2: true,
      defaultFollowRedirects: true,
      bodyCacheMaxMb: 50
    })
    expect(db.getNetworkSettings(proj.id)).toEqual(saved)
    db.close()
  })
})
