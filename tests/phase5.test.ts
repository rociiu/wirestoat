import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { calculateCvss31, parseCvss31, redactText } from '../src/shared/redaction'
import { findingToMarkdown } from '../src/shared/notebook'
import { parseOpenApi } from '../src/shared/openapi'
import { LocalProxyServer } from '../src/main/proxy/localProxy'
import { WirestoatDb } from '../src/main/db/database'
import { Controller } from '../src/main/controller'
import { NodeHttpEngine } from '../src/main/replay/engine'
import { makeRequest } from './helpers'

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir() },
  session: { fromPartition: () => ({ cookies: { get: async () => [] }, setProxy: async () => {} }) },
  dialog: {},
  BaseWindow: class {},
  BrowserWindow: class {},
  WebContentsView: class {},
  Menu: {},
  clipboard: {}
}))

describe('Phase 5: CVSS v3.1 Calculator & Report Redaction', () => {
  it('calculates official CVSS v3.1 scores and parses vector strings', () => {
    const crit = calculateCvss31({ AV: 'N', AC: 'L', PR: 'N', UI: 'N', S: 'U', C: 'H', I: 'H', A: 'H' })
    expect(crit.score).toBe(9.8)
    expect(crit.severity).toBe('Critical')
    expect(parseCvss31(crit.vector)).toEqual({ AV: 'N', AC: 'L', PR: 'N', UI: 'N', S: 'U', C: 'H', I: 'H', A: 'H' })

    const med = calculateCvss31({ AV: 'N', AC: 'L', PR: 'L', UI: 'N', S: 'U', C: 'H', I: 'N', A: 'N' })
    expect(med.score).toBe(6.5)
    expect(med.severity).toBe('Medium')

    const none = calculateCvss31({ AV: 'N', AC: 'L', PR: 'N', UI: 'N', S: 'U', C: 'N', I: 'N', A: 'N' })
    expect(none.score).toBe(0)
    expect(none.severity).toBe('Informational')
  })

  it('redacts auth headers, cookies, JWTs, API keys, and emails while preserving structure', () => {
    const raw = [
      'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NSJ9.abcdef123456',
      'Cookie: sid=secret999; theme=dark',
      'Email: alice@corp.example',
      'AWS: AKIAIOSFODNN7EXAMPLE'
    ].join('\n')
    const res = redactText(raw)
    expect(res.count).toBeGreaterThanOrEqual(4)
    expect(res.text).toContain('Authorization: [REDACTED_AUTH]')
    expect(res.text).toContain('Cookie: sid=[REDACTED]; theme=[REDACTED]')
    expect(res.text).toContain('Email: [REDACTED_EMAIL]')
    expect(res.text).toContain('AWS: [REDACTED_SECRET]')
    expect(res.text).not.toContain('secret999')
    expect(res.text).not.toContain('alice@corp.example')
  })

  it('exports a redacted report folder bundle with real screenshot files', async () => {
    const db = new WirestoatDb(':memory:')
    const tempDir = await mkdtemp(join(tmpdir(), 'tb-bundle-'))
    try {
      const fakeUi: any = { isDestroyed: () => false, webContents: { isDestroyed: () => false, send: vi.fn(), isFocused: () => true, focus: () => {} } }
      const ctrl = new Controller(db, fakeUi, new NodeHttpEngine())
      const f = await ctrl.createFinding('Order IDOR', [
        { kind: 'screenshot', dataUrl: `data:image/png;base64,${Buffer.from('fake-png-bytes').toString('base64')}`, url: 'https://shop.example/orders/9', summary: 'Order screen' }
      ])
      const updated = db.updateFinding(f.id, {
        severity: 'High',
        cvssScore: 7.5,
        cvssVector: 'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:N/A:N',
        cwe: 'CWE-639',
        asset: 'api.shop.example/orders/:id',
        notes: 'Contact alice@shop.example with Authorization: Bearer secret123',
        steps: '1. Send GET /orders/9',
        impact: 'Exposes customer PII',
        remediation: 'Check ownership on server'
      })!
      expect(findingToMarkdown(updated, { redact: true })).toContain('**CWE:** CWE-639')

      const exported = await ctrl.exportFindingBundle(f.id, { redact: true, targetDir: tempDir })
      expect(exported?.files).toEqual(['report.md', 'screenshot-1.png'])
      const md = await readFile(join(exported!.dir, 'report.md'), 'utf8')
      expect(md).toContain('![Order screen](./screenshot-1.png)')
      expect(md).toContain('[REDACTED_EMAIL]')
      expect(md).not.toContain('alice@shop.example')
      const png = await readFile(join(exported!.dir, 'screenshot-1.png'))
      expect(png.toString('utf8')).toBe('fake-png-bytes')
    } finally {
      db.close()
      await rm(tempDir, { recursive: true, force: true })
    }
  })
})

