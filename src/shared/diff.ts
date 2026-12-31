import type { Header, ReplayResponseSnapshot } from './types'

export type LineOp = { type: 'equal' | 'add' | 'del'; text: string }

/** Line diff via LCS with common prefix/suffix trimming. Falls back for huge inputs. */
export function diffLines(a: string[], b: string[]): LineOp[] {
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--
    endB--
  }
  const ops: LineOp[] = a.slice(0, start).map((text) => ({ type: 'equal', text }))
  const midA = a.slice(start, endA)
  const midB = b.slice(start, endB)
  if (midA.length * midB.length > 4_000_000) {
    ops.push(...midA.map((text): LineOp => ({ type: 'del', text })), ...midB.map((text): LineOp => ({ type: 'add', text })))
  } else {
    const n = midA.length
    const m = midB.length
    const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1))
    for (let i = n - 1; i >= 0; i--)
      for (let j = m - 1; j >= 0; j--)
        dp[i][j] = midA[i] === midB[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
    let i = 0
    let j = 0
    while (i < n && j < m) {
      if (midA[i] === midB[j]) {
        ops.push({ type: 'equal', text: midA[i] })
        i++
        j++
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        ops.push({ type: 'del', text: midA[i++] })
      } else {
        ops.push({ type: 'add', text: midB[j++] })
      }
    }
    while (i < n) ops.push({ type: 'del', text: midA[i++] })
    while (j < m) ops.push({ type: 'add', text: midB[j++] })
  }
  ops.push(...a.slice(endA).map((text): LineOp => ({ type: 'equal', text })))
  return ops
}

export interface JsonChange {
  path: string
  kind: 'added' | 'removed' | 'changed'
  before?: unknown
  after?: unknown
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function join(path: string, key: string | number): string {
  if (typeof key === 'number') return `${path}[${key}]`
  return path ? `${path}.${key}` : key
}

const MAX_DIFF_JSON_DEPTH = 64

/** Structural JSON diff. Arrays are compared index by index. */
export function diffJson(a: unknown, b: unknown, path = '', depth = 0): JsonChange[] {
  if (depth < MAX_DIFF_JSON_DEPTH) {
    if (isObject(a) && isObject(b)) {
      const out: JsonChange[] = []
      const keys = new Set([...Object.keys(a), ...Object.keys(b)])
      for (const k of keys) {
        const p = join(path, k)
        if (!Object.hasOwn(b, k)) out.push({ path: p, kind: 'removed', before: a[k] })
        else if (!Object.hasOwn(a, k)) out.push({ path: p, kind: 'added', after: b[k] })
        else out.push(...diffJson(a[k], b[k], p, depth + 1))
      }
      return out
    }
    if (Array.isArray(a) && Array.isArray(b)) {
      const out: JsonChange[] = []
      for (let i = 0; i < Math.max(a.length, b.length); i++) {
        const p = join(path, i)
        if (i >= b.length) out.push({ path: p, kind: 'removed', before: a[i] })
        else if (i >= a.length) out.push({ path: p, kind: 'added', after: b[i] })
        else out.push(...diffJson(a[i], b[i], p, depth + 1))
      }
      return out
    }
  }
  if (Object.is(a, b) || JSON.stringify(a) === JSON.stringify(b)) return []
  return [{ path: path || '(root)', kind: 'changed', before: a, after: b }]
}

export interface HeaderChange {
  name: string
  kind: 'added' | 'removed' | 'changed' | 'same'
  before?: string
  after?: string
}

export function diffHeaders(a: Header[], b: Header[]): HeaderChange[] {
  const collect = (hs: Header[]) => {
    const m = new Map<string, string[]>()
    for (const [k, v] of hs) m.set(k.toLowerCase(), [...(m.get(k.toLowerCase()) ?? []), v])
    return m
  }
  const ma = collect(a)
  const mb = collect(b)
  const names = [...new Set([...ma.keys(), ...mb.keys()])].sort()
  return names.map((name): HeaderChange => {
    const va = ma.get(name)?.join(', ')
    const vb = mb.get(name)?.join(', ')
    if (va === undefined) return { name, kind: 'added', after: vb }
    if (vb === undefined) return { name, kind: 'removed', before: va }
    return { name, kind: va === vb ? 'same' : 'changed', before: va, after: vb }
  })
}

export interface CompareInput {
  status: number
  headers: Header[]
  body: string
  size: number
  durationMs: number
  mimeType?: string
  truncated?: boolean
  bodyHash?: string
}

export type BodyDiff =
  | { kind: 'json'; changes: JsonChange[] }
  | { kind: 'text'; lines: LineOp[] }
  | { kind: 'identical' }
  | { kind: 'unavailable'; reason: string }

export interface CompareResult {
  status: { a: number; b: number; changed: boolean }
  size: { a: number; b: number; delta: number }
  duration: { a: number; b: number; delta: number }
  headers: HeaderChange[]
  body: BodyDiff
}

export function tryParseJson(text: string): { ok: true; value: unknown } | { ok: false } {
  const t = text.trim()
  if (!t || (t[0] !== '{' && t[0] !== '[' && t[0] !== '"' && !/^-?\d/.test(t) && !/^(true|false|null)$/.test(t)))
    return { ok: false }
  try {
    return { ok: true, value: JSON.parse(t) }
  } catch {
    return { ok: false }
  }
}

export function compareResponses(a: CompareInput, b: CompareInput): CompareResult {
  let body: BodyDiff
  if ((a.truncated || b.truncated) && !(a.bodyHash && b.bodyHash)) {
    body = { kind: 'unavailable', reason: 'At least one body is incomplete; equality cannot be established.' }
  } else if (a.bodyHash && b.bodyHash && a.bodyHash === b.bodyHash) {
    body = { kind: 'identical' }
  } else if (a.bodyHash && b.bodyHash && a.bodyHash !== b.bodyHash && a.body === b.body) {
    body = { kind: 'unavailable', reason: 'Complete body hashes differ, although the stored previews match.' }
  } else if (a.body === b.body) {
    body = { kind: 'identical' }
  } else {
    const ja = tryParseJson(a.body)
    const jb = tryParseJson(b.body)
    if (ja.ok && jb.ok) {
      const changes = diffJson(ja.value, jb.value)
      body = changes.length ? { kind: 'json', changes } : { kind: 'identical' }
    } else {
      body = { kind: 'text', lines: diffLines(a.body.split('\n'), b.body.split('\n')) }
    }
  }
  return {
    status: { a: a.status, b: b.status, changed: a.status !== b.status },
    size: { a: a.size, b: b.size, delta: b.size - a.size },
    duration: { a: a.durationMs, b: b.durationMs, delta: b.durationMs - a.durationMs },
    headers: diffHeaders(a.headers, b.headers),
    body
  }
}

export function snapshotToCompareInput(r: ReplayResponseSnapshot, durationMs: number): CompareInput {
  const legacyBinary = !r.bodyBase64 && !r.bodyHash && r.body.startsWith('[binary content,')
  return { status: r.status, headers: r.headers, body: r.bodyBase64 ?? r.body, size: r.size, durationMs, mimeType: r.mimeType, truncated: r.truncated || legacyBinary, bodyHash: r.bodyHash }
}
