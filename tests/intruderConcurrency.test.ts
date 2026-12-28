import { describe, expect, it, vi } from 'vitest'
import { responseBodyFingerprint, summarizeResults, MAX_PAYLOADS } from '@shared/intruder'
import type { IntruderResult } from '@shared/types'
import { WirestoatDb } from '../src/main/db/database'
import { Controller } from '../src/main/controller'
import type { HttpEngine } from '../src/main/replay/engine'

vi.mock('electron', () => ({
  session: { fromPartition: () => ({ cookies: { get: async () => [] }, setProxy: async () => {} }) },
  dialog: {},
  BaseWindow: class {},
  BrowserWindow: class {},
  WebContentsView: class {},
  Menu: {},
  clipboard: {}
}))

describe('Intruder body-hash anomaly detection and higher payload ceiling', () => {
  it('detects equal-length body differences via body hash and reports unique hash count', () => {
    expect(MAX_PAYLOADS).toBeGreaterThanOrEqual(50_000)
    const makeRes = (id: string, body: string): IntruderResult => ({
      id,
      index: 0,
      payload: id,
      payloads: [id],
      request: { method: 'GET', url: 'https://api.example.com/', headers: [], body: '' },
      sentAt: 0,
      durationMs: 10,
      response: { status: 200, statusText: 'OK', httpVersion: 'HTTP/1.1', headers: [], body, truncated: false, size: body.length, mimeType: 'application/json' }
    })
    // All four responses are 14 bytes and HTTP 200, but r4 has different content
    const results = [
      makeRes('r1', '{"ok":"false"}'),
      makeRes('r2', '{"ok":"false"}'),
      makeRes('r3', '{"ok":"false"}'),
      makeRes('r4', '{"ok":"true!"}')
    ]
    const summary = summarizeResults(results)
    expect(summary.uniqueHashes).toBe(2)
    expect(summary.anomalies.has('r4')).toBe(true)
    expect(summary.reasons.get('r4')).toContain('body')
    expect(responseBodyFingerprint(results[0].response)).not.toBe(responseBodyFingerprint(results[3].response))
  })
})

describe('Intruder worker pool, parallel burst, and Repeater sendReplayParallel', () => {
  it('runs concurrent Intruder workers and persists results in index order', async () => {
    const db = new WirestoatDb(':memory:')
    let inFlight = 0
    let maxInFlight = 0
    const engine: HttpEngine = {
      name: 'mock',
      async send(req) {
        inFlight++
        maxInFlight = Math.max(maxInFlight, inFlight)
        await new Promise((r) => setTimeout(r, 25))
        inFlight--
        return {
          durationMs: 25,
          response: { status: 200, statusText: 'OK', httpVersion: 'HTTP/1.1', headers: [], body: req.url, truncated: false, size: req.url.length, mimeType: 'text/plain' }
        }
      }
    }
    try {
      const donePromise = new Promise<void>((resolve) => {
        const fakeUi: any = {
          isDestroyed: () => false,
          webContents: {
            isDestroyed: () => false,
            send: (_ch: string, payload: any) => {
              if (payload?.done) resolve()
            },
            isFocused: () => true,
            focus: () => {}
          }
        }
        const ctrl = new Controller(db, fakeUi, engine)
        ctrl.addScope('api.example.com', 'include')
        ctrl.startIntruder('', {
          rawTemplate: 'GET /items/§1§ HTTP/1.1\nHost: api.example.com\n\n',
          baseUrl: 'https://api.example.com/items/1',
          mode: 'sniper',
          lists: [['1', '2', '3', '4', '5', '6', '7', '8']],
          encode: true,
          delayMs: 0,
          concurrency: 4
        })
      })
      await donePromise
      expect(maxInFlight).toBeGreaterThan(1)
      expect(maxInFlight).toBeLessThanOrEqual(4)
      const runs = db.listIntruderRuns(db.listProjects()[0].id)
      expect(runs).toHaveLength(1)
      const saved = db.getIntruderRun(runs[0].id)!
      expect(saved.results.map((r) => r.index)).toEqual([0, 1, 2, 3, 4, 5, 6, 7])
    } finally {
      db.close()
    }
  })

  it('executes Repeater parallel burst concurrently and enforces project scope', async () => {
    const db = new WirestoatDb(':memory:')
    let inFlight = 0
    let maxInFlight = 0
    const engine: HttpEngine = {
      name: 'mock',
      async send() {
        inFlight++
        maxInFlight = Math.max(maxInFlight, inFlight)
        await new Promise((r) => setTimeout(r, 20))
        inFlight--
        return {
          durationMs: 20,
          response: { status: 200, statusText: 'OK', httpVersion: 'HTTP/1.1', headers: [], body: 'ok', truncated: false, size: 2, mimeType: 'text/plain' }
        }
      }
    }
    try {
      const fakeUi: any = { isDestroyed: () => false, webContents: { isDestroyed: () => false, send: vi.fn(), isFocused: () => true, focus: () => {} } }
      const ctrl = new Controller(db, fakeUi, engine)
      const rep = await ctrl.createReplay({ request: { method: 'POST', url: 'https://api.example.com/redeem', headers: [], body: '{}' } })

      // Without scope -> rejected
      await expect(ctrl.sendReplayParallel(rep.id, rep.request, 5)).rejects.toThrow(/scope/i)

      ctrl.addScope('api.example.com', 'include')
      const attempts = await ctrl.sendReplayParallel(rep.id, rep.request, 5)
      expect(attempts).toHaveLength(5)
      expect(maxInFlight).toBe(5)
      expect(attempts[0].appliedRules).toContain('Parallel burst ×5')
    } finally {
      db.close()
    }
  })
})
