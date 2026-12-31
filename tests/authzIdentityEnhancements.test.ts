import { describe, expect, it, vi } from 'vitest'
import { authzDedupKey, DEFAULT_AUTHZ_CONFIG, DEFAULT_AUTHZ_DETECTOR, evaluateAuthzCell, shouldAutoTestRequest } from '@shared/authz'
import { redactText } from '@shared/redaction'
import { makeRequest } from './helpers'
import { AuthTracker } from '../src/main/capture/authTracker'
import { WirestoatDb } from '../src/main/db/database'
import { Controller } from '../src/main/controller'

vi.mock('electron', () => ({
  session: {
    fromPartition: () => ({
      cookies: { get: async () => [], set: async () => {}, remove: async () => {} },
      clearStorageData: async () => {},
      clearCache: async () => {},
      clearAuthCache: async () => {},
      setProxy: async () => {}
    })
  },
  dialog: {},
  BaseWindow: class {},
  BrowserWindow: class {},
  WebContentsView: class {},
  Menu: {},
  clipboard: {}
}))

describe('Auto-Authz GraphQL & RPC deduplication', () => {
  it('distinguishes GraphQL operations sharing /graphql', () => {
    const k1 = authzDedupKey('POST', 'https://api.example.com/graphql', JSON.stringify({ operationName: 'GetProfile', query: 'query GetProfile { me { id } }' }))
    const k2 = authzDedupKey('POST', 'https://api.example.com/graphql', JSON.stringify({ operationName: 'DeleteUser', query: 'mutation DeleteUser { deleteUser(id:1) }' }))
    const k3 = authzDedupKey('POST', 'https://api.example.com/graphql', JSON.stringify({ query: '{ viewer { id } }' }))
    const k4 = authzDedupKey('POST', 'https://api.example.com/graphql', JSON.stringify({ query: '{ adminStats { revenue } }' }))
    expect(k1).not.toBe(k2)
    expect(k1).toContain('[gql:query:GetProfile]')
    expect(k2).toContain('[gql:mutation:DeleteUser]')
    expect(k3).not.toBe(k4)
    expect(k3).toContain('[gql:query:anon:')
  })

  it('distinguishes GET GraphQL and RPC action query params while keeping regular query params collapsed', () => {
    const g1 = authzDedupKey('GET', 'https://api.example.com/graphql?operationName=A&query=%7B+a+%7D')
    const g2 = authzDedupKey('GET', 'https://api.example.com/graphql?operationName=B&query=%7B+b+%7D')
    expect(g1).not.toBe(g2)

    const r1 = authzDedupKey('POST', 'https://api.example.com/rpc?action=getUser&id=1')
    const r2 = authzDedupKey('POST', 'https://api.example.com/rpc?action=deleteUser&id=1')
    expect(r1).not.toBe(r2)
    expect(r1).toContain('action=getUser')
    expect(r2).toContain('action=deleteUser')

    // Regular pagination / id params still deduplicate cleanly
    expect(authzDedupKey('GET', 'https://api.example.com/v1/orders/42?page=1')).toBe('GET https://api.example.com/v1/orders/42')

    // JSON-RPC, form action, and batch GraphQL operations stay distinct
    const jrpc1 = authzDedupKey('POST', 'https://api.example.com/rpc', '{"jsonrpc":"2.0","method":"users.list"}')
    const jrpc2 = authzDedupKey('POST', 'https://api.example.com/rpc', '{"jsonrpc":"2.0","method":"admin.nuke"}')
    expect(jrpc1).not.toBe(jrpc2)
    const form1 = authzDedupKey('POST', 'https://api.example.com/form', 'action=read&id=1')
    const form2 = authzDedupKey('POST', 'https://api.example.com/form', 'action=delete&id=1')
    expect(form1).not.toBe(form2)
    const batch1 = authzDedupKey('POST', 'https://api.example.com/graphql', '[{"operationName":"A","query":"query A { a }"}]')
    const batch2 = authzDedupKey('POST', 'https://api.example.com/graphql', '[{"operationName":"B","query":"mutation B { b }"}]')
    expect(batch1).not.toBe(batch2)
  })

  it('evaluates 3xx Location targets, avoids equal-length structural false positives, handles uncached baseline regex, and includes 204 endpoints', () => {
    const cfg = { ...DEFAULT_AUTHZ_CONFIG, enabled: true, testTargets: [null] }
    const del204 = makeRequest({
      sessionId: 'alice',
      method: 'DELETE',
      url: 'https://api.example.com/items/5',
      path: '/items/5',
      resourceType: 'Fetch',
      inScope: true,
      finished: true,
      response: { status: 204, statusText: 'No Content', protocol: 'h2', headers: [], mimeType: '', fromCache: false }
    })
    expect(shouldAutoTestRequest(del204, cfg, { scoped: true })).toBe(true)

    // 302 /dashboard vs 302 /login must be enforced, not bypassed
    const redir = evaluateAuthzCell(
      { status: 302, headers: [['Location', '/dashboard']], size: 0, body: '' },
      { response: { status: 302, statusText: 'Found', httpVersion: 'HTTP/1.1', headers: [['Location', '/login?next=/dashboard']], body: '', size: 0, truncated: false, mimeType: '' } },
      DEFAULT_AUTHZ_DETECTOR
    )
    expect(redir.verdict).toBe('enforced')

    // Structurally different JSON of identical byte length must NOT be falsely overridden to bypassed via lengthTolerancePct
    const diffJson = evaluateAuthzCell(
      { status: 200, body: '{"id":42,"secret":"top"}', size: 24, mimeType: 'application/json' },
      { response: { status: 200, statusText: 'OK', httpVersion: 'HTTP/1.1', headers: [], body: '{"error":"accessDenied"}', size: 24, truncated: false, mimeType: 'application/json' } },
      DEFAULT_AUTHZ_DETECTOR
    )
    expect(diffJson.verdict).toBe('inconclusive')

    // Enforcement regex with uncached baseline body returns inconclusive rather than false enforced
    const uncached = evaluateAuthzCell(
      { status: 200, size: 100 },
      { response: { status: 200, statusText: 'OK', httpVersion: 'HTTP/1.1', headers: [], body: 'unauthorized', size: 12, truncated: false, mimeType: 'text/plain' } },
      { ...DEFAULT_AUTHZ_DETECTOR, enforcedBodyRegex: 'unauthorized' }
    )
    expect(uncached.verdict).toBe('inconclusive')
  })

  it('redacts JSON fields, cURL auth/cookie flags, URL userinfo & query tokens, encoded JWTs, modern provider tokens, and preserves CRLF without corrupting userinfo URLs', () => {
    const raw = [
      'Authorization: Bearer topsecret\r',
      'curl -H \'X-API-Key: key-123\' -u \'alice:s3cr3t\' -b \'sid=cookieval\' \'https://user:pass@api.example.com/v1?access_token=qtok999&jwt=%20eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.sig\'',
      '{"password":"MyPassword123","access_token":"tok_abcdef12345","aws":"ASIAIOSFODNN7EXAMPLE","openai":"sk-proj-1234567890abcdefghijklmnop","gitlab":"glpat-1234567890abcdefghij"}',
      'Contact alice@example.com'
    ].join('\n')
    const { text } = redactText(raw)
    expect(text).toContain('Authorization: [REDACTED_AUTH]\r\n')
    expect(text).not.toContain('key-123')
    expect(text).not.toContain('alice:s3cr3t')
    expect(text).not.toContain('cookieval')
    expect(text).toContain('https://[REDACTED_USER]:[REDACTED_PASS]@api.example.com')
    expect(text).not.toContain('user:pass')
    expect(text).not.toContain('qtok999')
    expect(text).toContain('[REDACTED_JWT]')
    expect(text).not.toContain('MyPassword123')
    expect(text).not.toContain('tok_abcdef12345')
    expect(text).not.toContain('ASIAIOSFODNN7EXAMPLE')
    expect(text).not.toContain('sk-proj-1234567890abcdefghijklmnop')
    expect(text).not.toContain('glpat-1234567890abcdefghij')
    expect(text).toContain('Contact [REDACTED_EMAIL]')
  })
})

