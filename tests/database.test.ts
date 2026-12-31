import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { MAX_REQUESTS_PER_PROJECT, WirestoatDb } from '../src/main/db/database'
import { MAX_STORED_BODY_BYTES } from '@shared/types'
import { nextAttemptNumber } from '@shared/replay'
import { makeRequest } from './helpers'

let db: WirestoatDb
beforeEach(() => {
  db = new WirestoatDb(':memory:')
})

describe('projects, sessions, scope', () => {
  it('creates a project with a Default session and isolates data per project', () => {
    const a = db.createProject('HackerOne Example')
    const b = db.createProject('API Research')
    expect(db.listSessions(a.id).map((s) => s.name)).toEqual(['Default'])
    db.createSession(a.id, 'User A', false)
    db.createSession(a.id, 'Anonymous', true)
    expect(db.listSessions(a.id)).toHaveLength(3)
    expect(db.listSessions(a.id)[2].ephemeral).toBe(true)
    expect(db.listSessions(b.id)).toHaveLength(1)

    const rule = db.addScopeRule(a.id, '*.example.com', 'include')
    db.updateScopeRule({ ...rule, enabled: false })
    expect(db.listScope(a.id)[0].enabled).toBe(false)
    expect(db.listScope(b.id)).toEqual([])
    db.removeScopeRule(rule.id)
    expect(db.listScope(a.id)).toEqual([])
  })
  it('renames and deletes with cascade', () => {
    const p = db.createProject('x')
    db.renameProject(p.id, 'y')
    expect(db.getProject(p.id)?.name).toBe('y')
    db.addScopeRule(p.id, 'a.com', 'include')
    db.saveRequests(p.id, [makeRequest()])
    db.removeProject(p.id)
    expect(db.listProjects()).toEqual([])
    expect(db.countRequests(p.id)).toBe(0)
  })
  it('stores meta', () => {
    db.setMeta('k', '1')
    db.setMeta('k', '2')
    expect(db.getMeta('k')).toBe('2')
  })
})

describe('request metadata', () => {
  it('upserts by id and lists chronologically', () => {
    const p = db.createProject('p')
    const r1 = makeRequest({ timestamp: 1000, finished: false })
    const r2 = makeRequest({ timestamp: 2000, status: 200 })
    db.saveRequests(p.id, [r1, r2])
    db.saveRequests(p.id, [{ ...r1, finished: true, duration: 12 }])
    const list = db.listRequests(p.id)
    expect(list.map((r) => r.id)).toEqual([r1.id, r2.id])
    expect(list[0].finished).toBe(true)
    expect(list[0].duration).toBe(12)
  })
  it('preserves persisted post data and clears by tab', () => {
    const p = db.createProject('p')
    db.saveRequests(p.id, [makeRequest({ postData: 'x'.repeat(100_000), tabId: 'a' }), makeRequest({ tabId: 'b' })])
    expect(db.listRequests(p.id)[0].postData!.length).toBe(100_000)
    db.clearRequests(p.id, 'a')
    expect(db.countRequests(p.id)).toBe(1)
    db.clearRequests(p.id)
    expect(db.countRequests(p.id)).toBe(0)
  })
  it('prunes beyond the per-project cap', () => {
    const p = db.createProject('p')
    const many = Array.from({ length: MAX_REQUESTS_PER_PROJECT + 50 }, (_, i) => makeRequest({ timestamp: i }))
    db.saveRequests(p.id, many)
    expect(db.countRequests(p.id)).toBe(MAX_REQUESTS_PER_PROJECT)
    expect(db.listRequests(p.id, 1)[0].timestamp).toBe(MAX_REQUESTS_PER_PROJECT + 49)
  })
})

