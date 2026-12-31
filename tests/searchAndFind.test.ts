import { describe, expect, it, vi } from 'vitest'
import { filterRequests } from '@shared/filter'
import { observe } from '@shared/observations'
import { runJsRecon } from '@shared/jsRecon'
import { redactText } from '@shared/redaction'
import { parseOpenApi } from '@shared/openapi'
import { findTextMatches, highlightSearchMatches } from '../src/renderer/src/lib/highlight'
import { WirestoatDb } from '../src/main/db/database'
import { Controller } from '../src/main/controller'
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

describe('Request body filtering & indexing', () => {
  it('supports body: clause and indexes postData in free-text Traffic search', () => {
    const r1 = makeRequest({
      id: 'r1',
      method: 'POST',
      url: 'https://api.example.com/v1/transfer',
      postData: '{"accountId":"acct_9981","amount":500}',
      hasPostData: true
    })
    const r2 = makeRequest({
      id: 'r2',
      method: 'GET',
      url: 'https://api.example.com/v1/status'
    })
    expect(filterRequests([r1, r2], { query: 'body:acct_9981', quick: 'all', onlyInScope: false }).map((r) => r.id)).toEqual(['r1'])
    expect(filterRequests([r1, r2], { query: 'acct_9981', quick: 'all', onlyInScope: false }).map((r) => r.id)).toEqual(['r1'])
    expect(filterRequests([r1, r2], { query: '-body:acct_9981', quick: 'all', onlyInScope: false }).map((r) => r.id)).toEqual(['r2'])
  })
})

describe('In-pane Find helpers', () => {
  it('finds plain text and regex matches safely and escapes HTML in highlighted output', () => {
    const text = '<b>token=abc</b> and token=ABC'
    const ci = findTextMatches(text, 'token=', { caseSensitive: false })
    expect(ci.ranges).toHaveLength(2)
    const cs = findTextMatches(text, 'token=ABC', { caseSensitive: true })
    expect(cs.ranges).toHaveLength(1)

    const rx = findTextMatches(text, 'token=[a-z]+', { regex: true, caseSensitive: false })
    expect(rx.ranges).toHaveLength(2)

    // Invalid regex does not throw
    const bad = findTextMatches(text, '[unclosed', { regex: true })
    expect(bad.error).toBeDefined()
    expect(bad.ranges).toEqual([])

    // Escapes raw HTML tags safely
    const html = highlightSearchMatches(text, ci.ranges, 1)
    expect(html).toContain('&lt;b&gt;<mark class="find-hit">token=</mark>')
    expect(html).toContain('<mark class="find-hit active" data-find-active="1">token=</mark>')
    expect(html).not.toContain('<b>')
  })
})

