import { describe, expect, it } from 'vitest'
import { compareResponses, diffHeaders, diffJson, diffLines } from '@shared/diff'

describe('diffJson', () => {
  it('reports added, removed, changed with paths', () => {
    const c = diffJson({ role: 'user', a: 1, nested: { x: [1, 2] } }, { role: 'admin', b: 2, nested: { x: [1, 3, 4] } })
    expect(c).toContainEqual({ path: 'role', kind: 'changed', before: 'user', after: 'admin' })
    expect(c).toContainEqual({ path: 'a', kind: 'removed', before: 1 })
    expect(c).toContainEqual({ path: 'b', kind: 'added', after: 2 })
    expect(c).toContainEqual({ path: 'nested.x[1]', kind: 'changed', before: 2, after: 3 })
    expect(c).toContainEqual({ path: 'nested.x[2]', kind: 'added', after: 4 })
  })
  it('is empty for equal values', () => {
    expect(diffJson({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] })).toEqual([])
  })
  it('handles type changes', () => {
    expect(diffJson({ a: 1 }, { a: { b: 1 } })[0].kind).toBe('changed')
  })
})

describe('diffLines', () => {
  it('produces add/del/equal ops', () => {
    const ops = diffLines(['a', 'b', 'c'], ['a', 'x', 'c', 'd'])
    expect(ops.map((o) => `${o.type}:${o.text}`)).toEqual(['equal:a', 'del:b', 'add:x', 'equal:c', 'add:d'])
  })
})

describe('compareResponses', () => {
  const base = { status: 200, headers: [['Content-Type', 'application/json']] as Array<[string, string]>, size: 10, durationMs: 50 }
  it('uses structural comparison for JSON', () => {
    const r = compareResponses({ ...base, body: '{"role":"user"}' }, { ...base, status: 403, body: '{"role":"admin"}', size: 12, durationMs: 40 })
    expect(r.status.changed).toBe(true)
    expect(r.size.delta).toBe(2)
    expect(r.duration.delta).toBe(-10)
    expect(r.body.kind).toBe('json')
    if (r.body.kind === 'json') expect(r.body.changes[0]).toMatchObject({ path: 'role', kind: 'changed' })
  })
  it('falls back to text diff and detects identical', () => {
    expect(compareResponses({ ...base, body: 'a\nb' }, { ...base, body: 'a\nc' }).body.kind).toBe('text')
    expect(compareResponses({ ...base, body: 'same' }, { ...base, body: 'same' }).body.kind).toBe('identical')
    expect(compareResponses({ ...base, body: '{"a":1, "b":2}' }, { ...base, body: '{"b":2,"a":1}' }).body.kind).toBe('identical')
  })
  it('diffs headers case-insensitively', () => {
    const h = diffHeaders([['X-A', '1'], ['Same', 'x']], [['x-a', '2'], ['same', 'x'], ['New', 'y']])
    expect(h.find((x) => x.name === 'x-a')?.kind).toBe('changed')
    expect(h.find((x) => x.name === 'same')?.kind).toBe('same')
    expect(h.find((x) => x.name === 'new')?.kind).toBe('added')
  })
})
