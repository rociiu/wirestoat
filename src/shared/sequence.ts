import type { ReplayRequestSnapshot, ReplayResponseSnapshot, Extraction, SequenceStep, Sequence } from './types'
import { buildCookieHeader, parseCookieHeader, setHeader } from './http'

/** How many steps a sequence may hold, so a stray import can't launch a runaway chain. */
export const MAX_STEPS = 50

export const EXTRACTION_SOURCES: { id: Extraction['source']; label: string; hint: string }[] = [
  { id: 'header', label: 'Response header', hint: 'Header name, e.g. location' },
  { id: 'cookie', label: 'Set-Cookie', hint: 'Cookie name, e.g. session_id' },
  { id: 'json', label: 'JSON field', hint: 'Dot path, e.g. data.token or items.0.id' },
  { id: 'regex', label: 'Regex', hint: 'First capture group, e.g. csrf"\\s*:\\s*"([^"]+)' },
  { id: 'status', label: 'Status code', hint: 'No expression needed' }
]

/** Find a response header value by case-insensitive name (the first match). */
function headerValue(response: ReplayResponseSnapshot, name: string): string | null {
  const lower = name.trim().toLowerCase()
  for (const [k, v] of response.headers) if (k.toLowerCase() === lower) return v
  return null
}

/** Extract a named cookie value from any `Set-Cookie` response header. */
export function extractSetCookie(response: ReplayResponseSnapshot, name: string): string | null {
  const target = name.trim()
  if (!target) return null
  for (const [k, v] of response.headers) {
    if (k.toLowerCase() !== 'set-cookie') continue
    const first = v.split(';')[0]?.trim() ?? ''
    const eq = first.indexOf('=')
    if (eq <= 0) continue
    if (first.slice(0, eq).trim() === target) return first.slice(eq + 1).trim()
  }
  return null
}

/** Simple per-run cookie jar keyed by `host` (host-only) or `.domain` (subdomain-scoped) -> `cookieName -> value`. */
export type SequenceCookieJar = Map<string, Map<string, string>>

/** Record any `Set-Cookie` headers from `response` into `jar` for the request's host. */
export function collectSetCookies(response: ReplayResponseSnapshot, requestUrl: string, jar: SequenceCookieJar): void {
  let host: string
  try {
    host = new URL(requestUrl).hostname.toLowerCase()
  } catch {
    return
  }
  for (const [k, v] of response.headers) {
    if (k.toLowerCase() !== 'set-cookie') continue
    const parts = v.split(';').map((p) => p.trim())
    const pair = parts[0] ?? ''
    const eq = pair.indexOf('=')
    if (eq <= 0) continue
    const cname = pair.slice(0, eq).trim()
    const cval = pair.slice(eq + 1).trim()
    let bucketKey = host
    let expired = false
    let rejectedDomain = false
    for (const attr of parts.slice(1)) {
      const aEq = attr.indexOf('=')
      const lower = (aEq === -1 ? attr : attr.slice(0, aEq)).trim().toLowerCase()
      const av = (aEq === -1 ? '' : attr.slice(aEq + 1)).trim()
      if (lower === 'domain' && av) {
        const d = av.replace(/^\./, '').toLowerCase()
        if (d && (host === d || host.endsWith(`.${d}`))) bucketKey = `.${d}`
        else rejectedDomain = true
      } else if (lower === 'max-age' && av !== '') {
        const secs = Number(av)
        if (Number.isFinite(secs) && secs <= 0) expired = true
      } else if (lower === 'expires' && av) {
        const ts = Date.parse(av)
        if (!Number.isNaN(ts) && ts <= Date.now()) expired = true
      }
    }
    if (rejectedDomain) continue
    let bucket = jar.get(bucketKey)
    if (!bucket) jar.set(bucketKey, (bucket = new Map()))
    if (expired || cval === '') bucket.delete(cname)
    else bucket.set(cname, cval)
  }
}

/** Merge matching jar cookies into a step's request headers (step-explicit cookies override jar values). */
export function applyCookieJar(req: ReplayRequestSnapshot, jar: SequenceCookieJar): ReplayRequestSnapshot {
  let host: string
  try {
    host = new URL(req.url).hostname.toLowerCase()
  } catch {
    return req
  }
  const merged = new Map<string, string>()
  for (const [key, cookies] of jar.entries()) {
    const matches = key.startsWith('.')
      ? host === key.slice(1) || host.endsWith(key)
      : host === key
    if (matches) {
      for (const [k, v] of cookies) merged.set(k, v)
    }
  }
  if (!merged.size) return req
  // Preserve all explicit Cookie headers on the request, overriding jar values with the same name.
  for (const [hk, hv] of req.headers) {
    if (hk.toLowerCase() === 'cookie' && hv) {
      for (const [k, v] of parseCookieHeader(hv)) merged.set(k, v)
    }
  }
  const cookieHeader = buildCookieHeader([...merged.entries()])
  return { ...req, headers: setHeader(req.headers, 'Cookie', cookieHeader) }
}

