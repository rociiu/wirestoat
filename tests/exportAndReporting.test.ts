import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

const { showOpenDialogMock, showSaveDialogMock } = vi.hoisted(() => ({
  showOpenDialogMock: vi.fn(async () => ({ canceled: true, filePaths: [] })),
  showSaveDialogMock: vi.fn(async () => ({ canceled: true, filePath: undefined }))
}))

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir() },
  session: {},
  dialog: { showOpenDialog: showOpenDialogMock, showSaveDialog: showSaveDialogMock },
  BaseWindow: class {},
  BrowserWindow: class {},
  WebContentsView: class {},
  Menu: {},
  clipboard: {}
}))

import { buildHar, parseHar } from '../src/shared/importExport'
import { projectReportToHtml, projectReportToMarkdown, sortFindingsBySeverity } from '../src/shared/notebook'
import { publishProjectBundle, publishProjectHtml } from '../src/main/reportBundle'
import { WirestoatDb } from '../src/main/db/database'
import { Controller } from '../src/main/controller'
import type { BodyResult, Finding, NetworkRequest } from '../src/shared/types'

function sampleRequest(overrides: Partial<NetworkRequest> = {}): NetworkRequest {
  return {
    id: 'req-1',
    cdpId: 'cdp-1',
    tabId: 'tab-1',
    sessionId: 'sess-1',
    method: 'POST',
    url: 'https://api.example.com/v1/orders?expand=items',
    scheme: 'https',
    host: 'api.example.com',
    path: '/v1/orders',
    query: 'expand=items',
    headers: [
      ['Content-Type', 'application/json'],
      ['Cookie', 'sid=abc123; theme=dark']
    ],
    postData: '{"itemId":42}',
    hasPostData: true,
    resourceType: 'Fetch',
    initiator: { type: 'script' },
    timestamp: 1_700_000_000_000,
    duration: 84,
    finished: true,
    inScope: true,
    response: {
      status: 201,
      statusText: 'Created',
      protocol: 'HTTP/1.1',
      headers: [
        ['Content-Type', 'application/json'],
        ['Set-Cookie', 'csrf=xyz789; Path=/; HttpOnly']
      ],
      mimeType: 'application/json',
      fromCache: false,
      size: 29,
      bodySize: 29
    },
    ...overrides
  }
}

function sampleFinding(overrides: Partial<Finding> = {}): Finding {
  return {
    id: 'f-1',
    projectId: 'p-1',
    title: 'Sample Finding',
    status: 'Confirmed',
    severity: 'High',
    cvssScore: 7.5,
    cvssVector: 'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:N/A:N',
    cwe: 'CWE-639',
    asset: 'api.example.com/v1/orders/:id',
    steps: '1. Replay GET /v1/orders/42 with another identity.\n2. Observe Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.signature1234567890',
    impact: 'Unauthorized order disclosure.',
    remediation: 'Enforce ownership checks server-side.',
    notes: 'Confirmed across Alice and Bob identities.',
    tags: ['idor', 'authz'],
    evidence: [],
    createdAt: 1000,
    updatedAt: 2000,
    ...overrides
  }
}

