import { describe, expect, it } from 'vitest'
import {
  applyPayload,
  clearMarkers,
  countPositions,
  markedSpan,
  markSelection,
  parsePayloads,
  PAYLOAD_PRESETS,
  summarizeResults
} from '../src/shared/intruder'
import type { IntruderResult } from '../src/shared/types'

const result = (over: Partial<IntruderResult>): IntruderResult => ({
  id: Math.random().toString(36),
  index: 0,
  payload: 'x',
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
})