describe('replay history', () => {
  const snap = { method: 'POST', url: 'https://e.com/a', headers: [['A', 'b']] as Array<[string, string]>, body: '{}' }
  const resp = (status: number, body = '{}') => ({
    status, statusText: '', httpVersion: 'HTTP/1.1', headers: [] as Array<[string, string]>, body, truncated: false, size: body.length, mimeType: 'application/json'
  })

  it('numbers attempts per replay and restores request + response', () => {
    const p = db.createProject('p')
    const r1 = db.createReplay(p.id, 'POST /a', snap, 'src-1')
    const r2 = db.createReplay(p.id, 'other', snap)
    const a1 = db.addAttempt(r1.id, { request: snap, response: resp(200), sentAt: 1, durationMs: 84 })
    const a2 = db.addAttempt(r1.id, { request: { ...snap, method: 'PUT' }, response: resp(403), sentAt: 2, durationMs: 61 })
    const e = db.addAttempt(r1.id, { request: snap, error: 'ECONNREFUSED', sentAt: 3, durationMs: 5 })
    const o = db.addAttempt(r2.id, { request: snap, response: resp(200), sentAt: 4, durationMs: 1 })
    expect([a1.number, a2.number, e.number, o.number]).toEqual([1, 2, 3, 1])
    const list = db.listAttempts(r1.id)
    expect(list).toHaveLength(3)
    expect(list[1].request.method).toBe('PUT')
    expect(list[1].response?.status).toBe(403)
    expect(list[2].error).toBe('ECONNREFUSED')
    expect(nextAttemptNumber(list)).toBe(4)
    expect(db.listReplays(p.id)[0].sourceRequestId).toBe('src-1')
  })
  it('caps stored response bodies', () => {
    const p = db.createProject('p')
    const r = db.createReplay(p.id, 'n', snap)
    const a = db.addAttempt(r.id, { request: snap, response: resp(200, 'z'.repeat(MAX_STORED_BODY_BYTES + 500)), sentAt: 1, durationMs: 1 })
    expect(a.response!.truncated).toBe(true)
    expect(db.listAttempts(r.id)[0].response!.body.length).toBe(MAX_STORED_BODY_BYTES)
  })
  it('persists edits and cascades deletes', () => {
    const p = db.createProject('p')
    const r = db.createReplay(p.id, 'n', snap)
    db.updateReplay(r.id, { name: 'renamed', request: { ...snap, body: 'changed' } })
    expect(db.listReplays(p.id)[0]).toMatchObject({ name: 'renamed', request: { body: 'changed' } })
    db.addAttempt(r.id, { request: snap, sentAt: 1, durationMs: 1, error: 'x' })
    db.removeReplay(r.id)
    expect(db.listAttempts(r.id)).toEqual([])
  })
})

describe('identity data', () => {
  it('stores Replay As identity on attempts and remembers auth headers per identity', () => {
    const p = db.createProject('x')
    const s = db.listSessions(p.id)[0]
    const r = db.createReplay(p.id, 'GET /', { method: 'GET', url: 'https://a.com/', headers: [], body: '' })
    const identity = { sessionId: s.id, name: 'Default', color: '#fff', runId: 'run1', cookies: ['sid'], headers: ['authorization'] }
    db.addAttempt(r.id, { request: r.request, sentAt: 1, durationMs: 1, identity })
    db.addAttempt(r.id, { request: r.request, sentAt: 2, durationMs: 1 })
    const [a1, a2] = db.listAttempts(r.id)
    expect(a1.identity).toEqual(identity)
    expect(a2.identity).toBeUndefined()

    db.saveSeenAuth(s.id, 'a.com', [['Authorization', 'Bearer 1']], 10)
    db.saveSeenAuth(s.id, 'a.com', [['authorization', 'Bearer 2'], ['x-csrf-token', 'c']], 20)
    expect(db.listSeenAuth(p.id).get(s.id)).toEqual([{ host: 'a.com', headers: [['authorization', 'Bearer 2'], ['x-csrf-token', 'c']], updatedAt: 20 }])
    db.removeSession(s.id)
    expect(db.listSeenAuth(p.id).size).toBe(0)
  })
})

