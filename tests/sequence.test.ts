import { describe, expect, it } from 'vitest'
import { applyExtractions, extractValue, sanitizeSteps, unresolvedVars } from '../src/shared/sequence'
import { WirestoatDb } from '../src/main/db/database'
import type { ReplayResponseSnapshot, SequenceStep } from '../src/shared/types'

const response = (over: Partial<ReplayResponseSnapshot> = {}): ReplayResponseSnapshot => ({
  status: 200,
  statusText: 'OK',
  httpVersion: 'HTTP/1.1',
  headers: [['content-type', 'application/json'], ['location', '/next']],
  body: '{"data":{"token":"abc123"},"items":[{"id":7}]}',
  truncated: false,
  size: 10,
  mimeType: 'application/json',
  ...over
})

const step = (over: Partial<SequenceStep> = {}): SequenceStep => ({
  id: 's1',
  name: 'Step',
  request: { method: 'GET', url: 'https://h/', headers: [], body: '' },
  extractions: [],
  ...over
})

describe('extractValue', () => {
  it('reads status, headers (case-insensitive), json paths and regex groups', () => {
    const r = response()
    expect(extractValue({ name: 'x', source: 'status', expr: '' }, r)).toBe('200')
    expect(extractValue({ name: 'x', source: 'header', expr: 'Location' }, r)).toBe('/next')
    expect(extractValue({ name: 'x', source: 'header', expr: 'missing' }, r)).toBeNull()
    expect(extractValue({ name: 'x', source: 'json', expr: 'data.token' }, r)).toBe('abc123')
    expect(extractValue({ name: 'x', source: 'json', expr: 'items.0.id' }, r)).toBe('7')
    expect(extractValue({ name: 'x', source: 'json', expr: 'data.nope' }, r)).toBeNull()
    expect(extractValue({ name: 'x', source: 'regex', expr: 'token":"([^"]+)' }, r)).toBe('abc123')
    expect(extractValue({ name: 'x', source: 'regex', expr: '(' }, r)).toBeNull()
  })

  it('applyExtractions keeps only resolved, named captures', () => {
    const s = step({
      extractions: [
        { name: 'tok', source: 'json', expr: 'data.token' },
        { name: '', source: 'status', expr: '' },
        { name: 'gone', source: 'header', expr: 'absent' }
      ]
    })
    expect(applyExtractions(s, response())).toEqual({ tok: 'abc123' })
  })
})

describe('unresolvedVars', () => {
  it('flags variables used before they are defined or extracted', () => {
    const steps = [
      step({ id: 'a', request: { method: 'GET', url: 'https://h/?t={{tok}}', headers: [], body: '' }, extractions: [{ name: 'sid', source: 'header', expr: 'x' }] }),
      step({ id: 'b', request: { method: 'GET', url: 'https://h/{{sid}}', headers: [['A', '{{base}}']], body: '' }, extractions: [] })
    ]
    // tok is never produced; sid is extracted in step a so it is fine in step b; base is undefined.
    expect(unresolvedVars({ steps }, new Set()).sort()).toEqual(['base', 'tok'])
    expect(unresolvedVars({ steps }, new Set(['tok', 'base'])).sort()).toEqual([])
  })
})

describe('sanitizeSteps', () => {
  it('drops malformed steps and clamps fields', () => {
    expect(sanitizeSteps('x')).toEqual([])
    const out = sanitizeSteps([
      { id: 'a', name: 'ok', request: { method: 'POST', url: 'https://h/', headers: [['A', 'b']], body: 'x' }, extractions: [{ name: 'v', source: 'bogus', expr: 'e' }] },
      { name: 'no request' }
    ])
    expect(out).toHaveLength(1)
    expect(out[0].extractions[0].source).toBe('header') // bogus → default
  })
})

describe('sequence persistence', () => {
  it('creates, updates steps, lists and cascades on project delete', () => {
    const db = new WirestoatDb(':memory:')
    const p = db.createProject('x')
    const seq = db.createSequence(p.id, 'Login flow')
    expect(db.listSequences(p.id)).toHaveLength(1)
    const updated = db.updateSequence(seq.id, { steps: [step({ id: 's1' })] })!
    expect(updated.steps).toHaveLength(1)
    expect(db.getSequence(seq.id)!.steps[0].name).toBe('Step')
    db.removeProject(p.id)
    expect(db.getSequence(seq.id)).toBeUndefined()
  })
})
