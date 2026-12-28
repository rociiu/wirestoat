import { tmpdir } from 'node:os'
import { describe, expect, it, vi } from 'vitest'
import { filterRequests, matchesQuick } from '../src/shared/filter'
import { sanitizeNetworkSettings } from '../src/shared/importExport'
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

describe('Phase 6: Disk-Backed Response Body Cache', () => {
  it('persists response bodies in SQLite, survives memory cache clear, and supports regex search', async () => {
    const db = new WirestoatDb(':memory:')
    const fakeUi: any = { isDestroyed: () => false, webContents: { isDestroyed: () => false, send: vi.fn(), isFocused: () => true, focus: () => {} } }
    const ctrl = new Controller(db, fakeUi, new NodeHttpEngine())
    const pid = ctrl.workspace.project.id
    const req = makeRequest({ id: 'req-disk-1', url: 'https://api.example.test/v1/profile', path: '/v1/profile', status: 200 })
    ctrl.traffic.upsert(req)
    ctrl.traffic.flushNow()

    db.saveResponseBody(pid, req.id, { body: '{"secret_feature":"beta_flag_99"}', base64Encoded: false, size: 33, truncated: false }, 50)

    // In-memory LRU is empty — Controller.getBody and searchBodies should serve from SQLite.
    const body = await ctrl.getBody(req.id)
    expect('error' in body).toBe(false)
    if (!('error' in body)) expect(body.body).toContain('beta_flag_99')

    // Clearing in-memory LRU again, regex body search should still match from disk.
    ;(ctrl as any).bodies.clear()
    const matches = ctrl.searchBodies('/beta_flag_\\d+/')
    expect(matches).toHaveLength(1)
    expect(matches[0].requestId).toBe(req.id)
    expect(matches[0].snippet).toContain('beta_flag_99')

    const stats = db.responseBodyStats(pid)
    expect(stats.count).toBe(1)
    expect(stats.bytes).toBeGreaterThan(0)

    // Setting bodyCacheMaxMb to 0 prunes disk cache immediately.
    await ctrl.setNetworkSettings({ ...ctrl.networkSettings(), bodyCacheMaxMb: 0 })
    expect(db.responseBodyStats(pid)).toEqual({ count: 0, bytes: 0 })
    db.close()
  })

  it('prunes oldest cached bodies when exceeding the configured MB cap', () => {
    const db = new WirestoatDb(':memory:')
    const p = db.createProject('Cap Test')
    const chunk = 'A'.repeat(400 * 1024) // ~400 KB each
    db.saveResponseBody(p.id, 'r1', { body: chunk, base64Encoded: false, size: chunk.length, truncated: false }, 1)
    db.saveResponseBody(p.id, 'r2', { body: chunk, base64Encoded: false, size: chunk.length, truncated: false }, 1)
    db.saveResponseBody(p.id, 'r3', { body: chunk, base64Encoded: false, size: chunk.length, truncated: false }, 1)

    // 3 * 400 KB > 1 MB, so r1 should have been pruned while r2 and r3 remain.
    expect(db.getResponseBody(p.id, 'r1')).toBeUndefined()
    expect(db.getResponseBody(p.id, 'r2')).toBeDefined()
    expect(db.getResponseBody(p.id, 'r3')).toBeDefined()
    expect(db.responseBodyStats(p.id).bytes).toBeLessThanOrEqual(1024 * 1024)
    db.close()
  })

  it('sanitizes bodyCacheMaxMb within 0..500', () => {
    expect(sanitizeNetworkSettings({}).bodyCacheMaxMb).toBe(50)
    expect(sanitizeNetworkSettings({ bodyCacheMaxMb: -10 }).bodyCacheMaxMb).toBe(0)
    expect(sanitizeNetworkSettings({ bodyCacheMaxMb: 9999 }).bodyCacheMaxMb).toBe(500)
    expect(sanitizeNetworkSettings({ bodyCacheMaxMb: 120 }).bodyCacheMaxMb).toBe(120)
  })
})

describe('Phase 6: Traffic Filter Clauses (color, note, source, has)', () => {
  const r1 = { ...makeRequest({ id: 'a', url: 'https://t.test/a', hasPostData: true, postData: '{"x":1}' }), tagColor: 'red' as const, note: 'Possible IDOR', source: 'browser' as const }
  const r2 = { ...makeRequest({ id: 'b', url: 'https://t.test/b', failed: 'net::ERR_FAILED' }), source: 'proxy' as const }
  const r3 = { ...makeRequest({ id: 'c', url: 'https://t.test/c' }), tagColor: 'green' as const, source: 'import' as const }
  const all = [r1, r2, r3]

  it('filters by color, note, source, has, and free-text note search', () => {
    expect(filterRequests(all, { query: 'color:red', quick: 'all', onlyInScope: false })).toEqual([r1])
    expect(filterRequests(all, { query: 'color:any', quick: 'all', onlyInScope: false })).toEqual([r1, r3])
    expect(filterRequests(all, { query: 'note:idor', quick: 'all', onlyInScope: false })).toEqual([r1])
    expect(filterRequests(all, { query: 'idor', quick: 'all', onlyInScope: false })).toEqual([r1])
    expect(filterRequests(all, { query: 'source:proxy', quick: 'all', onlyInScope: false })).toEqual([r2])
    expect(filterRequests(all, { query: 'has:note', quick: 'all', onlyInScope: false })).toEqual([r1])
    expect(filterRequests(all, { query: 'has:color', quick: 'all', onlyInScope: false })).toEqual([r1, r3])
    expect(filterRequests(all, { query: 'has:body', quick: 'all', onlyInScope: false })).toEqual([r1])
    expect(filterRequests(all, { query: 'has:error', quick: 'all', onlyInScope: false })).toEqual([r2])
    expect(filterRequests(all, { query: '-source:proxy', quick: 'all', onlyInScope: false })).toEqual([r1, r3])
  })

  it('supports tagged and proxy quick filters', () => {
    expect(matchesQuick(r1, 'tagged')).toBe(true)
    expect(matchesQuick(r2, 'tagged')).toBe(false)
    expect(matchesQuick(r3, 'tagged')).toBe(true)
    expect(matchesQuick(r2, 'proxy')).toBe(true)
    expect(matchesQuick(r1, 'proxy')).toBe(false)
  })
})

