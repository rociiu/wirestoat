import { beforeEach, describe, expect, it, vi } from 'vitest'
import { WirestoatDb } from '../src/main/db/database'
import { findingToMarkdown } from '@shared/notebook'
import { WsFrameStore } from '../src/main/capture/wsStore'
import { NetworkRecorder } from '../src/main/capture/recorder'
import type { WsFrame } from '@shared/types'

let db: WirestoatDb
beforeEach(() => {
  db = new WirestoatDb(':memory:')
})

describe('findings', () => {
  it('creates, edits, collects evidence and exports Markdown', () => {
    const p = db.createProject('x')
    const f = db.createFinding(p.id, '  Possible IDOR on orders  ', [
      { kind: 'request', requestId: 'r1', url: 'https://shop.test/api/orders/1001', summary: 'GET /api/orders/1001 → 200' }
    ])
    expect(f).toMatchObject({ title: 'Possible IDOR on orders', status: 'Investigating', tags: [] })
    expect(f.evidence[0].id).toBeTruthy()

    db.updateFinding(f.id, { status: 'Confirmed', notes: 'Bob can read Alice\'s order.', tags: ['idor', ' authz ', 'idor', ''] })
    db.updateFinding(f.id, { status: 'Bogus' as never })
    const withRun = db.addEvidence(f.id, { kind: 'identityRun', replayId: 'rp', runId: 'run', summary: 'Default 200 · Bob 200 · No credentials 401' })!
    expect(withRun.evidence).toHaveLength(2)
    const after = db.removeEvidence(f.id, withRun.evidence[0].id)!
    expect(after.evidence.map((e) => e.kind)).toEqual(['identityRun'])

    const saved = db.listFindings(p.id)[0]
    expect(saved).toMatchObject({ status: 'Confirmed', tags: ['idor', 'authz'] })
    expect(findingToMarkdown(saved)).toBe(
      '## Possible IDOR on orders\n\n**Status:** Confirmed\n**Tags:** idor, authz\n\nBob can read Alice\'s order.\n\n### Evidence\n\n- **Replay As:** Default 200 · Bob 200 · No credentials 401\n'
    )
    db.removeProject(p.id)
    expect(db.listFindings(p.id)).toEqual([])
  })

  it('accepts a session as evidence and renders it in Markdown', () => {
    const p = db.createProject('s')
    const f = db.addEvidence(
      db.createFinding(p.id, 'Auth check', []).id,
      { kind: 'session', sessionId: 'sess1', summary: 'Alice session' }
    )!
    expect(f.evidence[0]).toMatchObject({ kind: 'session', sessionId: 'sess1' })
    expect(findingToMarkdown(f)).toContain('- **Session:** Alice session')
  })
})

describe('WebSocket frames', () => {
  it('records frames with wall-clock time, sequence and binary size', () => {
    const frames: WsFrame[] = []
    const rec = new NetworkRecorder({ tabId: 't', sessionId: 's', newId: () => 'ws1', isInScope: () => true, onUpdate: () => {}, onWsFrame: (f) => frames.push(f) })
    rec.handle('Network.webSocketCreated', { requestId: 'c1', url: 'wss://shop.test/events', initiator: { type: 'script' } })
    rec.handle('Network.webSocketWillSendHandshakeRequest', { requestId: 'c1', timestamp: 50, wallTime: 1_700_000_000, request: { headers: {} } })
    rec.handle('Network.webSocketFrameSent', { requestId: 'c1', timestamp: 50.5, response: { opcode: 1, payloadData: '{"type":"subscribe"}' } })
    rec.handle('Network.webSocketFrameReceived', { requestId: 'c1', timestamp: 51, response: { opcode: 2, payloadData: 'AAEC' } })
    rec.handle('Network.webSocketFrameReceived', { requestId: 'unknown', timestamp: 51, response: { opcode: 1, payloadData: 'x' } })
    expect(frames).toEqual([
      { requestId: 'ws1', seq: 1, direction: 'sent', opcode: 1, data: '{"type":"subscribe"}', size: 20, truncated: false, timestamp: 1_700_000_000_500 },
      { requestId: 'ws1', seq: 2, direction: 'received', opcode: 2, data: 'AAEC', size: 3, truncated: false, timestamp: 1_700_000_001_000 }
    ])
  })

  it('batches to the UI and caps each connection', () => {
    vi.useFakeTimers()
    const batches: WsFrame[][] = []
    const store = new WsFrameStore({ send: (b) => batches.push(b), maxPerConnection: 2 })
    const frame = (requestId: string, seq: number): WsFrame => ({ requestId, seq, direction: 'received', opcode: 1, data: '', size: 0, truncated: false, timestamp: seq })
    store.add(frame('a', 1))
    store.add(frame('a', 2))
    store.add(frame('a', 3))
    store.add(frame('b', 1))
    expect(batches).toEqual([])
    vi.advanceTimersByTime(100)
    expect(batches[0]).toHaveLength(4)
    expect(store.get('a').map((f) => f.seq)).toEqual([2, 3])
    store.clear((id) => id === 'b')
    expect(store.get('a')).toEqual([])
    expect(store.get('b')).toHaveLength(1)
    vi.useRealTimers()
  })
})
