import { describe, expect, it } from 'vitest'
import { applyCredentials, authHeadersOf, describeAuth, identityMatrix, isAuthHeader, pickSeenHeaders, sanitizeIdentityConfig, siteOf } from '@shared/identity'
import type { ReplayAttempt, ReplayRequestSnapshot } from '@shared/types'
import { AuthTracker } from '../src/main/capture/authTracker'

const req: ReplayRequestSnapshot = {
  method: 'GET',
  url: 'https://api.example.com/accounts/123',
  headers: [
    ['Accept', 'application/json'],
    ['Authorization', 'Bearer alice'],
    ['Cookie', 'sid=alice'],
    ['X-CSRF-Token', 'c1'],
    ['X-Request-Id', 'r1']
  ],
  body: ''
}

describe('auth header detection', () => {
  it('recognises standard and custom credential headers', () => {
    for (const h of ['Authorization', 'x-api-key', 'X-Auth-Token', 'x-csrf-token', 'X-XSRF-TOKEN', 'x-amz-security-token', 'x-client-session', 'x-jwt'])
      expect(isAuthHeader(h), h).toBe(true)
    for (const h of ['accept', 'content-type', 'x-request-id', 'user-agent', 'cookie', 'x-tokenizer-version'])
      expect(isAuthHeader(h), h).toBe(false)
  })
  it('dedupes by name', () => {
    expect(authHeadersOf([['authorization', 'a'], ['Authorization', 'b'], ['accept', '*/*']])).toEqual([['Authorization', 'b']])
  })
})

describe('applyCredentials', () => {
  it('replaces every credential with the identity’s', () => {
    const { request, applied } = applyCredentials(req, { cookies: [['sid', 'bob'], ['theme', 'dark']], headers: [['authorization', 'Bearer bob']] })
    expect(request.headers).toEqual([
      ['Accept', 'application/json'],
      ['X-Request-Id', 'r1'],
      ['authorization', 'Bearer bob'],
      ['Cookie', 'sid=bob; theme=dark']
    ])
    expect(applied).toEqual({ removed: ['Authorization', 'Cookie', 'X-CSRF-Token'], cookies: ['sid', 'theme'], headers: ['authorization'] })
    expect(describeAuth(applied)).toBe('2 cookies · authorization')
  })
  it('strips everything for no credentials', () => {
    const { request, applied } = applyCredentials(req, null)
    expect(request.headers.map(([k]) => k)).toEqual(['Accept', 'X-Request-Id'])
    expect(describeAuth(applied)).toBe('no credentials')
  })
  it('blocks prototype traversal and inherited property mutation in JSON dot-path rules', () => {
    const origToString = Object.prototype.toString
    const origHasOwn = Object.prototype.hasOwnProperty
    const sanitized = sanitizeIdentityConfig({
      bodyQueryRules: [
        { id: '1', location: 'json', key: '__proto__.toString', values: { s1: 'pwn' } },
        { id: '2', location: 'json', key: 'constructor.prototype.polluted', values: { s1: 'yes' } },
        { id: '3', location: 'json', key: 'auth.token', values: { s1: 'tok2' } }
      ]
    })
    expect(sanitized.bodyQueryRules.map((r) => r.key)).toEqual(['auth.token'])

    const jsonReq: ReplayRequestSnapshot = {
      method: 'POST',
      url: 'https://api.example.com/v1',
      headers: [['Content-Type', 'application/json']],
      body: '{"auth":{"token":"tok1"}}'
    }
    const { request } = applyCredentials(
      jsonReq,
      { cookies: [], headers: [] },
      {
        sessionId: 's1',
        bodyQueryRules: [
          { id: '1', location: 'json', key: '__proto__.toString', values: { s1: 'pwn' } },
          { id: '2', location: 'json', key: '__proto__.hasOwnProperty', values: {} },
          { id: '3', location: 'json', key: 'toString', values: { s1: 'injected' } },
          { id: '4', location: 'json', key: 'auth.token', values: { s1: 'tok2' } }
        ]
      }
    )
    expect(Object.prototype.toString).toBe(origToString)
    expect(Object.prototype.hasOwnProperty).toBe(origHasOwn)
    expect(JSON.parse(request.body)).toEqual({ auth: { token: 'tok2' } })
  })
})

