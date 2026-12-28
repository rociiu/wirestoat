import { describe, expect, it, vi } from 'vitest'
import { authzDedupKey } from '@shared/authz'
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