describe('Phase 5: OpenAPI Importer, Traffic Annotations & Regex Search', () => {
  it('parses OpenAPI 3.x operations into Repeater requests with path vars and sample JSON', () => {
    const spec = {
      openapi: '3.0.3',
      servers: [{ url: 'https://api.acme.test/v1' }],
      paths: {
        '/users/{id}': {
          get: {
            summary: 'Get User',
            parameters: [
              { name: 'id', in: 'path' },
              { name: 'verbose', in: 'query', schema: { type: 'boolean' } }
            ]
          },
          patch: {
            operationId: 'updateUser',
            parameters: [{ name: 'id', in: 'path' }],
            requestBody: {
              content: {
                'application/json': {
                  schema: { type: 'object', properties: { role: { type: 'string', example: 'member' } } }
                }
              }
            }
          }
        }
      }
    }
    const items = parseOpenApi(spec)
    expect(items).toHaveLength(2)
    expect(items[0].name).toBe('Get User')
    expect(items[0].request.url).toBe('https://api.acme.test/v1/users/{{id}}?verbose=true')
    expect(items[1].request.method).toBe('PATCH')
    expect(JSON.parse(items[1].request.body)).toEqual({ role: 'member' })
  })

  it('persists Traffic row annotations and searches headers + bodies with regex', () => {
    const db = new WirestoatDb(':memory:')
    try {
      const fakeUi: any = { isDestroyed: () => false, webContents: { isDestroyed: () => false, send: vi.fn(), isFocused: () => true, focus: () => {} } }
      const ctrl = new Controller(db, fakeUi, new NodeHttpEngine())
      const r1 = makeRequest({
        id: 'r1',
        url: 'https://api.test/a',
        response: { status: 200, statusText: 'OK', protocol: 'HTTP/1.1', headers: [['X-Custom-Marker', 'trace-9941']], mimeType: 'application/json', fromCache: false }
      })
      ctrl.traffic.upsert(r1)
      ;(ctrl as any).bodies.set('r1', { body: '{"invoice":"INV-2026"}', base64Encoded: false, size: 22, truncated: false }, 22)

      const annotated = ctrl.setRequestAnnotation('r1', { color: 'orange', note: 'Check IDOR here' })
      expect(annotated?.tagColor).toBe('orange')
      expect(annotated?.note).toBe('Check IDOR here')
      expect(db.listRequests(ctrl.workspace.project.id)[0].tagColor).toBe('orange')

      // Regex search in body
      expect(ctrl.searchBodies('/INV-\\d{4}/')).toHaveLength(1)
      // Regex search in response headers
      const r2 = makeRequest({
        id: 'r2',
        url: 'https://api.test/b',
        response: { status: 200, statusText: 'OK', protocol: 'HTTP/1.1', headers: [['X-Build-Id', 'sha-887766']], mimeType: 'text/plain', fromCache: false }
      })
      ctrl.traffic.upsert(r2)
      const hdrHits = ctrl.searchBodies('/sha-\\d{6}/')
      expect(hdrHits).toHaveLength(1)
      expect(hdrHits[0].requestId).toBe('r2')
      expect(hdrHits[0].snippet).toContain('[Header]')
    } finally {
      db.close()
    }
  })
})

describe('Phase 5: Local HTTP Developer Proxy', () => {
  it('forwards HTTP traffic and captures it tagged as source="proxy"', async () => {
    const target = http.createServer((req, res) => {
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ proxiedPath: req.url }))
    })
    await new Promise<void>((resolve) => target.listen(0, '127.0.0.1', resolve))
    const targetPort = (target.address() as AddressInfo).port

    const captured: Array<{ url: string; source?: string; body?: string }> = []
    const caDir = await mkdtemp(join(tmpdir(), 'tb-proxy-ca-'))
    const proxyPort = 18080 + Math.floor(Math.random() * 10000)
    const proxy = new LocalProxyServer(caDir, {
      defaultSessionId: () => 's1',
      isInScope: () => true,
      ignoreTlsErrors: () => true,
      onRequest: (req, body) => captured.push({ url: req.url, source: req.source, body: body?.body }),
      onStateChange: () => {}
    })

    try {
      await proxy.applyConfig({ enabled: true, host: '127.0.0.1', port: proxyPort, mitmTls: false })
      expect(proxy.state().running).toBe(true)

      const resBody = await new Promise<string>((resolve, reject) => {
        const req = http.request(
          { host: '127.0.0.1', port: proxyPort, method: 'GET', path: `http://127.0.0.1:${targetPort}/v1/hello` },
          (res) => {
            const chunks: Buffer[] = []
            res.on('data', (c: Buffer) => chunks.push(c))
            res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
          }
        )
        req.on('error', reject)
        req.end()
      })
      expect(JSON.parse(resBody)).toEqual({ proxiedPath: '/v1/hello' })
      expect(captured).toHaveLength(1)
      expect(captured[0].source).toBe('proxy')
      expect(captured[0].url).toBe(`http://127.0.0.1:${targetPort}/v1/hello`)
      expect(captured[0].body).toContain('/v1/hello')
    } finally {
      await proxy.stop()
      await new Promise<void>((resolve) => target.close(() => resolve()))
      await rm(caDir, { recursive: true, force: true })
    }
  })
})