describe('Step 9: HAR 1.2 Export, Combined Engagement Reports, and Restore Limits', () => {
  it('builds a valid HAR 1.2 archive that round-trips cleanly through parseHar', () => {
    const req = sampleRequest()
    const bodyMap = new Map<string, BodyResult>([
      ['req-1', { body: '{"id":1001,"status":"created"}', base64Encoded: false, size: 30, truncated: false }]
    ])
    const har = buildHar([req], (id) => bodyMap.get(id))
    expect(har.log.version).toBe('1.2')
    expect(har.log.entries).toHaveLength(1)

    const entry = har.log.entries[0] as any
    expect(entry.request.method).toBe('POST')
    expect(entry.request.cookies).toEqual([
      { name: 'sid', value: 'abc123' },
      { name: 'theme', value: 'dark' }
    ])
    expect(entry.request.queryString).toEqual([{ name: 'expand', value: 'items' }])
    expect(entry.request.postData.text).toBe('{"itemId":42}')
    expect(entry.response.status).toBe(201)
    expect(entry.response.cookies).toEqual([{ name: 'csrf', value: 'xyz789' }])
    expect(entry.response.content.text).toBe('{"id":1001,"status":"created"}')

    let n = 0
    const parsed = parseHar(har, {
      sessionId: 'sess-2',
      isInScope: () => true,
      newId: () => `imp-${++n}`
    })
    expect(parsed.requests).toHaveLength(1)
    expect(parsed.requests[0].url).toBe(req.url)
    expect(parsed.requests[0].postData).toBe('{"itemId":42}')
    expect(parsed.requests[0].resourceType).toBe('Fetch')
    expect(parsed.bodies.get('imp-1')?.body).toBe('{"id":1001,"status":"created"}')
  })

  it('sorts findings by severity/CVSS and generates redacted Markdown + safely escaped standalone HTML reports', () => {
    const low = sampleFinding({ id: 'f-low', title: 'Low Issue', severity: 'Low', cvssScore: 3.1, status: 'Confirmed', createdAt: 100 })
    const crit = sampleFinding({
      id: 'f-crit',
      title: 'Critical <script>alert(1)</script> Issue',
      severity: 'Critical',
      cvssScore: 9.8,
      status: 'Confirmed',
      createdAt: 200,
      evidence: [
        {
          id: 'ev-shot',
          kind: 'screenshot',
          addedAt: 200,
          summary: 'Admin <b>panel</b>',
          url: 'https://admin.example.com/',
          dataUrl: 'data:image/png;base64,iVBORw0KGgo='
        }
      ]
    })
    const fp = sampleFinding({ id: 'f-fp', title: 'False Positive', severity: 'High', status: 'False Positive', createdAt: 50 })

    const sorted = sortFindingsBySeverity([low, crit, fp])
    expect(sorted.map((f) => f.id)).toEqual(['f-crit', 'f-fp', 'f-low'])

    const md = projectReportToMarkdown([low, crit, fp], {
      projectName: 'Acme Q4',
      scopePatterns: ['*.example.com'],
      redact: true,
      includeClosed: false
    })
    expect(md).toContain('# Security Assessment Report — Acme Q4')
    expect(md).toContain('| Critical | 1 |')
    expect(md).toContain('| Low | 1 |')
    expect(md).not.toContain('False Positive')
    expect(md).not.toContain('signature1234567890')
    expect(md).toContain('## 1. Critical')
    expect(md).toContain('## 2. Low Issue')

    const html = projectReportToHtml([low, crit, fp], {
      projectName: 'Acme <Q4>',
      scopePatterns: ['*.example.com'],
      redact: true,
      includeClosed: false
    })
    expect(html).toContain('Acme &lt;Q4&gt;')
    expect(html).toContain('Critical &lt;script&gt;alert(1)&lt;/script&gt; Issue')
    expect(html).not.toContain('<script>alert(1)</script>')
    expect(html).not.toContain('signature1234567890')
    expect(html).toContain('src="data:image/png;base64,iVBORw0KGgo="')
  })

  it('publishes combined folder bundle (MD + HTML + screenshots) and standalone HTML via Controller', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'wirestoat-step9-'))
    const db = new WirestoatDb(join(dir, 'test.db'))
    try {
      const ui: any = { isDestroyed: () => false, webContents: { isDestroyed: () => false, send: () => {}, mainFrame: { isDestroyed: () => false, detached: false } } }
      const ctrl = new Controller(db, ui)
      try {
        // Seed a captured request + cached response body for HAR export
        const req = sampleRequest({ id: 'har-req-1', sessionId: ctrl.workspace.defaultSession().id })
        ctrl.traffic.upsert(req)
        ctrl.traffic.flushNow()
        db.saveResponseBody(ctrl.workspace.project.id, req.id, { body: '{"ok":true}', base64Encoded: false, size: 11, truncated: false }, 50)

        const harPath = join(dir, 'out.har')
        const exportedHar = await ctrl.exportHar({ targetPath: harPath })
        expect(exportedHar).toEqual({ path: harPath, count: 1 })
        const harJson = JSON.parse(readFileSync(harPath, 'utf8'))
        expect(harJson.log.entries).toHaveLength(1)
        expect(harJson.log.entries[0].response.content.text).toBe('{"ok":true}')

        // Seed findings and export both bundle and standalone HTML
        const f1 = db.createFinding(ctrl.workspace.project.id, 'Auth Bypass', [
          {
            kind: 'screenshot',
            summary: 'Dashboard view',
            url: 'https://api.example.com/admin',
            dataUrl: 'data:image/png;base64,iVBORw0KGgo='
          }
        ])
        db.updateFinding(f1.id, { severity: 'Critical', cvssScore: 9.1, status: 'Confirmed' })
        const f2 = db.createFinding(ctrl.workspace.project.id, 'Info Header', [])
        db.updateFinding(f2.id, { severity: 'Low', status: 'Resolved' })

        const bundleOut = await ctrl.exportProjectReport({ format: 'bundle', redact: true, includeClosed: true, targetPath: join(dir, 'bundles') })
        expect(bundleOut?.count).toBe(2)
        expect(bundleOut?.files).toContain('report.md')
        expect(bundleOut?.files).toContain('report.html')
        expect(bundleOut?.files).toContain('finding-1-screenshot-1.png')
        const bundleMd = readFileSync(join(bundleOut!.path, 'report.md'), 'utf8')
        expect(bundleMd).toContain('./finding-1-screenshot-1.png')

        const htmlPath = join(dir, 'engagement.html')
        const htmlOut = await ctrl.exportProjectReport({ format: 'html', redact: true, includeClosed: false, targetPath: htmlPath })
        expect(htmlOut?.count).toBe(1)
        const htmlContent = readFileSync(htmlPath, 'utf8')
        expect(htmlContent).toContain('Auth Bypass')
        expect(htmlContent).not.toContain('Info Header')
      } finally {
        ctrl.dispose()
      }

      // Direct reportBundle helpers smoke check
      const directHtml = join(dir, 'direct.html')
      const res = await publishProjectHtml(directHtml, 'Direct', [sampleFinding()], { redact: true })
      expect(res.count).toBe(1)
      const directBundle = await publishProjectBundle(join(dir, 'direct-bundle'), 'Direct', [sampleFinding()], { redact: true })
      expect(directBundle.files).toEqual(['report.md', 'report.html'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('strips targetDir and targetPath from renderer IPC export handlers', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'wirestoat-ipc-export-'))
    const db = new WirestoatDb(':memory:')
    const ui: any = { isDestroyed: () => false, webContents: { isDestroyed: () => false, send: vi.fn(), isFocused: () => true, focus: () => {} } }
    const ctrl = new Controller(db, ui)
    try {
      const f = db.createFinding(ctrl.workspace.project.id, 'Secret', [])
      const handlers = ctrl.extraHandlers()
      showOpenDialogMock.mockClear()
      showSaveDialogMock.mockClear()

      const r1 = await handlers['notebook.exportBundle'](f.id, { redact: false, targetDir: join(dir, 'bypass-bundle') })
      expect(r1).toBeNull()
      expect(showOpenDialogMock).toHaveBeenCalledTimes(1)

      const r2 = await handlers['notebook.exportAll']({ format: 'html', redact: false, targetPath: join(dir, 'bypass.html') })
      expect(r2).toBeNull()
      expect(showSaveDialogMock).toHaveBeenCalledTimes(1)

      const r3 = await handlers['notebook.exportAll']({ format: 'bundle', targetPath: join(dir, 'bypass-all') })
      expect(r3).toBeNull()
      expect(showOpenDialogMock).toHaveBeenCalledTimes(2)
    } finally {
      ctrl.dispose()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('prevents stored XSS via crafted severity/metadata and includes strict offline CSP in exported HTML reports', () => {
    const crafted = sampleFinding({
      severity: '"><img src=x onerror=alert(1)><span class="' as any,
      cvssScore: 'bad' as any,
      tags: ['<script>alert(2)</script>']
    })
    const html = projectReportToHtml([crafted], { projectName: 'Proj <svg onload=alert(3)>' })
    expect(html).toContain('http-equiv="Content-Security-Policy"')
    expect(html).toContain("default-src 'none'")
    expect(html).not.toContain('<img src=x onerror=alert(1)>')
    expect(html).not.toContain('<script>alert(2)</script>')
    expect(html).not.toContain('<svg onload=alert(3)>')
    expect(html).toContain('sev-unrated')
  })
})
