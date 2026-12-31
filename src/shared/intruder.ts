import type { IntruderResult, ReplayResponseSnapshot } from './types'
import { runSyncTransform } from './decode'
import { compileSafeRegex } from './safeRegex'

/**
 * Intruder sends one request per payload, each with the payload spliced into a
 * single marked position of a raw request template — the manual Replay workflow,
 * automated over a list. These are the pure helpers shared by the main process
 * (building each request) and the renderer (marking positions, reading results).
 */

/** Delimiter that brackets the insertion point, e.g. `id=§1§`. Burp uses the same character. */
export const MARKER = '§'

/** Hard ceilings so a stray paste can't launch runaway requests. */
export const MAX_PAYLOADS = 50_000
export const MAX_DELAY_MS = 5000
export const MAX_CONCURRENCY = 20
export const DEFAULT_CONCURRENCY = 1
export const MAX_PARALLEL_BURST = 30

const SPAN = /§[^§]*§/
const SPAN_G = /§[^§]*§/g

/** Number of complete `§…§` spans in the template. Intruder requires at least one. */
export function countPositions(raw: string): number {
  return raw.match(SPAN_G)?.length ?? 0
}

/** The inner text of every marked span, in order (the values payloads replace). */
export function markedSpans(raw: string): string[] {
  return (raw.match(SPAN_G) ?? []).map((s) => s.slice(1, -1))
}

/** Wrap the half-open range [start, end) of `raw` in markers, replacing any existing ones. */
export function markSelection(raw: string, start: number, end: number): string {
  const a = Math.max(0, Math.min(start, end))
  const b = Math.min(raw.length, Math.max(start, end))
  const cleaned = clearMarkers(raw)
  // Re-map the offsets onto the marker-free string so selecting across old markers still works.
  const left = clearMarkers(raw.slice(0, a)).length
  const inner = clearMarkers(raw.slice(a, b))
  return `${cleaned.slice(0, left)}${MARKER}${inner}${MARKER}${cleaned.slice(left + inner.length)}`
}

export function clearMarkers(raw: string): string {
  return raw.split(MARKER).join('')
}

/**
 * Add a marked span around the half-open range [start, end) of `raw`, keeping any existing
 * markers (for multiple positions). Offsets are into `raw` as displayed (markers included).
 * A selection that crosses an existing marker is rejected (returns `raw` unchanged).
 */
export function addMark(raw: string, start: number, end: number): string {
  const a = Math.max(0, Math.min(start, end))
  const b = Math.min(raw.length, Math.max(start, end))
  if (a === b || raw.slice(a, b).includes(MARKER)) return raw
  // Reject selections strictly inside an existing `§…§` span (odd number of markers before `a`).
  let priorMarkers = 0
  for (let i = 0; i < a; i++) if (raw[i] === MARKER) priorMarkers++
  if (priorMarkers % 2 === 1) return raw
  return `${raw.slice(0, a)}${MARKER}${raw.slice(a, b)}${MARKER}${raw.slice(b)}`
}

/** The text currently bracketed by the first marker pair (the value payloads replace), or null. */
export function markedSpan(raw: string): string | null {
  const m = raw.match(SPAN)
  return m ? m[0].slice(1, -1) : null
}

/** Build one concrete raw request by replacing the first marked span with `payload`. */
export function applyPayload(raw: string, payload: string, encode: boolean): string {
  const val = encode ? encodeURIComponent(payload) : payload
  return raw.replace(SPAN, () => val)
}

/** Replace every marked span, in order, with the matching value from `values`. */
export function applyPayloads(raw: string, values: string[], encode: boolean): string {
  let i = 0
  return raw.replace(SPAN_G, () => {
    const v = values[i++] ?? ''
    return encode ? encodeURIComponent(v) : v
  })
}

/**
 * How payloads map onto positions:
 * - `sniper`: one shared list; each request varies a single position, the rest keep their marked text.
 * - `pitchfork`: one list per position, advanced in lockstep (stops at the shortest list).
 * - `clusterbomb`: one list per position, every combination (cartesian product).
 */
