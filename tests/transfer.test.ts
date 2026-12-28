import { describe, expect, it } from 'vitest'
import { EXPORT_VERSION, remapExport, sanitizeExport, type ProjectExport } from '../src/shared/transfer'
import { WirestoatDb } from '../src/main/db/database'

function emptyExport(over: Partial<ProjectExport> = {}): ProjectExport {
  return {
    version: EXPORT_VERSION,
    exportedAt: 0,
    name: 'P',
    sessions: [],
    scope: [],
    requests: [],
    replays: [],
    attempts: [],
    findings: [],
    notes: [],
    env: [],
    rules: [],
    siteStatus: {},
    intruderRuns: [],
    sequences: [],
    ...over
  }
}

describe('sanitizeExport', () => {
  it('rejects non-exports and newer versions', () => {
    expect(sanitizeExport(null)).toBeNull()
    expect(sanitizeExport({})).toBeNull()
    expect(sanitizeExport({ version: EXPORT_VERSION + 1 })).toBeNull()
  })

  it('accepts a minimal export and defaults missing arrays', () => {
    const d = sanitizeExport({ version: EXPORT_VERSION })!
    expect(d.name).toBe('Imported project')
    expect(d.requests).toEqual([])
  })
})

describe('remapExport', () => {
  it('regenerates ids and rewrites every cross-reference consistently', () => {
    let n = 0
    const nid = () => `n${++n}`
    const doc = emptyExport({
      sessions: [{ id: 's1', projectId: 'old', name: 'Alice', color: '#fff', ephemeral: false, createdAt: 1 }],
      requests: [{ id: 'r1', projectId: 'old', sessionId: 's1', tabId: 't', method: 'GET', url: 'https://h/a', host: 'h', resourceType: 'XHR', timestamp: 1 } as never],
      replays: [{ id: 'rp1', projectId: 'old', name: 'x', sourceRequestId: 'r1', request: { method: 'GET', url: 'https://h/a', headers: [], body: '' }, createdAt: 1, updatedAt: 1 }],
      attempts: [{ id: 'at1', replayId: 'rp1', number: 1, request: { method: 'GET', url: 'https://h/a', headers: [], body: '' }, sentAt: 1, durationMs: 1 }],
      findings: [{ id: 'f1', projectId: 'old', title: 'T', status: 'Investigating', notes: '', tags: [], createdAt: 1, updatedAt: 1, evidence: [
        { id: 'e1', addedAt: 1, summary: 'req', kind: 'request', requestId: 'r1', url: 'https://h/a' },
        { id: 'e2', addedAt: 1, summary: 'sess', kind: 'session', sessionId: 's1' },
        { id: 'e3', addedAt: 1, summary: 'att', kind: 'attempt', replayId: 'rp1', attemptId: 'at1' }
      ] }],
      notes: [{ id: 'nt1', projectId: 'old', title: 'N', body: '', createdAt: 1, updatedAt: 1, links: [{ id: 'l1', addedAt: 1, summary: 'f', kind: 'finding', findingId: 'f1' }] }],
      intruderRuns: [{ id: 'ir1', projectId: 'old', replayId: 'rp1', name: 'r', status: 'complete', createdAt: 1, config: { rawTemplate: '', baseUrl: 'https://h/', mode: 'sniper', lists: [[]], encode: true, delayMs: 0 }, results: [] }]
    })
    const out = remapExport(doc, 'PID', nid)

    const sid = out.sessions[0].id
    const rid = out.requests[0].id
    const rpid = out.replays[0].id
    const atid = out.attempts[0].id
    const fid = out.findings[0].id
    expect(sid).not.toBe('s1')
    expect(out.requests[0].sessionId).toBe(sid)
    expect(out.replays[0].sourceRequestId).toBe(rid)
    expect(out.attempts[0].replayId).toBe(rpid)
    const ev = out.findings[0].evidence
    expect(ev[0]).toMatchObject({ kind: 'request', requestId: rid })
    expect(ev[1]).toMatchObject({ kind: 'session', sessionId: sid })
    expect(ev[2]).toMatchObject({ kind: 'attempt', replayId: rpid, attemptId: atid })
    expect(out.notes[0].links[0]).toMatchObject({ kind: 'finding', findingId: fid })
    expect(out.intruderRuns[0].replayId).toBe(rpid)
    // Everything is re-parented to the new project.
    expect(out.replays[0].projectId).toBe('PID')
    expect(out.findings[0].projectId).toBe('PID')
  })
})

describe('export / import round-trip', () => {
  it('imports a project as a new one, twice from the same document without collision', () => {
    const db = new WirestoatDb(':memory:')
    const p = db.createProject('Target')
    const [session] = db.listSessions(p.id)
    db.saveRequests(p.id, [
      { id: 'q1', projectId: p.id, sessionId: session.id, tabId: 't', method: 'GET', url: 'https://ex.test/a', host: 'ex.test', resourceType: 'XHR', timestamp: 1 } as never
    ])
    const replay = db.createReplay(p.id, 'login', { method: 'POST', url: 'https://ex.test/login', headers: [], body: '' }, 'q1')
    db.addAttempt(replay.id, { request: replay.request, sentAt: 1, durationMs: 2 })
    db.createFinding(p.id, 'IDOR', [{ kind: 'request', requestId: 'q1', url: 'https://ex.test/a', summary: 'GET /a' }])
    db.setEnv(p.id, [{ name: 'base', value: 'https://ex.test', enabled: true }])
    db.setSiteStatus(p.id, { 'ex.test': { status: 'known', at: 1 } })

    const doc = db.exportProject(p.id)
    expect(doc.requests).toHaveLength(1)
    expect(doc.attempts).toHaveLength(1)

    const imp1 = db.importProject(JSON.parse(JSON.stringify(doc)))
    const imp2 = db.importProject(JSON.parse(JSON.stringify(doc)))
    expect(imp1.id).not.toBe(imp2.id)
    expect(imp1.name).toBe('Target (imported)')

    // The imported project carries the data over, with its own ids.
    expect(db.listRequests(imp1.id)).toHaveLength(1)
    const rp = db.listReplays(imp1.id)
    expect(rp).toHaveLength(1)
    expect(db.listAttempts(rp[0].id)).toHaveLength(1)
    expect(db.getEnv(imp1.id)).toEqual([{ name: 'base', value: 'https://ex.test', enabled: true }])
    expect(db.getSiteStatus(imp1.id)).toEqual({ 'ex.test': { status: 'known', at: 1 } })
    // Original project is untouched.
    expect(db.listReplays(p.id)).toHaveLength(1)

    db.removeProject(imp1.id)
    expect(db.listReplays(imp1.id)).toHaveLength(0)
  })

  it('rejects a file that is not an export', () => {
    const db = new WirestoatDb(':memory:')
    expect(() => db.importProject({ hello: 'world' })).toThrow(/not a Wirestoat project export/)
  })
})
