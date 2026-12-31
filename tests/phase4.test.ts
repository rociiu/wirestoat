import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { describe, expect, it, vi } from 'vitest'
import { maskSecret, parseSourceMap, runJsRecon } from '../src/shared/jsRecon'
import {
  buildSampleOperation,
  formatGraphqlBody,
  isGraphqlRequest,
  parseGraphqlBody,
  parseIntrospection
} from '../src/shared/graphql'
import { observe } from '../src/shared/observations'
import { buildOastPayload, normalizePolledCallbacks, sanitizeOastConfig } from '../src/shared/oast'
import { DomMonitor } from '../src/main/capture/domMonitor'
import { WirestoatDb } from '../src/main/db/database'
import { Controller } from '../src/main/controller'
import { NodeHttpEngine } from '../src/main/replay/engine'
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

describe('Phase 4: JS Recon & Source Map Parsing', () => {
  it('extracts endpoints, SPA routes, GraphQL ops, cloud buckets, masked secrets, and source maps', () => {
    const jsReq = makeRequest({
      id: 'js1',
      url: 'https://app.target.test/assets/main.js',
      host: 'app.target.test',
      path: '/assets/main.js',
      resourceType: 'Script',
      inScope: true,
      response: { status: 200, statusText: 'OK', protocol: 'h2', headers: [], mimeType: 'application/javascript', fromCache: false }
    })
    const htmlReq = makeRequest({
      id: 'doc1',
      url: 'https://app.target.test/',
      host: 'app.target.test',
      path: '/',
      resourceType: 'Document',
      inScope: true,
      response: { status: 200, statusText: 'OK', protocol: 'h2', headers: [], mimeType: 'text/html', fromCache: false }
    })
    const mapReq = makeRequest({
      id: 'map1',
      url: 'https://app.target.test/assets/main.js.map',
      host: 'app.target.test',
      path: '/assets/main.js.map',
      resourceType: 'Other',
      inScope: true,
      response: { status: 200, statusText: 'OK', protocol: 'h2', headers: [], mimeType: 'application/json', fromCache: false }
    })

    const bodies: Record<string, string> = {
      js1: `
        fetch("/api/v2/admin/export");
        const routes = [{ path: "/settings/billing" }];
        const q = \`mutation DeleteInvoice($id: ID!) { deleteInvoice(id: $id) }\`;
        const bucket = "https://acme-uploads.s3.amazonaws.com/invoices";
        const key = "AKIAIOSFODNN7EXAMPLE";
      `,
      doc1: `<html><body><script>window.__API="/internal/debug/status";</script></body></html>`,
      map1: JSON.stringify({
        version: 3,
        sources: ['webpack:///src/api.ts'],
        sourcesContent: ['export const secretUrl = "/api/v3/hidden-report";']
      })
    }

    const sm = parseSourceMap(bodies.map1, { requestId: 'map1', url: mapReq.url, host: mapReq.host })
    expect(sm?.files).toHaveLength(1)
    expect(maskSecret('AKIAIOSFODNN7EXAMPLE')).toBe('AKIAIO…MPLE')

    const report = runJsRecon([jsReq, htmlReq, mapReq], (id) => bodies[id])
    expect(report.scannedScripts).toBe(3)
    expect(report.sourceMaps).toHaveLength(1)
    const values = report.findings.map((f) => `${f.kind}:${f.value}`)
    expect(values).toContain('endpoint:/api/v2/admin/export')
    expect(values).toContain('endpoint:/internal/debug/status')
    expect(values).toContain('endpoint:/api/v3/hidden-report')
    expect(values).toContain('route:/settings/billing')
    expect(values).toContain('graphql:DeleteInvoice')
    expect(values).toContain('bucket:https://acme-uploads.s3.amazonaws.com/invoices')
    expect(values).toContain('secret:AKIAIO…MPLE')
  })
})