export type AttackMode = 'sniper' | 'pitchfork' | 'clusterbomb'

export const ATTACK_MODES: { id: AttackMode; label: string; hint: string }[] = [
  { id: 'sniper', label: 'Sniper', hint: 'One list, one position at a time' },
  { id: 'pitchfork', label: 'Pitchfork', hint: 'One list per position, in lockstep' },
  { id: 'clusterbomb', label: 'Cluster bomb', hint: 'One list per position, every combination' }
]

/** One request to send: the value spliced into each position, and (sniper) which position varies. */
export interface Job {
  values: string[]
  /** Sniper only: 0-based index of the position this job varies. */
  position?: number
}

/**
 * Expand an attack into the concrete jobs to run. `originals` is the marked text of each position
 * (used for the positions a sniper job leaves untouched); `lists` holds the payloads (index 0 for
 * sniper, one per position otherwise). Capped at `max` jobs.
 */
export function planJobs(mode: AttackMode, originals: string[], lists: string[][], max = MAX_PAYLOADS): Job[] {
  const n = originals.length
  if (n === 0) return []
  const jobs: Job[] = []
  if (mode === 'sniper') {
    const list = lists[0] ?? []
    for (let p = 0; p < n; p++)
      for (const v of list) {
        if (jobs.length >= max) return jobs
        const values = originals.slice()
        values[p] = v
        jobs.push({ values, position: p })
      }
    return jobs
  }
  const cols = Array.from({ length: n }, (_, p) => lists[p] ?? [])
  if (cols.some((c) => c.length === 0)) return []
  if (mode === 'pitchfork') {
    const len = Math.min(...cols.map((c) => c.length))
    for (let i = 0; i < len && jobs.length < max; i++) jobs.push({ values: cols.map((c) => c[i]) })
    return jobs
  }
  // cluster bomb: cartesian product, first position varies fastest.
  const idx = new Array(n).fill(0)
  for (;;) {
    if (jobs.length >= max) break
    jobs.push({ values: idx.map((j, p) => cols[p][j]) })
    let p = 0
    for (; p < n; p++) {
      if (++idx[p] < cols[p].length) break
      idx[p] = 0
    }
    if (p === n) break
  }
  return jobs
}

/** The number of jobs an attack would produce, without materializing them all. */
export function jobCount(mode: AttackMode, positions: number, lists: string[][]): number {
  if (positions === 0) return 0
  if (mode === 'sniper') return positions * (lists[0]?.length ?? 0)
  const cols = Array.from({ length: positions }, (_, p) => lists[p]?.length ?? 0)
  if (cols.some((c) => c === 0)) return 0
  return mode === 'pitchfork' ? Math.min(...cols) : cols.reduce((a, b) => a * b, 1)
}

/** A short label for a job's payload(s), for the result row. */
export function jobLabel(values: string[], position?: number): string {
  if (position !== undefined) return values[position] || '∅'
  return values.map((v) => v || '∅').join(' / ')
}

/** One payload per line; blank lines are dropped but surrounding whitespace is kept. */
export function parsePayloads(text: string): string[] {
  return text.split(/\r?\n/).filter((line) => line.trim().length > 0)
}

export interface PayloadPreset {
  id: string
  label: string
  payloads: string[]
}

const range = (from: number, to: number): string[] => Array.from({ length: to - from + 1 }, (_, i) => String(from + i))

/**
 * Starter payload lists for common checks. These are ordinary probe values for
 * authorized testing; users paste their own lists for anything beyond a first look.
 */
