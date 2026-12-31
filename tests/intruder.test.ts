import { describe, expect, it } from 'vitest'
import {
  addMark,
  applyPayload,
  applyPayloads,
  clearMarkers,
  countPositions,
  generateHexRange,
  generateNumbers,
  jobCount,
  jobLabel,
  markedSpan,
  markedSpans,
  markSelection,
  parsePayloads,
  planJobs,
  PAYLOAD_PRESETS,
  summarizeResults
} from '../src/shared/intruder'
import type { IntruderConfig, IntruderResult } from '../src/shared/types'
import { WirestoatDb } from '../src/main/db/database'

const result = (over: Partial<IntruderResult>): IntruderResult => ({
  id: Math.random().toString(36),
  index: 0,
  payload: 'x',
  payloads: ['x'],
  request: { method: 'GET', url: 'https://h/', headers: [], body: '' },
  sentAt: 0,
  durationMs: 1,
  ...over
})
const ok = (status: number, size: number, durationMs = 1) => result({ durationMs, response: { status, statusText: '', httpVersion: 'HTTP/1.1', headers: [], body: '', truncated: false, size, mimeType: 'text/html' } })

describe('markers', () => {
  it('marks a selection and reports one position', () => {
    const raw = 'GET /u?id=1 HTTP/1.1'
    const i = raw.indexOf('1')
    const marked = markSelection(raw, i, i + 1)
    expect(marked).toBe('GET /u?id=§1§ HTTP/1.1')
    expect(countPositions(marked)).toBe(1)
    expect(markedSpan(marked)).toBe('1')
  })

  it('re-marking replaces the previous position', () => {
    const once = markSelection('a=1&b=2', 2, 3)
    expect(countPositions(once)).toBe(1)
    const again = markSelection(once, once.indexOf('2'), once.indexOf('2') + 1)
    // Offsets map onto the marker-free string, so exactly one span remains.
    expect(countPositions(again)).toBe(1)
    expect(clearMarkers(again)).toBe('a=1&b=2')
  })

  it('clearMarkers removes every marker', () => {
    expect(clearMarkers('a=§1§&b=§2§')).toBe('a=1&b=2')
  })
})

describe('applyPayload', () => {
  it('replaces the marked span, url-encoding when asked', () => {
    const raw = 'GET /s?q=§seed§ HTTP/1.1'
    expect(applyPayload(raw, 'a b', false)).toBe('GET /s?q=a b HTTP/1.1')
    expect(applyPayload(raw, 'a b', true)).toBe('GET /s?q=a%20b HTTP/1.1')
  })

  it('only the first position is substituted', () => {
    expect(applyPayload('§a§-§b§', 'X', false)).toBe('X-§b§')
  })

  it('does not interpret $ replacement patterns in applyPayload', () => {
    expect(applyPayload('GET /?p=§x§ HTTP/1.1', "a$&b$'c$$d", false)).toBe("GET /?p=a$&b$'c$$d HTTP/1.1")
  })
})

describe('multiple positions', () => {
  it('addMark keeps existing positions and rejects crossing or nesting inside a marker', () => {
    const one = 'a=§1234§&b=2'
    const two = addMark(one, one.indexOf('2', one.indexOf('&')), one.indexOf('2', one.indexOf('&')) + 1)
    expect(two).toBe('a=§1234§&b=§2§')
    expect(countPositions(two)).toBe(2)
    expect(markedSpans(two)).toEqual(['1234', '2'])
    // A selection spanning an existing marker is refused.
    expect(addMark(two, 0, two.length)).toBe(two)
    // A selection strictly inside an existing marked span is also refused.
    expect(addMark(one, one.indexOf('23'), one.indexOf('23') + 2)).toBe(one)
  })

  it('applyPayloads fills each position in order', () => {
    expect(applyPayloads('x=§a§&y=§b§', ['1', '2'], false)).toBe('x=1&y=2')
    expect(applyPayloads('q=§a§', ['a b'], true)).toBe('q=a%20b')
  })

  it('sniper varies one position at a time, leaving others at their marked text', () => {
    const jobs = planJobs('sniper', ['A', 'B'], [['1', '2']])
    expect(jobs).toEqual([
      { values: ['1', 'B'], position: 0 },
      { values: ['2', 'B'], position: 0 },
      { values: ['A', '1'], position: 1 },
      { values: ['A', '2'], position: 1 }
    ])
    expect(jobCount('sniper', 2, [['1', '2']])).toBe(4)
    expect(jobLabel(['1', 'B'], 0)).toBe('1')
  })

  it('pitchfork advances lists in lockstep, stopping at the shortest', () => {
    expect(planJobs('pitchfork', ['A', 'B'], [['1', '2', '3'], ['x', 'y']]).map((j) => j.values)).toEqual([
      ['1', 'x'],
      ['2', 'y']
    ])
    expect(jobCount('pitchfork', 2, [['1', '2', '3'], ['x', 'y']])).toBe(2)
  })

  it('cluster bomb is the cartesian product, first position fastest', () => {
    expect(planJobs('clusterbomb', ['A', 'B'], [['1', '2'], ['x', 'y']]).map((j) => j.values)).toEqual([
      ['1', 'x'],
      ['2', 'x'],
      ['1', 'y'],
      ['2', 'y']
    ])
    expect(jobCount('clusterbomb', 2, [['1', '2'], ['x', 'y']])).toBe(4)
    expect(jobLabel(['1', 'x'])).toBe('1 / x')
  })

  it('a position with no payloads yields no jobs for pitchfork / cluster', () => {
    expect(planJobs('clusterbomb', ['A', 'B'], [['1'], []])).toEqual([])
    expect(jobCount('pitchfork', 2, [['1'], []])).toBe(0)
  })
})