describe('Identity rename, clear, and manual auth credentials', () => {
  it('supports manual header set/remove in AuthTracker and persistence in SQLite', async () => {
    const db = new WirestoatDb(':memory:')
    try {
      const fakeUi: any = { isDestroyed: () => false, webContents: { isDestroyed: () => false, send: vi.fn(), isFocused: () => true, focus: () => {} } }
      const ctrl = new Controller(db, fakeUi)
      const s = ctrl.createSession('LowPriv', false)

      // Rename
      const renamed = ctrl.renameSession(s.id, 'StandardUser')
      expect(renamed.find((x) => x.id === s.id)?.name).toBe('StandardUser')
      expect(db.listSessions(ctrl.workspace.project.id).find((x) => x.id === s.id)?.name).toBe('StandardUser')

      // Manual auth header seeding
      const recs = ctrl.setIdentityAuth(s.id, 'api.example.com', 'Authorization', 'Bearer manual-token')
      expect(recs).toHaveLength(1)
      expect(recs[0].host).toBe('https://api.example.com')
      expect(recs[0].headers).toEqual([['authorization', 'Bearer manual-token']])
      expect(ctrl.listIdentityAuth()[s.id]).toHaveLength(1)
      expect(db.listSeenAuth(ctrl.workspace.project.id).get(s.id)?.[0].headers).toEqual([['authorization', 'Bearer manual-token']])

      // Remove one header
      const afterRemove = ctrl.removeIdentityAuth(s.id, 'https://api.example.com', 'Authorization')
      expect(afterRemove).toEqual([])
      expect(db.listSeenAuth(ctrl.workspace.project.id).get(s.id)).toBeUndefined()

      // Seed again and clear session
      ctrl.setIdentityAuth(s.id, 'https://api.example.com', 'X-API-Key', 'k123')
      expect(ctrl.auth.records(s.id)).toHaveLength(1)
      await ctrl.clearSession(s.id)
      expect(ctrl.auth.records(s.id)).toEqual([])
      expect(db.listSeenAuth(ctrl.workspace.project.id).get(s.id)).toBeUndefined()
    } finally {
      db.close()
    }
  })

  it('tracks setManual and removeManual directly on AuthTracker', () => {
    const t = new AuthTracker(() => {})
    t.setManual('s1', 'https://a.test/', 'X-Token', 'v1', 100)
    t.setManual('s1', 'https://a.test', 'Authorization', 'Bearer x', 101)
    expect(t.records('s1')[0].headers).toEqual([['x-token', 'v1'], ['authorization', 'Bearer x']])
    t.removeManual('s1', 'https://a.test', 'x-token')
    expect(t.records('s1')[0].headers).toEqual([['authorization', 'Bearer x']])
    t.removeManual('s1', 'https://a.test')
    expect(t.records('s1')).toEqual([])
  })
})