export const PAYLOAD_PRESETS: PayloadPreset[] = [
  { id: 'numbers', label: 'Numbers 0–50', payloads: range(0, 50) },
  { id: 'ids', label: 'ID probes', payloads: ['0', '1', '2', '3', '-1', '9999', '99999', '1.0', 'null', 'true', 'false'] },
  { id: 'booleans', label: 'Booleans', payloads: ['true', 'false', '1', '0', 'yes', 'no', 'null'] },
  { id: 'sqli', label: 'SQLi probes', payloads: ["'", '"', "' OR '1'='1", "' OR 1=1-- -", '" OR "1"="1', "')--", '1 OR 1=1', "admin'--"] },
  { id: 'xss', label: 'XSS probes', payloads: ['<script>alert(1)</script>', '"><img src=x onerror=alert(1)>', '><svg onload=alert(1)>', 'javascript:alert(1)', '{{7*7}}', '${7*7}'] },
  { id: 'paths', label: 'Common paths', payloads: ['admin', 'login', 'config', '.git/config', '.env', 'robots.txt', 'api', 'debug', 'backup', 'test'] }
]

export interface ResultSummary {
  /** Modal HTTP status across completed results (the "expected" one). */
  baselineStatus: number | null
  /** Modal response length (bytes). */
  baselineLength: number | null
  /** Modal response body fingerprint (short hash). */
  baselineHash: string | null
  /** Distinct body fingerprints seen across completed results. */
  uniqueHashes: number
  /** Median response time (ms) of completed results. */
  medianMs: number | null
  /** Ids of results that stand out on any signal. */
  anomalies: Set<string>
  /** Per-result short reasons it stands out (e.g. "status 200", "length", "body", "slow"). */
  reasons: Map<string, string[]>
}

/** Stable 8-char fingerprint of a response body (prefers server-computed SHA-256 `bodyHash`). */
export function responseBodyFingerprint(res: ReplayResponseSnapshot | undefined): string {
  if (!res) return ''
  if (res.bodyHash) return res.bodyHash.slice(0, 8)
  const src = res.bodyBase64 ?? res.body ?? ''
  let h = 2166136261
  for (let i = 0; i < src.length; i++) {
    h ^= src.charCodeAt(i)
    h = Math.imul(h, 1677619)
  }
  return (h >>> 0).toString(16).padStart(8, '0')
}

function modal<T>(counts: Map<T, number>): T | null {
  let best: T | null = null
  let bestN = 0
  for (const [value, n] of counts) if (n > bestN) ((best = value), (bestN = n))
  return best
}

/**
 * Flag the results worth looking at first: the common status / length / body hash is treated
 * as the baseline, and anything that deviates is marked so the UI can highlight it.
 */
