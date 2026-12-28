import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { describe, expect, it, vi } from 'vitest'
import {
  formatRawResponse,
  fulfillParams,
  headersFromCdpArray,
  parseRawResponse,
  responseChanged,
  type InterceptResponseSnapshot
} from '../src/shared/intercept'
import {
  applyResponseRules,
  applyRules,
  hasLiveRequestRules,
  hasLiveResponseRules,
  RULE_PRESETS,
  sanitizeRules,
  type Rule
} from '../src/shared/rules'
import {
  applyCredentials,
  isAuthHeader,
  pickSeenHeaders,
  sanitizeIdentityConfig
} from '../src/shared/identity'
import {
  authzDedupKey,
  DEFAULT_AUTHZ_CONFIG,
  DEFAULT_AUTHZ_DETECTOR,
  evaluateAuthzCell,
  sanitizeAuthzConfig,
  shouldAutoTestRequest,
  summarizeAuthzVerdict
} from '../src/shared/authz'
import { AuthTracker } from '../src/main/capture/authTracker'
import { TabCapture } from '../src/main/capture/tabCapture'
import { WirestoatDb } from '../src/main/db/database'
import { Controller } from '../src/main/controller'
import { NodeHttpEngine } from '../src/main/replay/engine'
import { ByteLru } from '../src/main/util/lru'
import { makeRequest } from './helpers'

vi.mock('electron', () => ({
  session: { fromPartition: () => ({ cookies: { get: async () => [] }, setProxy: async () => {} }) },
  dialog: {},
  BaseWindow: class {},
  BrowserWindow: class {},
  WebContentsView: class {},
  Menu: {},
  clipboard: {}
}))