describe('migrations', () => {
  it('adds the identity column to databases created before Replay As', async () => {
    const { DatabaseSync } = await import('node:sqlite')
    const { mkdtempSync } = await import('node:fs')
    const { join } = await import('node:path')
    const { tmpdir } = await import('node:os')
    const file = join(mkdtempSync(join(tmpdir(), 'wirestoat-')), 'old.db')
    const old = new DatabaseSync(file)
    old.exec(`CREATE TABLE replay_attempts (id TEXT PRIMARY KEY, replay_id TEXT NOT NULL, number INTEGER NOT NULL, request TEXT NOT NULL,
      response TEXT, error TEXT, sent_at INTEGER NOT NULL, duration_ms REAL NOT NULL)`)
    old.close()
    const migrated = new WirestoatDb(file)
    const p = migrated.createProject('x')
    const r = migrated.createReplay(p.id, 'r', { method: 'GET', url: 'https://a.com/', headers: [], body: '' })
    migrated.addAttempt(r.id, { request: r.request, sentAt: 1, durationMs: 1, identity: { sessionId: null, name: 'No credentials', color: '#000', runId: 'x', cookies: [], headers: [] } })
    expect(migrated.listAttempts(r.id)[0].identity?.name).toBe('No credentials')
    migrated.close()
  })

  it('counts requests, sites and findings per project', () => {
    const p = db.createProject('stats')
    const q = db.createProject('empty')
    db.saveRequests(p.id, [makeRequest({ url: 'https://a.test/1' }), makeRequest({ url: 'https://b.test/2' })])
    db.createFinding(p.id, 'f', [])
    const stats = db.projectStats()
    expect(stats[p.id]).toMatchObject({ requests: 2, findings: 1 })
    expect(stats[p.id].sites).toBe(2)
    expect(stats[q.id]).toEqual({ requests: 0, sites: 0, findings: 0 })
  })

  it('creates, edits, links and deletes notes', () => {
    const p = db.createProject('notes')
    const n = db.createNote(p.id, 'Auth testing', [{ kind: 'site', host: 'api.test', summary: 'api.test' }])
    expect(n.title).toBe('Auth testing')
    expect(n.links).toHaveLength(1)
    const edited = db.updateNote(n.id, { body: 'checking IDOR' })!
    expect(edited.body).toBe('checking IDOR')
    const linked = db.addNoteLink(n.id, { kind: 'request', requestId: 'r1', url: 'https://api.test/1', summary: 'GET /1' })!
    expect(linked.links.map((l) => l.kind)).toEqual(['site', 'request'])
    const unlinked = db.removeNoteLink(n.id, linked.links[0].id)!
    expect(unlinked.links.map((l) => l.kind)).toEqual(['request'])
    db.removeNote(n.id)
    expect(db.listNotes(p.id)).toHaveLength(0)
  })

  it('cascades notes when the project is deleted', () => {
    const p = db.createProject('cascade-notes')
    db.createNote(p.id, 'n', [])
    db.removeProject(p.id)
    expect(db.listNotes(p.id)).toHaveLength(0)
  })

  it('sets busy_timeout, survives corrupt JSON rows, exports/imports interceptFilter, and caps imported runs', () => {
    const timeout = (db as any).all('PRAGMA busy_timeout')[0]
    expect(Object.values(timeout)[0]).toBe(5000)

    const p = db.createProject('resilience')
    const s = db.listSessions(p.id)[0]
    db.saveRequests(p.id, [makeRequest({ id: 'ok-1', sessionId: s.id })])
    ;(db as any).run(
      'INSERT INTO requests (id, project_id, session_id, tab_id, method, url, host, status, resource_type, timestamp, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      'bad-1', p.id, s.id, 't1', 'GET', 'https://a.test/', 'a.test', 200, 'Fetch', Date.now(), '{not-valid-json'
    )
    expect(db.listRequests(p.id).map((r) => r.id)).toEqual(['ok-1'])

    db.setInterceptFilter(p.id, { methods: ['POST', 'PUT'], urlPattern: 'api.test/v1', urlRegex: false, statusFilter: '>=400', resourceTypes: ['Fetch'] })
    const exported = db.exportProject(p.id)
    expect(exported.interceptFilter?.methods).toEqual(['POST', 'PUT'])
    expect(exported.interceptFilter?.urlPattern).toBe('api.test/v1')

    // Over-limit intruderRuns in an untrusted export get capped to MAX_INTRUDER_RUNS
    const hugeExport = {
      ...exported,
      intruderRuns: Array.from({ length: 65 }, (_, i) => ({
        id: `ir-${i}`,
        projectId: p.id,
        replayId: null,
        name: `Run ${i}`,
        status: 'complete' as const,
        config: { mode: 'sniper' as const, rawTemplate: 'GET /§1§ HTTP/1.1', baseUrl: 'https://a.test/', lists: [['a']], encode: true, delayMs: 0 },
        results: [],
        createdAt: i + 1
      }))
    }
    const imported = db.importProject(hugeExport)
    expect(db.getInterceptFilter(imported.id).methods).toEqual(['POST', 'PUT'])
    expect(db.listIntruderRuns(imported.id)).toHaveLength(50)
  })

  it('tightens on-disk SQLite file permissions to 0600 on POSIX platforms', () => {
    if (process.platform === 'win32') return
    const dir = mkdtempSync(join(tmpdir(), 'wirestoat-db-perms-'))
    const dbPath = join(dir, 'wirestoat.db')
    try {
      const diskDb = new WirestoatDb(dbPath)
      try {
        diskDb.createProject('perm-check')
        expect(statSync(dbPath).mode & 0o777).toBe(0o600)
      } finally {
        diskDb.close()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