export function summarizeResults(results: IntruderResult[]): ResultSummary {
  const done = results.filter((r) => r.response)
  const statusCounts = new Map<number, number>()
  const lengthCounts = new Map<number, number>()
  const hashCounts = new Map<string, number>()
  const times: number[] = []
  for (const r of done) {
    statusCounts.set(r.response!.status, (statusCounts.get(r.response!.status) ?? 0) + 1)
    lengthCounts.set(r.response!.size, (lengthCounts.get(r.response!.size) ?? 0) + 1)
    const fp = responseBodyFingerprint(r.response)
    hashCounts.set(fp, (hashCounts.get(fp) ?? 0) + 1)
    times.push(r.durationMs)
  }
  const baselineStatus = modal(statusCounts)
  const baselineLength = modal(lengthCounts)
  const baselineHash = modal(hashCounts)
  const uniqueHashes = hashCounts.size
  times.sort((a, b) => a - b)
  const medianMs = times.length ? times[Math.floor(times.length / 2)] : null
  const anomalies = new Set<string>()
  const reasons = new Map<string, string[]>()
  const add = (id: string, reason: string) => {
    anomalies.add(id)
    const list = reasons.get(id) ?? []
    list.push(reason)
    reasons.set(id, list)
  }
  // Only call things out once there is enough of a baseline to deviate from.
  if (done.length >= 3) {
    const baselineLenCount = baselineLength !== null ? (lengthCounts.get(baselineLength) ?? 0) : 0
    const baselineHashCount = baselineHash !== null ? (hashCounts.get(baselineHash) ?? 0) : 0
    const rareCap = Math.max(2, Math.floor(done.length * 0.1))
    const hasDominantLen = baselineLenCount >= Math.max(3, Math.ceil(done.length * 0.5))
    const hasDominantHash = baselineHashCount >= Math.max(3, Math.ceil(done.length * 0.5))
    for (const r of results) {
      if (r.error) {
        add(r.id, 'error')
        continue
      }
      if (!r.response) continue
      if (r.response.status !== baselineStatus) add(r.id, `status ${r.response.status}`)
      const lenCount = lengthCounts.get(r.response.size) ?? 0
      const anomalousLen =
        baselineLength !== null &&
        r.response.size !== baselineLength &&
        (lenCount === 1 || (hasDominantLen && lenCount <= rareCap && lenCount < baselineLenCount))
      if (anomalousLen) add(r.id, 'length')
      const fp = responseBodyFingerprint(r.response)
      const hashCount = hashCounts.get(fp) ?? 0
      const anomalousBody =
        !anomalousLen &&
        baselineHash !== null &&
        fp !== baselineHash &&
        (hashCount === 1 || (hasDominantHash && hashCount <= rareCap && hashCount < baselineHashCount))
      if (anomalousBody) add(r.id, 'body')
      // Timing outlier: markedly slower than the median (and slow in absolute terms).
      if (medianMs !== null && medianMs > 0 && r.durationMs > medianMs * 3 && r.durationMs - medianMs > 250) add(r.id, 'slow')
    }
  }
  return { baselineStatus, baselineLength, baselineHash, uniqueHashes, medianMs, anomalies, reasons }
}


// ---- Generators, per-position processors, and Grep Match / Extract ---------

export type ProcessorKind =
  | 'urlEncode'
  | 'doubleUrlEncode'
  | 'base64Encode'
  | 'base64UrlEncode'
  | 'jsonEscape'
  | 'prefix'
  | 'suffix'
  | 'lowercase'
  | 'uppercase'

export interface PayloadProcessor {
  kind: ProcessorKind
  /** Used by `prefix` and `suffix`. */
  arg?: string
}

export const PROCESSOR_KINDS: Array<{ kind: ProcessorKind; label: string; needsArg?: string }> = [
  { kind: 'urlEncode', label: 'URL Encode' },
  { kind: 'doubleUrlEncode', label: 'Double URL Encode' },
  { kind: 'base64Encode', label: 'Base64 Encode' },
  { kind: 'base64UrlEncode', label: 'Base64URL Encode' },
  { kind: 'jsonEscape', label: 'JSON Escape' },
  { kind: 'prefix', label: 'Add Prefix', needsArg: 'Prefix' },
  { kind: 'suffix', label: 'Add Suffix', needsArg: 'Suffix' },
  { kind: 'lowercase', label: 'Lowercase' },
  { kind: 'uppercase', label: 'Uppercase' }
]

/** Apply an ordered chain of text transforms to a single parameterized input value. */
export function applyPayloadProcessors(value: string, processors?: PayloadProcessor[]): string {
  if (!processors?.length) return value
  let out = value
  for (const p of processors) {
    switch (p.kind) {
      case 'urlEncode':
      case 'doubleUrlEncode':
      case 'base64Encode':
      case 'base64UrlEncode':
      case 'jsonEscape':
        out = runSyncTransform(p.kind, out)
        break
      case 'prefix':
        out = `${p.arg ?? ''}${out}`
        break
      case 'suffix':
        out = `${out}${p.arg ?? ''}`
        break
      case 'lowercase':
        out = out.toLowerCase()
        break
      case 'uppercase':
        out = out.toUpperCase()
        break
    }
  }
  return out
}