describe('Phase 2: Response-Stage Interception & Mock Drop', () => {
  it('formats, parses, and diffs raw HTTP responses cleanly', () => {
    const res: InterceptResponseSnapshot = {
      status: 200,
      statusText: 'OK',
      headers: [
        ['Content-Type', 'application/json'],
        ['Content-Length', '12'],
        ['Content-Encoding', 'gzip']
      ],
      body: '{"role":"user"}'
    }
    const raw = formatRawResponse(res)
    expect(raw).toContain('HTTP/1.1 200 OK\r\nContent-Type: application/json')
    const parsed = parseRawResponse(raw.replace('"user"', '"admin"'), res)
    expect(parsed.status).toBe(200)
    expect(parsed.body).toBe('{"role":"admin"}')
    expect(responseChanged(res, parsed)).toBe(true)

    const params = fulfillParams(parsed)
    expect(params.responseCode).toBe(200)
    expect(params.responseHeaders.map((h) => h.name.toLowerCase())).toEqual(['content-type'])
    expect(Buffer.from(params.body, 'base64').toString('utf8')).toBe('{"role":"admin"}')
    expect(headersFromCdpArray([{ name: 'X-Test', value: '1' }])).toEqual([['X-Test', '1']])
  })

  it('TabCapture enables CDP Fetch for Request, Response, and Both stages', async () => {
    const sent: Array<{ method: string; params: unknown }> = []
    const cdp = {
      attach: vi.fn(),
      detach: vi.fn(),
      onEvent: vi.fn(),
      send: vi.fn(async (method: string, params?: unknown) => {
        sent.push({ method, params })
        return {}
      })
    }
    const cap = new TabCapture(cdp as any, {
      tabId: 't1',
      sessionId: 's1',
      newId: () => 'id',
      isInScope: () => true,
      onUpdate: () => {},
      bodies: new ByteLru(1024)
    })
    await cap.setIntercept('both')
    expect(sent[0]).toEqual({
      method: 'Fetch.enable',
      params: { patterns: [{ urlPattern: '*', requestStage: 'Request' }, { urlPattern: '*', requestStage: 'Response' }] }
    })
    await cap.setIntercept('response')
    expect(sent[1]).toEqual({
      method: 'Fetch.enable',
      params: { patterns: [{ urlPattern: '*', requestStage: 'Response' }] }
    })
    await cap.setIntercept('off')
    expect(sent[2]).toEqual({ method: 'Fetch.disable', params: {} })
  })

  it('Controller holds responses, fulfills edited responses, continues untouched responses, and supports Mock Drop', async () => {
    const c: any = Object.assign(Object.create(Controller.prototype), {
      forwarding: new Set(),
      paused: new Map(),
      captures: new Map(),
      intercept: { enabled: true, onlyInScope: false, stage: 'both' },
      workspace: { project: { id: 'p1' }, scope: [] }
    })
    c.inScope = () => true
    c.rules = () => []
    c.env = () => []
    c.broadcastIntercept = vi.fn()

    const cap = {
      getPausedResponseBody: vi.fn().mockResolvedValue({ body: Buffer.from('{"ok":false}').toString('base64'), base64Encoded: true }),
      fulfillPaused: vi.fn().mockResolvedValue(undefined),
      continueResponse: vi.fn().mockResolvedValue(undefined),
      continuePaused: vi.fn().mockResolvedValue(undefined),
      failPaused: vi.fn().mockResolvedValue(undefined)
    }
    c.captures.set('t1', cap)

    // 1. Response paused -> queued with stage='response'
    await c.onPausedResponse(
      { id: 't1', sessionId: 's1' },
      cap,
      {
        requestId: 'cdp-r1',
        resourceType: 'Fetch',
        responseStatusCode: 200,
        responseStatusText: 'OK',
        responseHeaders: [{ name: 'Content-Type', value: 'application/json' }]
      },
      undefined,
      { method: 'GET', url: 'https://example.com/api/me', headers: [], body: '' }
    )
    expect(c.paused.size).toBe(1)
    const [heldId, held] = [...c.paused.entries()][0]
    expect(held.item.stage).toBe('response')
    expect(held.item.response.body).toBe('{"ok":false}')

    // Forward with edited response -> calls fulfillPaused
    await c.forwardIntercepted(heldId, undefined, { ...held.item.response, body: '{"ok":true}' })
    expect(cap.fulfillPaused).toHaveBeenCalledTimes(1)
    expect(Buffer.from(cap.fulfillPaused.mock.calls[0][2].body, 'base64').toString('utf8')).toBe('{"ok":true}')
    expect(c.paused.size).toBe(0)

    // 2. Response paused -> forwarded untouched -> calls continueResponse
    await c.onPausedResponse(
      { id: 't1', sessionId: 's1' },
      cap,
      { requestId: 'cdp-r2', resourceType: 'Fetch', responseStatusCode: 200, responseStatusText: 'OK', responseHeaders: [] },
      undefined,
      { method: 'GET', url: 'https://example.com/api/ping', headers: [], body: '' }
    )
    const untouchedId = [...c.paused.keys()][0]
    await c.forwardIntercepted(untouchedId)
    expect(cap.continueResponse).toHaveBeenCalledWith('cdp-r2', undefined)

    // 3. Request paused -> drop with mockResponse -> calls fulfillPaused instead of failPaused
    c.onPaused(
      { id: 't1', sessionId: 's1' },
      cap,
      { requestId: 'cdp-req', resourceType: 'Fetch', request: { method: 'POST', url: 'https://example.com/api/pay', headers: {} } },
      undefined
    )
    const reqId = [...c.paused.keys()][0]
    await c.dropIntercepted(reqId, { status: 201, statusText: 'Created', headers: [['X-Mock', 'yes']], body: '{"paid":true}' })
    expect(cap.failPaused).not.toHaveBeenCalled()
    expect(cap.fulfillPaused).toHaveBeenCalledTimes(2)
    expect(cap.fulfillPaused.mock.calls[1][2].responseCode).toBe(201)
  })

  it('Controller applies live response rules automatically even when Intercept is OFF', async () => {
    const c: any = Object.assign(Object.create(Controller.prototype), {
      forwarding: new Set(),
      paused: new Map(),
      captures: new Map(),
      intercept: { enabled: false, onlyInScope: true, stage: 'request' },
      workspace: { project: { id: 'p1' }, scope: [] }
    })
    c.inScope = () => true
    c.env = () => []
    c.rules = () => [RULE_PRESETS.find((p) => p.id === 'strip-csp')!.build('strip')]
    c.broadcastIntercept = vi.fn()

    const cap = {
      getPausedResponseBody: vi.fn().mockResolvedValue({ body: '<html>ok</html>', base64Encoded: false }),
      fulfillPaused: vi.fn().mockResolvedValue(undefined),
      continueResponse: vi.fn().mockResolvedValue(undefined)
    }
    await c.onPausedResponse(
      { id: 't1', sessionId: 's1' },
      cap,
      {
        requestId: 'cdp-live',
        resourceType: 'Document',
        responseStatusCode: 200,
        responseStatusText: 'OK',
        responseHeaders: [
          { name: 'Content-Type', value: 'text/html' },
          { name: 'Content-Security-Policy', value: "default-src 'self'" }
        ]
      },
      undefined,
      { method: 'GET', url: 'https://example.com/', headers: [], body: '' }
    )
    expect(c.paused.size).toBe(0)
    expect(cap.getPausedResponseBody).not.toHaveBeenCalled()
    expect(cap.continueResponse).toHaveBeenCalledTimes(1)
    expect(cap.continueResponse.mock.calls[0][2].responseHeaders).toEqual([{ name: 'Content-Type', value: 'text/html' }])
  })
})