describe('Phase 6: Project Export/Import v2 Round-Trip', () => {
  it('preserves structured Finding metadata, replay appliedRules, sequence options, and configs without leaking OAST authHeader', () => {
    const db = new WirestoatDb(':memory:')
    const p = db.createProject('Full Export')
    const [alice] = db.listSessions(p.id)
    const bob = db.createSession(p.id, 'Bob', false)

    const rp = db.createReplay(p.id, 'test', { method: 'GET', url: 'https://t.test/a', headers: [], body: '' })
    db.addAttempt(rp.id, { request: rp.request, sentAt: 1, durationMs: 5, appliedRules: ['Bounty header'] })

    const f = db.createFinding(p.id, 'Broken Access Control')
    db.updateFinding(f.id, {
      severity: 'High',
      cvssScore: 8.1,
      cvssVector: 'CVSS:3.1/AV:N/AC:L/PR:L/UI:N/S:U/C:H/I:H/A:N',
      cwe: 'CWE-639',
      asset: 'api.t.test/orders',
      steps: '1. Re-send as Bob',
      impact: 'Unauthorized modification',
      remediation: 'Enforce ownership check'
    })

    const seq = db.createSequence(p.id, 'Auth Flow')
    db.updateSequence(seq.id, { options: { cookieJar: true, followRedirects: true } })

    db.setNetworkSettings(p.id, { upstreamProxy: 'http://127.0.0.1:8080', proxyBypass: 'localhost', ignoreTlsErrors: true, defaultHttp2: true, defaultFollowRedirects: false, bodyCacheMaxMb: 75 })
    db.setAuthzConfig(p.id, {
      enabled: true,
      baselineSessionId: alice.id,
      testTargets: [bob.id, null],
      onlyInScope: true,
      includeTypes: ['XHR', 'Fetch'],
      excludePathPatterns: ['/logout'],
      deduplicate: true,
      detector: { enforcedStatuses: [401, 403], enforcedBodyRegex: '', bypassBodyRegex: '', lengthTolerancePct: 5 }
    })
    db.setOastConfig(p.id, { enabled: true, mode: 'webhook', baseDomain: 'https://hooks.t.test', pollUrl: 'https://hooks.t.test/poll', authHeader: 'Bearer top-secret', pollIntervalSec: 15 })

    const exported = db.exportProject(p.id)
    expect(exported.oastConfig?.authHeader).toBe('')
    expect(exported.authzConfig?.enabled).toBe(false)

    const imported = db.importProject(JSON.parse(JSON.stringify(exported)))
    const impFinding = db.listFindings(imported.id)[0]
    expect(impFinding.severity).toBe('High')
    expect(impFinding.cvssScore).toBe(8.1)
    expect(impFinding.cwe).toBe('CWE-639')
    expect(impFinding.steps).toBe('1. Re-send as Bob')
    expect(impFinding.remediation).toBe('Enforce ownership check')

    const impReplay = db.listReplays(imported.id)[0]
    expect(db.listAttempts(impReplay.id)[0].appliedRules).toEqual(['Bounty header'])

    const impSeq = db.listSequences(imported.id)[0]
    expect(impSeq.options).toEqual({ cookieJar: true, followRedirects: true })

    expect(db.getNetworkSettings(imported.id).bodyCacheMaxMb).toBe(75)
    expect(db.getNetworkSettings(imported.id).defaultHttp2).toBe(true)

    const impSessions = db.listSessions(imported.id)
    const impAlice = impSessions.find((s) => s.name === alice.name)!
    const impBob = impSessions.find((s) => s.name === 'Bob')!
    expect(impBob.id).not.toBe(bob.id)
    expect(db.getAuthzConfig(imported.id).baselineSessionId).toBe(impAlice.id)
    expect(db.getAuthzConfig(imported.id).testTargets).toEqual([impBob.id, null])
    expect(db.getOastConfig(imported.id).authHeader).toBe('')
    expect(db.getOastConfig(imported.id).baseDomain).toBe('https://hooks.t.test')
    expect(alice.id).not.toBe(impAlice.id)
    db.close()
  })
})