/** Generate a numeric sequence (capped at `max`). */
export function generateNumbers(from: number, to: number, step = 1, padWidth = 0, max = MAX_PAYLOADS): string[] {
  if (!Number.isFinite(from) || !Number.isFinite(to)) return []
  const s = Number.isFinite(step) ? Math.max(1, Math.abs(Math.trunc(step) || 1)) : 1
  const pad = Number.isFinite(padWidth) ? Math.min(32, Math.max(0, Math.trunc(padWidth))) : 0
  const start = Math.trunc(from)
  const end = Math.trunc(to)
  const dir = end >= start ? 1 : -1
  const out: string[] = []
  for (let n = start; dir > 0 ? n <= end : n >= end; n += dir * s) {
    if (out.length >= max) break
    const str = String(n)
    out.push(pad > 0 && n >= 0 ? str.padStart(pad, '0') : str)
  }
  return out
}

/** Generate a hexadecimal sequence (capped at `max`). */
export function generateHexRange(from: number, to: number, step = 1, padWidth = 0, max = MAX_PAYLOADS): string[] {
  if (!Number.isFinite(from) || !Number.isFinite(to)) return []
  const s = Number.isFinite(step) ? Math.max(1, Math.abs(Math.trunc(step) || 1)) : 1
  const pad = Number.isFinite(padWidth) ? Math.min(32, Math.max(0, Math.trunc(padWidth))) : 0
  const start = Math.max(0, Math.trunc(from))
  const end = Math.max(0, Math.trunc(to))
  const dir = end >= start ? 1 : -1
  const out: string[] = []
  for (let n = start; dir > 0 ? n <= end : n >= end; n += dir * s) {
    if (out.length >= max) break
    const h = n.toString(16)
    out.push(pad > 0 ? h.padStart(pad, '0') : h)
  }
  return out
}

/** Generate single characters between `fromChar` and `toChar` inclusive (capped at `max`). */
export function generateCharRange(fromChar: string, toChar: string, max = 256): string[] {
  if (!fromChar || !toChar) return []
  const a = fromChar.charCodeAt(0)
  const b = toChar.charCodeAt(0)
  const dir = b >= a ? 1 : -1
  const out: string[] = []
  for (let c = a; dir > 0 ? c <= b : c >= b; c += dir) {
    if (out.length >= max) break
    out.push(String.fromCharCode(c))
  }
  return out
}

export interface GrepMatchRule {
  id: string
  label: string
  pattern: string
  regex?: boolean
  ignoreCase?: boolean
}

export interface GrepExtractRule {
  id: string
  label: string
  /** Regex pattern (uses capture group 1 when present, else full match). */
  pattern: string
}

function responseSearchText(res: ReplayResponseSnapshot): string {
  const head = res.headers.map(([k, v]) => `${k}: ${v}`).join('\n')
  return `${res.status} ${res.statusText}\n${head}\n\n${res.body}`
}

/** Evaluate Grep Match rules against a response's headers + body. */
export function evaluateGrepMatches(res: ReplayResponseSnapshot, rules?: GrepMatchRule[]): Record<string, boolean> {
  if (!rules?.length) return {}
  const text = responseSearchText(res)
  const out: Record<string, boolean> = {}
  for (const r of rules) {
    if (!r.pattern) continue
    if (r.regex) {
      const re = compileSafeRegex(r.pattern, r.ignoreCase ? 'i' : '')
      out[r.id] = re ? re.test(text) : false
    } else {
      out[r.id] = r.ignoreCase ? text.toLowerCase().includes(r.pattern.toLowerCase()) : text.includes(r.pattern)
    }
  }
  return out
}

/** Evaluate Grep Extract regex rules against a response's headers + body. */
export function evaluateGrepExtracts(res: ReplayResponseSnapshot, rules?: GrepExtractRule[]): Record<string, string> {
  if (!rules?.length) return {}
  const text = responseSearchText(res)
  const out: Record<string, string> = {}
  for (const r of rules) {
    if (!r.pattern) continue
    const re = compileSafeRegex(r.pattern)
    const m = re?.exec(text)
    if (m) out[r.id] = (m[1] ?? m[0]).slice(0, 200)
  }
  return out
}