describe('Phase 2: Full Match & Replace Rules', () => {
  it('supports rewriteUrl, replaceRequestBody, and response header/body rules with regex and {{vars}}', () => {
    const rules: Rule[] = [
      {
        id: 'r1',
        name: 'ReqRewrite',
        enabled: true,
        live: true,
        match: { host: '*.example.com', pathContains: '/v1/', methods: ['POST'] },
        actions: [
          { type: 'rewriteUrl', name: '/v1/', value: '/{{ver}}/' },
          { type: 'replaceRequestBody', name: '"role":\\s*"user"', value: '"role":"{{role}}"', regex: true }
        ]
      },
      {
        id: 'r2',
        name: 'ResRewrite',
        enabled: true,
        live: true,
        match: { host: '*.example.com', pathContains: '', methods: [] },
        actions: [
          { type: 'removeResponseHeader', name: 'Content-Security-Policy', value: '' },
          { type: 'setResponseHeader', name: 'Access-Control-Allow-Origin', value: '*' },
          { type: 'replaceResponseBody', name: '"isAdmin":false', value: '"isAdmin":true' }
        ]
      }
    ]
    const env = [
      { name: 'ver', value: 'v2', enabled: true },
      { name: 'role', value: 'admin', enabled: true }
    ]

    expect(hasLiveRequestRules(rules)).toBe(true)
    expect(hasLiveResponseRules(rules)).toBe(true)

    const outReq = applyRules(
      { method: 'POST', url: 'https://api.example.com/v1/profile', headers: [], body: '{"role": "user"}', bodyBase64: 'e30=' },
      rules,
      { env, strictVars: true }
    )
    expect(outReq.request.url).toBe('https://api.example.com/v2/profile')
    expect(outReq.request.body).toBe('{"role":"admin"}')
    expect(outReq.request.bodyBase64).toBeUndefined()
    expect(outReq.applied).toEqual(['ReqRewrite: rewrite URL', 'ReqRewrite: replace request body'])

    const outRes = applyResponseRules(
      outReq.request,
      {
        status: 200,
        statusText: 'OK',
        headers: [['Content-Security-Policy', "default-src 'none'"], ['Content-Type', 'application/json']],
        body: '{"isAdmin":false}'
      },
      rules,
      { env }
    )
    expect(outRes.changed).toBe(true)
    expect(outRes.response.headers).toEqual([
      ['Content-Type', 'application/json'],
      ['Access-Control-Allow-Origin', '*']
    ])
    expect(outRes.response.body).toBe('{"isAdmin":true}')

    const sanitized = sanitizeRules(rules)
    expect(sanitized[0].actions[1]).toEqual({ type: 'replaceRequestBody', name: '"role":\\s*"user"', value: '"role":"{{role}}"', regex: true })
  })
})

