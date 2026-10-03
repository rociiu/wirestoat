import type { IntruderResult } from './types'

/**
 * Intruder sends one request per payload, each with the payload spliced into a
 * single marked position of a raw request template — the manual Replay workflow,
 * automated over a list. These are the pure helpers shared by the main process
 * (building each request) and the renderer (marking positions, reading results).
 */

/** Delimiter that brackets the insertion point, e.g. `id=§1§`. Burp uses the same character. */
export const MARKER = '§'

/** Hard ceilings so a stray paste can't launch tens of thousands of requests. */
export const MAX_PAYLOADS = 5000
export const MAX_DELAY_MS = 5000

const SPAN = /§[^§]*§/

/** Number of complete `§…§` spans in the template. Intruder requires exactly one. */
export function countPositions(raw: string): number {
  return raw.match(/§[^§]*§/g)?.length ?? 0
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

/** The text currently bracketed by the first marker pair (the value payloads replace), or null. */
export function markedSpan(raw: string): string | null {
  const m = raw.match(SPAN)
  return m ? m[0].slice(1, -1) : null
}

/** Build one concrete raw request by replacing the marked span with `payload`. */
export function applyPayload(raw: string, payload: string, encode: boolean): string {
  return raw.replace(SPAN, encode ? encodeURIComponent(payload) : payload)
}

/** One payload per line; blank lines are dropped but surrounding whitespace is kept. */
export function parsePayloads(text: string): string[] {
  return text.split('\n').filter((line) => line.trim().length > 0)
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
  /** Median response time (ms) of completed results. */
  medianMs: number | null
  /** Ids of results that stand out on any signal. */
  anomalies: Set<string>
  /** Per-result short reasons it stands out (e.g. "status 200", "length", "slow"). */
  reasons: Map<string, string[]>
}

function modal(counts: Map<number, number>): number | null {
  let best: number | null = null
  let bestN = 0
  for (const [value, n] of counts) if (n > bestN) ((best = value), (bestN = n))
  return best
}

/**
 * Flag the results worth looking at first: the common status / length is treated
 * as the baseline, and anything that deviates is marked so the UI can highlight it.
 */
export function summarizeResults(results: IntruderResult[]): ResultSummary {
  const done = results.filter((r) => r.response)
  const statusCounts = new Map<number, number>()
  const lengthCounts = new Map<number, number>()
  const times: number[] = []
  for (const r of done) {
    statusCounts.set(r.response!.status, (statusCounts.get(r.response!.status) ?? 0) + 1)
    lengthCounts.set(r.response!.size, (lengthCounts.get(r.response!.size) ?? 0) + 1)
    times.push(r.durationMs)
  }
  const baselineStatus = modal(statusCounts)
  const baselineLength = modal(lengthCounts)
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
    for (const r of results) {
      if (r.error) {
        add(r.id, 'error')
        continue
      }
      if (!r.response) continue
      if (r.response.status !== baselineStatus) add(r.id, `status ${r.response.status}`)
      if ((lengthCounts.get(r.response.size) ?? 0) === 1 && baselineLength !== r.response.size) add(r.id, 'length')
      // Timing outlier: markedly slower than the median (and slow in absolute terms).
      if (medianMs !== null && medianMs > 0 && r.durationMs > medianMs * 3 && r.durationMs - medianMs > 250) add(r.id, 'slow')
    }
  }
  return { baselineStatus, baselineLength, medianMs, anomalies, reasons }
}