describe('Phase 4: GraphQL Workbench & Introspection', () => {
  const sampleIntrospection = {
    data: {
      __schema: {
        queryType: { name: 'Query' },
        mutationType: { name: 'Mutation' },
        types: [
          {
            kind: 'OBJECT',
            name: 'Query',
            fields: [
              {
                name: 'order',
                args: [{ name: 'id', type: { kind: 'NON_NULL', name: null, ofType: { kind: 'SCALAR', name: 'ID' } } }],
                type: { kind: 'OBJECT', name: 'Order' }
              }
            ]
          },
          {
            kind: 'OBJECT',
            name: 'Mutation',
            fields: [
              {
                name: 'updateEmail',
                args: [{ name: 'email', type: { kind: 'SCALAR', name: 'String' } }],
                type: { kind: 'SCALAR', name: 'Boolean' }
              }
            ]
          },
          {
            kind: 'OBJECT',
            name: 'Order',
            fields: [
              { name: 'id', args: [], type: { kind: 'SCALAR', name: 'ID' } },
              { name: 'total', args: [], type: { kind: 'SCALAR', name: 'Int' } }
            ]
          }
        ]
      }
    }
  }

  it('parses introspection schemas, generates sample queries/variables, and round-trips GraphQL request bodies', () => {
    const schema = parseIntrospection(sampleIntrospection, 'https://api.example.com/graphql')
    expect(schema.queries).toHaveLength(1)
    expect(schema.mutations).toHaveLength(1)

    const built = buildSampleOperation(schema, 'query', 'order')
    expect(built.query).toContain('query Order($id: ID!)')
    expect(built.query).toContain('order(id: $id)')
    expect(built.query).toContain('total')
    expect(JSON.parse(built.variables)).toEqual({ id: '1' })

    const formatted = formatGraphqlBody(built.query, built.variables, built.operationName)
    expect(formatted.variablesError).toBeUndefined()
    expect(isGraphqlRequest({ url: 'https://api.example.com/api', headers: [], body: formatted.body })).toBe(true)
    const parsed = parseGraphqlBody(formatted.body)
    expect(parsed.query).toBe(built.query)
    expect(JSON.parse(parsed.variables)).toEqual({ id: '1' })
  })

  it('introspects a loopback GraphQL server through Controller with scope enforcement', async () => {
    const server = http.createServer((_req, res) => {
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify(sampleIntrospection))
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as AddressInfo).port
    const db = new WirestoatDb(':memory:')
    try {
      const fakeUi: any = { isDestroyed: () => false, webContents: { isDestroyed: () => false, send: vi.fn(), isFocused: () => true, focus: () => {} } }
      const ctrl = new Controller(db, fakeUi, new NodeHttpEngine())
      await expect(ctrl.introspectGraphql(`http://127.0.0.1:${port}/graphql`)).rejects.toThrow(/scope/i)
      ctrl.addScope(`127.0.0.1:${port}`, 'include')
      const schema = await ctrl.introspectGraphql(`http://127.0.0.1:${port}/graphql`)
      expect(schema.queries[0].name).toBe('order')
    } finally {
      db.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
})

describe('Phase 4: Passive Security Leads & Opt-In DOM Monitor', () => {
  it('flags reflected inputs, redirect params, cache hits, interesting params, and secret leaks as bounty leads', () => {
    const req = makeRequest({
      id: 'lead1',
      url: 'https://shop.target.test/search?q=uniqueNeedle123&next=https://other.site&user_id=7',
      host: 'shop.target.test',
      path: '/search',
      query: 'q=uniqueNeedle123&next=https://other.site&user_id=7',
      resourceType: 'Document',
      inScope: true,
      response: {
        status: 200,
        statusText: 'OK',
        protocol: 'h2',
        headers: [
          ['X-Cache', 'HIT'],
          ['Age', '42'],
          ['Vary', 'Accept-Encoding']
        ],
        mimeType: 'text/html',
        fromCache: false
      }
    })
    const body = '<html><body>Results for uniqueNeedle123 — key AKIAIOSFODNN7EXAMPLE</body></html>'
    const obs = observe([req], (id) => (id === 'lead1' ? body : undefined))
    const keys = obs.map((o) => o.key)
    expect(keys).toContain('reflected:q@shop.target.test')
    expect(keys).toContain('redirect-param:next@shop.target.test')
    expect(keys).toContain('interesting-params:user_id@shop.target.test')
    expect(keys).toContain('cache-hit@shop.target.test')
    expect(keys).toContain('secret-leak@shop.target.test')
    expect(obs.find((o) => o.key === 'reflected:q@shop.target.test')?.tier).toBe('lead')
  })

  it('DomMonitor stays off until opted in and captures postMessage / DOM sink bindings', async () => {
    const calls: string[] = []
    const cdp = {
      send: vi.fn(async (method: string, _params?: unknown) => {
        calls.push(method)
        return method === 'Page.addScriptToEvaluateOnNewDocument' ? { identifier: 'scr-1' } : {}
      })
    }
    const changed = vi.fn()
    const mon = new DomMonitor('tab-1', changed)
    expect(mon.enabled).toBe(false)
    expect(mon.onBinding({ name: '__wirestoatDomMonitor', payload: '{}' })).toBe(false)

    await mon.setEnabled(cdp as any, true)
    expect(mon.enabled).toBe(true)
    expect(calls).toContain('Runtime.addBinding')
    expect(calls).toContain('Page.addScriptToEvaluateOnNewDocument')
    const bindingCall = cdp.send.mock.calls.find(([m]: unknown[]) => m === 'Runtime.addBinding')
    const bindingName = (bindingCall?.[1] as { name?: string } | undefined)?.name ?? '__wirestoatDomMonitor'

    const handled = mon.onBinding({
      name: bindingName,
      payload: JSON.stringify({
        kind: 'postMessage-listener',
        subject: 'onMsg',
        detail: 'function onMsg(e) { eval(e.data) }',
        flag: 'No .origin check detected in handler'
      })
    })
    expect(handled).toBe(true)
    expect(mon.events).toHaveLength(1)
    expect(mon.events[0].flag).toContain('No .origin check')

    await mon.setEnabled(cdp as any, false)
    expect(mon.enabled).toBe(false)
    expect(calls).toContain('Page.removeScriptToEvaluateOnNewDocument')
  })
})

describe('Phase 4: BYO OAST / Webhook Poller & {{oast}} Correlation', () => {
  it('builds payloads, expands {{oast}} in Repeater, polls a collector, and correlates hits', async () => {
    const cfg = sanitizeOastConfig({ mode: 'webhook', baseDomain: 'https://hooks.local/in', pollUrl: 'https://hooks.local/events', enabled: true })
    expect(buildOastPayload(cfg, 'tb1234')).toBe('https://hooks.local/in/tb1234')

    const hits: Array<Record<string, unknown>> = []
    const server = http.createServer((req, res) => {
      if (req.url?.startsWith('/in/')) {
        hits.push({
          id: `hit-${hits.length + 1}`,
          protocol: 'http',
          method: req.method,
          path: req.url,
          remoteAddress: '127.0.0.1',
          rawRequest: `${req.method} ${req.url} HTTP/1.1`,
          timestamp: Date.now()
        })
        res.end('ok')
        return
      }
      if (req.url === '/events') {
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify({ data: hits }))
        return
      }
      if (req.url?.startsWith('/trigger')) {
        const u = new URL(req.url, 'http://127.0.0.1')
        const cb = u.searchParams.get('cb')
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify({ receivedCallbackUrl: cb }))
        return
      }
      res.statusCode = 404
      res.end()
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as AddressInfo).port
    const db = new WirestoatDb(':memory:')

    try {
      const fakeUi: any = { isDestroyed: () => false, webContents: { isDestroyed: () => false, send: vi.fn(), isFocused: () => true, focus: () => {} } }
      const ctrl = new Controller(db, fakeUi, new NodeHttpEngine())
      ctrl.setOastConfig({
        enabled: false,
        mode: 'webhook',
        baseDomain: `http://127.0.0.1:${port}/in`,
        pollUrl: `http://127.0.0.1:${port}/events`
      })

      const replay = await ctrl.createReplay({
        name: 'Callback test',
        request: { method: 'GET', url: `http://127.0.0.1:${port}/trigger?cb={{oast}}`, headers: [], body: '' }
      })
      const attempt = await ctrl.sendReplay(replay.id, replay.request)
      const cbUrl = JSON.parse(attempt.response!.body).receivedCallbackUrl as string
      expect(cbUrl).toMatch(new RegExp(`^http://127\\.0\\.0\\.1:${port}/in/tb`))

      // Simulate external service calling back to the generated correlation URL
      await fetch(cbUrl)

      const polled = await ctrl.pollOast()
      expect(polled.callbacks).toHaveLength(1)
      expect(polled.callbacks[0].matchedLabel).toContain('Repeater')
      expect(polled.callbacks[0].matchedSourceUrl).toContain('/trigger')

      // Pure normalizer check
      const norm = normalizePolledCallbacks(hits, polled.payloads)
      expect(norm[0].matchedPayloadId).toBe(polled.payloads[0].id)
    } finally {
      db.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
})