describe('Phase 2: Identity Config (Custom Auth Headers, Cross-Origin Maps, Body/Query Rules)', () => {
  it('tracks custom headers in AuthTracker, resolves cross-origin maps, and replaces query/json/form tokens', () => {
    const cfg = sanitizeIdentityConfig({
      customAuthHeaders: ['X-Tenant-Secret'],
      crossOriginMaps: [{ id: 'm1', fromOrigin: 'https://app.example.com/', toOrigin: 'https://api.example.com' }],
      bodyQueryRules: [
        { id: 'q1', location: 'query', key: 'token', values: { bob: 'bob-q' } },
        { id: 'j1', location: 'json', key: 'auth.key', values: { bob: 'bob-j' } },
        { id: 'f1', location: 'form', key: 'csrf', values: { bob: 'bob-f' } }
      ]
    })

    expect(isAuthHeader('x-tenant-secret', cfg.customAuthHeaders)).toBe(true)
    const tracker = new AuthTracker(() => {}, () => cfg.customAuthHeaders)
    tracker.observe({
      sessionId: 'bob',
      host: 'app.example.com',
      url: 'https://app.example.com/home',
      headers: [['X-Tenant-Secret', 'bob-secret']],
      timestamp: 10
    })
    const mapped = pickSeenHeaders(tracker.records('bob'), 'https://api.example.com', cfg.crossOriginMaps)
    expect(mapped?.headers).toEqual([['x-tenant-secret', 'bob-secret']])

    const jsonReq = applyCredentials(
      {
        method: 'POST',
        url: 'https://api.example.com/items?token=alice-q&keep=1',
        headers: [['X-Tenant-Secret', 'alice-secret']],
        body: JSON.stringify({ auth: { key: 'alice-j' }, name: 'test' })
      },
      { cookies: [], headers: mapped!.headers },
      { customAuthHeaders: cfg.customAuthHeaders, bodyQueryRules: cfg.bodyQueryRules, sessionId: 'bob' }
    )
    expect(jsonReq.request.url).toBe('https://api.example.com/items?token=bob-q&keep=1')
    expect(JSON.parse(jsonReq.request.body)).toEqual({ auth: { key: 'bob-j' }, name: 'test' })
    expect(jsonReq.request.headers).toEqual([['x-tenant-secret', 'bob-secret']])

    // No credentials strips query & form tokens
    const formAnon = applyCredentials(
      {
        method: 'POST',
        url: 'https://api.example.com/update?token=alice-q',
        headers: [],
        body: 'csrf=alice-f&name=ok'
      },
      null,
      { customAuthHeaders: cfg.customAuthHeaders, bodyQueryRules: cfg.bodyQueryRules, sessionId: null }
    )
    expect(formAnon.request.url).toBe('https://api.example.com/update')
    expect(formAnon.request.body).toBe('name=ok')
  })
})