/** Walk a dot path (`a.b.0.c`) through parsed JSON; returns the leaf as a string, or null. */
function jsonPath(body: string, path: string): string | null {
  let cur: unknown
  try {
    cur = JSON.parse(body)
  } catch {
    return null
  }
  for (const key of path.split('.').map((k) => k.trim()).filter(Boolean)) {
    if (cur == null || typeof cur !== 'object') return null
    cur = (cur as Record<string, unknown>)[key]
  }
  if (cur == null) return null
  if (typeof cur === 'object') return JSON.stringify(cur)
  return String(cur)
}

/** Pull one value out of a response per an extraction rule. Returns null when nothing matched. */
export function extractValue(ex: Extraction, response: ReplayResponseSnapshot): string | null {
  switch (ex.source) {
    case 'status':
      return String(response.status)
    case 'header':
      return headerValue(response, ex.expr)
    case 'cookie':
      return extractSetCookie(response, ex.expr)
    case 'json':
      return jsonPath(response.body, ex.expr)
    case 'regex':
      try {
        const m = new RegExp(ex.expr).exec(response.body)
        return m ? (m[1] ?? m[0]) : null
      } catch {
        return null
      }
  }
}

/** Apply a step's extractions to its response, returning only the variables that resolved. */
export function applyExtractions(step: SequenceStep, response: ReplayResponseSnapshot): Record<string, string> {
  const out: Record<string, string> = {}
  for (const ex of step.extractions) {
    if (!ex.name.trim()) continue
    const v = extractValue(ex, response)
    if (v !== null) out[ex.name.trim()] = v
  }
  return out
}

function sanitizeExtraction(v: unknown): Extraction | null {
  if (!v || typeof v !== 'object') return null
  const e = v as Extraction
  const source: Extraction['source'] = ['header', 'cookie', 'json', 'regex', 'status'].includes(e.source) ? e.source : 'header'
  if (typeof e.name !== 'string') return null
  return { name: e.name.slice(0, 80), source, expr: typeof e.expr === 'string' ? e.expr.slice(0, 500) : '' }
}

export function sanitizeSteps(v: unknown): SequenceStep[] {
  if (!Array.isArray(v)) return []
  return v
    .filter((s) => s && typeof s === 'object' && (s as SequenceStep).request && typeof (s as SequenceStep).request === 'object')
    .map((s: SequenceStep) => ({
      id: typeof s.id === 'string' ? s.id : '',
      name: typeof s.name === 'string' ? s.name.slice(0, 120) : 'Step',
      request: {
        method: typeof s.request.method === 'string' ? s.request.method : 'GET',
        url: typeof s.request.url === 'string' ? s.request.url : '',
        headers: Array.isArray(s.request.headers)
          ? s.request.headers.filter((h): h is [string, string] => Array.isArray(h) && h.length === 2 && typeof h[0] === 'string' && typeof h[1] === 'string')
          : [],
        body: typeof s.request.body === 'string' ? s.request.body : '',
        ...(typeof s.request.bodyBase64 === 'string' ? { bodyBase64: s.request.bodyBase64 } : {}),
        ...(s.request.target && typeof s.request.target === 'object' ? { target: s.request.target } : {}),
        ...(s.request.options && typeof s.request.options === 'object' ? { options: s.request.options } : {})
      },
      extractions: Array.isArray(s.extractions) ? s.extractions.map(sanitizeExtraction).filter((e): e is Extraction => !!e).slice(0, 20) : []
    }))
    .slice(0, MAX_STEPS)
}

/** Variables a sequence references but never defines or extracts before use (a best-effort warning). */
export function unresolvedVars(seq: Pick<Sequence, 'steps'>, defined: Set<string>): string[] {
  const known = new Set(defined)
  const missing = new Set<string>()
  const scan = (text: string) => {
    for (const m of text.matchAll(/\{\{\s*([\w.-]+)\s*\}\}/g)) if (!known.has(m[1])) missing.add(m[1])
  }
  for (const step of seq.steps) {
    scan(step.request.url)
    scan(step.request.method)
    scan(step.request.body)
    for (const [k, v] of step.request.headers) (scan(k), scan(v))
    for (const ex of step.extractions) if (ex.name.trim()) known.add(ex.name.trim())
  }
  return [...missing]
}
