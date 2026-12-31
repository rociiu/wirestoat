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

  it('rejects invalid versions, strips ignoreTlsErrors, remaps preRequestSequenceId & stepId, deduplicates duplicate IDs, and scrubs secrets on export', () => {
    expect(sanitizeExport({ version: Number.NaN })).toBeNull()
    expect(sanitizeExport({ version: 0 })).toBeNull()
    expect(sanitizeExport({ version: -1 })).toBeNull()
    expect(sanitizeExport({ version: 1.5 })).toBeNull()

    const crafted = {
      version: EXPORT_VERSION,
      name: 'Crafted',
      sessions: [
        null,
        { id: 's1', projectId: 'old', name: 'Alice', color: '#fff', ephemeral: false, createdAt: 1 },
        { id: 's1', projectId: 'old', name: 'Duplicate Alice', color: '#000', ephemeral: false, createdAt: 2 }
      ],
      replays: [
        null,
        {
          id: 'rp1',
          projectId: 'old',
          name: 'Auth req',
          request: {
            method: 'POST',
            url: 'https://api.example.com/a',
            headers: [],
            body: '',
            options: { ignoreTlsErrors: true, preRequestSequenceId: 'seq-1', refreshSequenceId: 'foreign-seq' }
          },
          createdAt: 1,
          updatedAt: 1
        },
        {
          id: 'rp1',
          projectId: 'old',
          name: 'Duplicate replay',
          request: { method: 'GET', url: 'https://api.example.com/dup', headers: [], body: '' },
          createdAt: 2,
          updatedAt: 2
        }
      ],
      sequences: [
        null,
        {
          id: 'seq-1',
          projectId: 'old',
          name: 'Refresh',
          steps: [
            null,
            {
              id: 'step-1',
              name: 'Step 1',
              request: { method: 'POST', url: 'https://api.example.com/login', headers: [], body: '', options: { ignoreTlsErrors: true } },
              extractions: []
            }
          ],
          createdAt: 1,
          updatedAt: 1
        }
      ],
      sequenceRuns: [
        {
          id: 'sr-1',
          sequenceId: 'seq-1',
          projectId: 'old',
          sequenceName: 'Refresh',
          status: 'complete',
          results: [{ stepId: 'step-1', request: { method: 'POST', url: 'https://api.example.com/login', headers: [], body: '' }, extracted: {}, durationMs: 5 }],
          vars: {},
          createdAt: 1
        }
      ],
      intruderRuns: [
        null,
        {
          id: 'ir-1',
          projectId: 'old',
          replayId: 'rp1',
          name: 'Attack',
          status: 'complete',
          config: { rawTemplate: '', baseUrl: 'https://api.example.com/', mode: 'sniper', lists: [[]], encode: true, delayMs: 0, preRequestSequenceId: 'seq-1' },
          results: [],
          createdAt: 1
        }
      ]
    }

    const db = new WirestoatDb(':memory:')
    try {
      const imported = db.importProject(crafted)
      expect(db.listSessions(imported.id)).toHaveLength(1)
      const [rep] = db.listReplays(imported.id)
      const [seq] = db.listSequences(imported.id)
      expect(rep.request.options?.ignoreTlsErrors).toBeUndefined()
      expect(rep.request.options?.preRequestSequenceId).toBe(seq.id)
      expect(rep.request.options?.refreshSequenceId).toBeUndefined()
      expect(seq.steps[0].request.options?.ignoreTlsErrors).toBeUndefined()

      const [irSummary] = db.listIntruderRuns(imported.id)
      const ir = db.getIntruderRun(irSummary.id)!
      expect(ir.config.preRequestSequenceId).toBe(seq.id)

      const [sr] = db.listSequenceRuns(imported.id)
      expect(sr.sequenceId).toBe(seq.id)
      expect(sr.results[0].stepId).toBe(seq.steps[0].id)

      // Exporting scrubs bodyQueryRules.values and sequenceRuns.vars secrets
      db.setIdentityConfig(imported.id, {
        customAuthHeaders: [],
        crossOriginMaps: [],
        bodyQueryRules: [{ id: 'r1', location: 'json', key: 'token', values: { [db.listSessions(imported.id)[0].id]: 'secret-tok' } }]
      })
      db.saveSequenceRun({
        id: 'sr-secret',
        sequenceId: seq.id,
        projectId: imported.id,
        sequenceName: 'Refresh',
        status: 'complete',
        results: [],
        vars: { jwt: 'eyJ.secret.sig' }
      })
      const exp = db.exportProject(imported.id)
      expect(exp.identityConfig?.bodyQueryRules[0].values).toEqual({})
      expect(exp.sequenceRuns?.every((r) => Object.keys(r.vars).length === 0)).toBe(true)
    } finally {
      db.close()
    }
  })
})