describe('parsePayloads', () => {
  it('keeps one per line and drops blank lines', () => {
    expect(parsePayloads('a\n\n b \n')).toEqual(['a', ' b '])
  })
})

describe('presets', () => {
  it('every preset has payloads', () => {
    for (const p of PAYLOAD_PRESETS) expect(p.payloads.length).toBeGreaterThan(0)
  })
})

describe('summarizeResults', () => {
  it('flags the status outlier once a baseline exists', () => {
    const results = [ok(200, 100), ok(200, 100), ok(200, 100), ok(403, 100)]
    const s = summarizeResults(results)
    expect(s.baselineStatus).toBe(200)
    expect(s.anomalies.has(results[3].id)).toBe(true)
    expect(s.anomalies.has(results[0].id)).toBe(false)
  })

  it('flags a one-of-a-kind length', () => {
    const results = [ok(200, 100), ok(200, 100), ok(200, 100), ok(200, 5000)]
    const s = summarizeResults(results)
    expect(s.baselineLength).toBe(100)
    expect(s.anomalies.has(results[3].id)).toBe(true)
  })

  it('flags errors', () => {
    const results = [ok(200, 1), ok(200, 1), ok(200, 1), result({ error: 'boom' })]
    expect(summarizeResults(results).anomalies.has(results[3].id)).toBe(true)
  })

  it('stays quiet below three responses', () => {
    const results = [ok(200, 1), ok(500, 9)]
    expect(summarizeResults(results).anomalies.size).toBe(0)
  })

  it('flags a timing outlier and records reasons', () => {
    const results = [ok(200, 100, 40), ok(200, 100, 50), ok(200, 100, 45), ok(200, 100, 900)]
    const s = summarizeResults(results)
    expect(s.medianMs).toBe(50)
    expect(s.anomalies.has(results[3].id)).toBe(true)
    expect(s.reasons.get(results[3].id)).toContain('slow')
  })

  it('names the reason for a status outlier', () => {
    const results = [ok(200, 100), ok(200, 100), ok(200, 100), ok(500, 100)]
    expect(summarizeResults(results).reasons.get(results[3].id)).toEqual(['status 500'])
  })

  it('flags rare repeated length/body anomalies against a dominant baseline and rejects non-finite generator bounds', () => {
    const results = [
      ok(200, 100), ok(200, 100), ok(200, 100), ok(200, 100), ok(200, 100),
      ok(200, 100), ok(200, 100), ok(200, 100), ok(200, 512), ok(200, 512)
    ]
    const s = summarizeResults(results)
    expect(s.anomalies.has(results[8].id)).toBe(true)
    expect(s.anomalies.has(results[9].id)).toBe(true)
    expect(s.anomalies.has(results[0].id)).toBe(false)

    expect(generateNumbers(-Infinity, 10)).toEqual([])
    expect(generateNumbers(NaN, 10)).toEqual([])
    expect(generateHexRange(0, Infinity)).toEqual([])
  })
})

describe('intruder run persistence', () => {
  const config: IntruderConfig = { rawTemplate: 'GET /?id=§1§ HTTP/1.1', baseUrl: 'https://h/', mode: 'sniper', lists: [['1', '2']], encode: true, delayMs: 0 }

  it('saves, lists, reloads and prunes runs per project', () => {
    const db = new WirestoatDb(':memory:')
    const p = db.createProject('x')
    const run = db.saveIntruderRun({
      id: 'run1', projectId: p.id, replayId: null, name: 'orders', status: 'complete', config,
      results: [result({ id: 'a', index: 0 }), result({ id: 'b', index: 1 })]
    })
    expect(run.createdAt).toBeGreaterThan(0)
    const list = db.listIntruderRuns(p.id)
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ id: 'run1', name: 'orders', mode: 'sniper', count: 2, status: 'complete' })
    const full = db.getIntruderRun('run1')!
    expect(full.results.map((r) => r.id)).toEqual(['a', 'b'])
    expect(full.config.mode).toBe('sniper')
    db.removeIntruderRun('run1')
    expect(db.listIntruderRuns(p.id)).toHaveLength(0)
    db.removeProject(p.id)
  })

  it('cascades runs when the project is deleted', () => {
    const db = new WirestoatDb(':memory:')
    const p = db.createProject('y')
    db.saveIntruderRun({ id: 'r', projectId: p.id, replayId: null, name: 'n', status: 'stopped', config, results: [result({ id: 'z' })] })
    db.removeProject(p.id)
    expect(db.getIntruderRun('r')).toBeUndefined()
  })
})