describe('Deep body search (Controller.searchBodies)', () => {
  it('searches request bodies, response bodies, and headers with where tags and higher limit', () => {
    const db = new WirestoatDb(':memory:')
    try {
      const fakeUi: any = { isDestroyed: () => false, webContents: { isDestroyed: () => false, send: vi.fn(), isFocused: () => true, focus: () => {} } }
      const ctrl = new Controller(db, fakeUi)
      const req = makeRequest({
        id: 'req-deep-1',
        method: 'POST',
        url: 'https://api.example.com/echo',
        headers: [['X-Trace-Marker', 'canary-hdr']],
        postData: '{"needle":"canary-shared","input":"canary-req"}',
        hasPostData: true,
        finished: true,
        response: { status: 200, statusText: 'OK', protocol: 'HTTP/1.1', headers: [['X-Echo', 'canary-hdr']], mimeType: 'application/json', fromCache: false }
      })
      ctrl.traffic.upsert(req)
      ;(ctrl as any).bodies.set(req.id, { body: '{"echo":"canary-shared","out":"canary-res"}', base64Encoded: false, size: 42, truncated: false }, 42)

      // Match in BOTH request body and response body returns both hits tagged by where
      const shared = ctrl.searchBodies('canary-shared')
      expect(shared.map((h) => h.where).sort()).toEqual(['request', 'response'])

      // Request-only match
      const reqOnly = ctrl.searchBodies('canary-req')
      expect(reqOnly).toHaveLength(1)
      expect(reqOnly[0].where).toBe('request')

      // Regex match across headers
      const hdrOnly = ctrl.searchBodies('/canary-h[a-z]+/i')
      expect(hdrOnly).toHaveLength(1)
      expect(hdrOnly[0].where).toBe('header')

      // Catastrophic regex is safely rejected instead of hanging the main thread
      const t0 = Date.now()
      expect(ctrl.searchBodies('/(a+)+$/')).toEqual([])
      expect(Date.now() - t0).toBeLessThan(100)

      // Disk response body search paginates across >100 rows cleanly
      const projectId = ctrl.workspace.project.id
      for (let i = 0; i < 120; i++) {
        const id = `disk-req-${i}`
        ctrl.traffic.upsert(makeRequest({ id, url: `https://api.example.com/p/${i}`, finished: true }))
        db.saveResponseBody(projectId, id, { body: i === 115 ? 'needle-on-page-2' : `plain-body-${i}`, base64Encoded: false, size: 20, truncated: false }, 50)
      }
      const diskHits = ctrl.searchBodies('needle-on-page-2')
      expect(diskHits).toHaveLength(1)
      expect(diskHits[0].requestId).toBe('disk-req-115')
    } finally {
      db.close()
    }
  })

  it('guards filter globs, observations, jsRecon, redaction PEMs, OpenAPI schemas, and findTextMatches against ReDoS and crashes', () => {
    // 1. filter.ts glob handles ? literally and runs in linear time
    const r = makeRequest({ id: 'g1', url: 'https://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaac.test/' })
    const tFilter = Date.now()
    expect(() => filterRequests([r], { query: 'host:a???*', quick: 'all', onlyInScope: false })).not.toThrow()
    expect(filterRequests([r], { query: `host:${'*a'.repeat(30)}*b`, quick: 'all', onlyInScope: false })).toEqual([])
    expect(Date.now() - tFilter).toBeLessThan(50)

    // 2. observations STACK_TRACE runs linearly on repeated 'at a ('
    const tObs = Date.now()
    const errReq = makeRequest({
      id: 'obs1',
      url: 'https://api.example.com/err',
      response: { status: 500, statusText: 'Err', protocol: 'HTTP/1.1', headers: [], mimeType: 'text/plain', fromCache: false }
    })
    observe([errReq], () => 'at a ('.repeat(10_000))
    expect(Date.now() - tObs).toBeLessThan(100)

    // 3. jsRecon extractInlineScripts runs linearly on repeated unclosed <script>
    const tJs = Date.now()
    const htmlReq = makeRequest({
      id: 'html1',
      url: 'https://api.example.com/index.html',
      resourceType: 'Document',
      response: { status: 200, statusText: 'OK', protocol: 'HTTP/1.1', headers: [], mimeType: 'text/html', fromCache: false }
    })
    runJsRecon([htmlReq], () => '<script>'.repeat(10_000))
    expect(Date.now() - tJs).toBeLessThan(150)

    // 4. redaction PEM scanner runs linearly on unclosed BEGIN headers
    const tRed = Date.now()
    const unclosedPem = '-----BEGIN RSA PRIVATE KEY-----\n'.repeat(4000)
    expect(redactText(unclosedPem).count).toBe(0)
    expect(Date.now() - tRed).toBeLessThan(100)

    // 5. OpenAPI resists exponential allOf, prototype $ref traversal, toString property crash, null mediaObj, and substitutes server variables
    const tOa = Date.now()
    const bomb: any = {
      openapi: '3.0.0',
      servers: [{ url: 'https://{env}.api.example.com/{ver}', variables: { env: { default: 'prod' }, ver: { default: 'v2' } } }],
      components: {
        schemas: {
          L0: { type: 'object', properties: { toString: { type: 'string', example: 'not-a-fn' } } },
          L1: { allOf: Array.from({ length: 50 }, () => ({ $ref: '#/components/schemas/L0' })) },
          L2: { allOf: Array.from({ length: 50 }, () => ({ $ref: '#/components/schemas/L1' })) },
          L3: { allOf: Array.from({ length: 50 }, () => ({ $ref: '#/components/schemas/L2' })) },
          L4: { allOf: Array.from({ length: 50 }, () => ({ $ref: '#/components/schemas/L3' })) }
        }
      },
      paths: {
        '/items/{id}/sub/{id}': {
          parameters: [{ name: 'id', in: 'path', schema: { type: 'string' } }, { name: 'q', in: 'query', schema: { $ref: '#/components/schemas/L0' } }],
          post: {
            parameters: [{ name: 'q', in: 'query', schema: { type: 'string', example: 'override' } }, { name: 'p', in: 'query', schema: { $ref: '#/__proto__/constructor' } }],
            requestBody: { content: { 'text/plain': null, 'application/json': { schema: { $ref: '#/components/schemas/L4' } } } }
          }
        }
      }
    }
    const parsed = parseOpenApi(bomb)
    expect(Date.now() - tOa).toBeLessThan(150)
    expect(parsed).toHaveLength(1)
    expect(parsed[0].request.url).toContain('https://prod.api.example.com/v2/items/{{id}}/sub/{{id}}')
    expect(parsed[0].request.url).toContain('q=override')

    // 6. findTextMatches rejects catastrophic regexes cleanly
    const tFind = Date.now()
    const badFind = findTextMatches('a'.repeat(40) + '!', '(a+)+$', { regex: true })
    expect(badFind.error).toBeDefined()
    expect(Date.now() - tFind).toBeLessThan(50)
  })
})