describe('seen headers', () => {
  it('tracks schemes independently and ignores delayed older credentials', () => {
    const t = new AuthTracker(() => {})
    const base = { sessionId: 's', host: 'example.com', headers: [['Authorization', 'new']] as [string, string][], timestamp: 2 }
    t.observe({ ...base, url: 'https://example.com/path' })
    t.observe({ ...base, url: 'https://example.com/old', timestamp: 1, headers: [['Authorization', 'old']] })
    expect(pickSeenHeaders(t.records('s'), 'https://example.com')?.headers[0][1]).toBe('new')
    expect(pickSeenHeaders(t.records('s'), 'http://example.com')).toBeUndefined()
  })
  const recs = [
    { host: 'api.example.com', headers: [['authorization', 'A']] as [string, string][], updatedAt: 1 },
    { host: 'www.example.com', headers: [['authorization', 'W']] as [string, string][], updatedAt: 5 },
    { host: 'localhost:4173', headers: [['authorization', 'L']] as [string, string][], updatedAt: 2 }
  ]
  it('only uses credentials for the exact destination', () => {
    expect(pickSeenHeaders(recs, 'api.example.com')?.headers[0][1]).toBe('A')
    expect(pickSeenHeaders(recs, 'admin.example.com')).toBeUndefined()
    expect(pickSeenHeaders(recs, 'localhost:4173')?.headers[0][1]).toBe('L')
    expect(pickSeenHeaders(recs, 'example.org')).toBeUndefined()
    expect(siteOf('a.b.example.com:443')).toBe('example.com')
    expect(siteOf('127.0.0.1:8080')).toBe('127.0.0.1')
    const origins = [{ host: 'https://api.example.com', headers: [['authorization', 'secret']] as [string, string][], updatedAt: 1 }]
    expect(pickSeenHeaders(origins, 'https://api.example.com')).toBeDefined()
    expect(pickSeenHeaders(origins, 'http://api.example.com')).toBeUndefined()
    expect(pickSeenHeaders(origins, 'https://api.example.com:8443')).toBeUndefined()
  })

  it('tracks the latest value per identity and host, persisting only changes', () => {
    const writes: unknown[] = []
    const t = new AuthTracker((...args) => writes.push(args))
    const base = { sessionId: 's1', host: 'api.example.com', timestamp: 10 }
    t.observe({ ...base, headers: [['Authorization', 'Bearer 1'], ['Accept', '*/*']] })
    t.observe({ ...base, headers: [['Authorization', 'Bearer 1']], timestamp: 11 })
    t.observe({ ...base, headers: [['Authorization', 'Bearer 2'], ['X-CSRF-Token', 'c']], timestamp: 12 })
    t.observe({ ...base, sessionId: 's2', headers: [['Accept', '*/*']] })
    expect(writes).toHaveLength(2)
    expect(t.records('s1')).toEqual([{ host: 'api.example.com', headers: [['authorization', 'Bearer 2'], ['x-csrf-token', 'c']], updatedAt: 12 }])
    expect(t.records('s2')).toEqual([])
    t.forget('s1')
    expect(t.records('s1')).toEqual([])
  })

  it('tracks timestamps per header so out-of-order concurrent requests do not drop distinct auth headers', () => {
    const t = new AuthTracker(() => {})
    t.observe({
      sessionId: 's1',
      host: 'api.example.com',
      url: 'https://api.example.com/csrf',
      headers: [['X-CSRF-Token', 'csrf-new']],
      timestamp: 1005
    })
    t.observe({
      sessionId: 's1',
      host: 'api.example.com',
      url: 'https://api.example.com/profile',
      headers: [['Authorization', 'Bearer jwt-from-1000'], ['X-CSRF-Token', 'csrf-stale']],
      timestamp: 1000
    })
    const rec = pickSeenHeaders(t.records('s1'), 'https://api.example.com')
    expect(rec?.headers).toEqual([
      ['x-csrf-token', 'csrf-new'],
      ['authorization', 'Bearer jwt-from-1000']
    ])
  })
})

describe('identityMatrix', () => {
  const attempt = (n: number, status: number | null, body = '{"id":1}'): ReplayAttempt => ({
    id: `a${n}`,
    replayId: 'r',
    number: n,
    request: req,
    response: status === null ? undefined : { status, statusText: '', httpVersion: 'HTTP/1.1', headers: [['date', String(n)]], body, truncated: false, size: body.length, mimeType: 'application/json' },
    error: status === null ? 'ECONNRESET' : undefined,
    sentAt: n,
    durationMs: n
  })
  it('compares every identity with the first by status and body, ignoring headers', () => {
    const rows = identityMatrix([attempt(1, 200), attempt(2, 200), attempt(3, 200, '{"id":1,"role":"admin"}'), attempt(4, 403, '{}'), attempt(5, null)])
    expect(rows.map((r) => r.verdict)).toEqual(['baseline', 'same', 'different', 'different', 'error'])
    expect(rows[2].changes).toBe(1)
    expect(rows[3].statusChanged).toBe(true)
  })

  it('clears rawPath on query substitution, syncs Content-Length on body edit, recognizes extra auth headers, and distinguishes multi-label public suffixes in siteOf', () => {
    expect(siteOf('evil.co.uk')).toBe('evil.co.uk')
    expect(siteOf('bank.co.uk.')).toBe('bank.co.uk')
    expect(siteOf('sub.app.github.io:443')).toBe('app.github.io')

    const { request } = applyCredentials(
      {
        method: 'POST',
        url: 'https://api.example.com/v1?api_key=alice-key',
        rawPath: '/v1?api_key=alice-key',
        headers: [
          ['Private-Token', 'gl-alice'],
          ['Ocp-Apim-Subscription-Key', 'az-alice'],
          ['Content-Length', '21']
        ],
        body: '{"token":"alice-tok"}'
      },
      { cookies: [], headers: [] },
      {
        sessionId: 'bob',
        bodyQueryRules: [
          { id: 'q1', location: 'query', key: 'api_key', values: { bob: 'bob-key' } },
          { id: 'j1', location: 'json', key: 'token', values: { bob: 'bob-longer-token-value' } }
        ]
      }
    )
    expect(request.headers.some(([k]) => /private-token|ocp-apim-subscription-key/i.test(k))).toBe(false)
    expect(request.url).toContain('api_key=bob-key')
    expect(request.rawPath).toBeUndefined()
    expect(request.headers.find(([k]) => k.toLowerCase() === 'content-length')?.[1]).toBe(String(Buffer.byteLength(request.body)))
  })
})