describe('Phase 2: Live Background Auto-Authz Engine', () => {
  it('filters eligible requests and evaluates bypass/enforced/inconclusive verdicts accurately', () => {
    const cfg = sanitizeAuthzConfig({ ...DEFAULT_AUTHZ_CONFIG, enabled: true, testTargets: ['bob', null] })
    const apiReq = makeRequest({
      sessionId: 'alice',
      method: 'GET',
      url: 'https://api.example.com/v1/orders/42',
      path: '/v1/orders/42',
      resourceType: 'Fetch',
      inScope: true,
      finished: true,
      response: { status: 200, statusText: 'OK', protocol: 'h2', headers: [], mimeType: 'application/json', fromCache: false }
    })
    expect(shouldAutoTestRequest(apiReq, cfg, { scoped: true })).toBe(true)
    expect(shouldAutoTestRequest(apiReq, cfg, { scoped: false })).toBe(false)
    expect(shouldAutoTestRequest({ ...apiReq, sessionId: 'bob' }, cfg, { scoped: true })).toBe(false)
    expect(shouldAutoTestRequest({ ...apiReq, path: '/logout' }, cfg, { scoped: true })).toBe(false)
    expect(authzDedupKey('get', 'https://api.example.com/v1/orders/42?x=1')).toBe('GET https://api.example.com/v1/orders/42')

    const base = { status: 200, body: '{"id":42,"secret":"top"}', size: 24, mimeType: 'application/json' }
    const sameRes = { status: 200, statusText: 'OK', httpVersion: 'HTTP/1.1', headers: [], body: '{"id":42,"secret":"top"}', size: 24, truncated: false, mimeType: 'application/json' }
    const deniedRes = { ...sameRes, status: 403, body: '{"error":"forbidden"}', size: 21 }
    const softDenyRes = { ...sameRes, status: 200, body: '{"error":"unauthorized access"}', size: 31 }
    const diffRes = { ...sameRes, status: 200, body: '{"items":[]}', size: 12 }

    expect(evaluateAuthzCell(base, { response: sameRes }, DEFAULT_AUTHZ_DETECTOR).verdict).toBe('bypassed')
    expect(evaluateAuthzCell(base, { response: deniedRes }, DEFAULT_AUTHZ_DETECTOR).verdict).toBe('enforced')
    expect(evaluateAuthzCell(base, { response: softDenyRes }, { ...DEFAULT_AUTHZ_DETECTOR, enforcedBodyRegex: 'unauthorized' }).verdict).toBe('enforced')
    expect(evaluateAuthzCell(base, { response: diffRes }, DEFAULT_AUTHZ_DETECTOR).verdict).toBe('inconclusive')
    expect(evaluateAuthzCell(base, { error: 'ECONNREFUSED' }, DEFAULT_AUTHZ_DETECTOR).verdict).toBe('error')
    expect(summarizeAuthzVerdict([{ verdict: 'enforced' }, { verdict: 'bypassed' }])).toBe('bypassed')
  })

  it('persists IdentityConfig, AuthzConfig, and AuthzEntry in SQLite and runs live loopback Auto-Authz', async () => {
    const server = http.createServer((req, res) => {
      const auth = req.headers.authorization
      res.setHeader('Content-Type', 'application/json')
      if (auth === 'Bearer bob') {
        res.statusCode = 403
        res.end('{"error":"forbidden"}')
      } else {
        // Simulated IDOR: both Admin and unauthenticated receive the sensitive record!
        res.statusCode = 200
        res.end('{"orderId":99,"owner":"alice","total":500}')
      }
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as AddressInfo).port
    const db = new WirestoatDb(':memory:')

    try {
      const fakeUi: any = { isDestroyed: () => false, webContents: { isDestroyed: () => false, send: vi.fn(), isFocused: () => true, focus: () => {} } }
      const ctrl = new Controller(db, fakeUi, new NodeHttpEngine())
      const alice = ctrl.workspace.defaultSession()
      const bob = ctrl.workspace.addSession('Bob', false)
      ctrl.addScope(`127.0.0.1:${port}`, 'include')

      // Save identity config & observe Bob's auth header
      ctrl.setIdentityConfig({ customAuthHeaders: ['X-Custom-Auth'], crossOriginMaps: [], bodyQueryRules: [] })
      expect(db.getIdentityConfig(ctrl.workspace.project.id).customAuthHeaders).toEqual(['x-custom-auth'])
      ctrl.auth.observe({
        sessionId: bob.id,
        host: `127.0.0.1:${port}`,
        url: `http://127.0.0.1:${port}/login`,
        headers: [['Authorization', 'Bearer bob']],
        timestamp: Date.now()
      })

      ctrl.setAuthzConfig({ enabled: true, baselineSessionId: alice.id, testTargets: [bob.id, null] })
      expect(db.getAuthzConfig(ctrl.workspace.project.id).enabled).toBe(true)

      const url = `http://127.0.0.1:${port}/api/orders/99`
      const captured = makeRequest({
        id: 'req-order-99',
        sessionId: alice.id,
        method: 'GET',
        url,
        host: `127.0.0.1:${port}`,
        path: '/api/orders/99',
        headers: [['Authorization', 'Bearer alice']],
        resourceType: 'Fetch',
        inScope: true,
        finished: true,
        response: { status: 200, statusText: 'OK', protocol: 'HTTP/1.1', headers: [['content-type', 'application/json']], mimeType: 'application/json', fromCache: false, bodySize: 42 }
      })
      ctrl.traffic.upsert(captured)
      ;(ctrl as any).bodies.set(captured.id, { body: '{"orderId":99,"owner":"alice","total":500}', base64Encoded: false, size: 42, truncated: false }, 42)

      await (ctrl as any).runAuthzForRequest(ctrl.workspace.project.id, captured, ctrl.authzConfig())
      const state = ctrl.authzState()
      expect(state.entries).toHaveLength(1)
      const entry = state.entries[0]
      expect(entry.overall).toBe('bypassed')
      expect(entry.cells.find((c) => c.targetId === bob.id)?.verdict).toBe('enforced')
      expect(entry.cells.find((c) => c.targetId === null)?.verdict).toBe('bypassed')

      // Persisted in SQLite and saveable as Finding evidence
      expect(db.listAuthzEntries(ctrl.workspace.project.id)).toHaveLength(1)
      const finding = await ctrl.createFinding('Order IDOR', [{ kind: 'authz', entryId: entry.id, summary: 'Anon bypass' }])
      expect(finding.evidence[0].snapshot?.attempts).toHaveLength(3)
      ctrl.clearAuthz()
      expect(db.listAuthzEntries(ctrl.workspace.project.id)).toHaveLength(0)
    } finally {
      db.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
})
