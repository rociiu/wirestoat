import type { ReplayRequestSnapshot, ReplayResponseSnapshot, RequestTarget, TransportOptions, Extraction, SequenceStep, Sequence } from './types'
import { buildCookieHeader, parseCookieHeader, setHeader } from './http'
import { isPublicSuffixDomain } from './identity'
import { varsIn } from './env'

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

/** Extract a named cookie value from `Set-Cookie` response headers (last matching header wins per RFC 6265). */
export function extractSetCookie(response: ReplayResponseSnapshot, name: string): string | null {
  const target = name.trim()
  if (!target) return null
  let found: string | null = null
  for (const [k, v] of response.headers) {
    if (k.toLowerCase() !== 'set-cookie') continue
    const first = v.split(';')[0]?.trim() ?? ''
    const eq = first.indexOf('=')
    if (eq <= 0) continue
    if (first.slice(0, eq).trim() === target) found = first.slice(eq + 1).trim()
  }
  return found
}

/** Simple per-run cookie jar keyed by `host` (host-only) or `.domain` (subdomain-scoped) -> `cookieName -> value`. */
export type SequenceCookieJar = Map<string, Map<string, string>>

interface JarCookie {
  name: string
  value: string
  domainKey: string
  path: string
  secure: boolean
  order: number
}

const jarMeta = new WeakMap<SequenceCookieJar, Map<string, JarCookie>>()
let cookieOrderSeq = 0

function defaultCookiePath(pathname: string): string {
  if (!pathname || !pathname.startsWith('/')) return '/'
  const lastSlash = pathname.lastIndexOf('/')
  if (lastSlash <= 0) return '/'
  return pathname.slice(0, lastSlash)
}

function cookiePathMatches(reqPath: string, cookiePath: string): boolean {
  if (reqPath === cookiePath) return true
  if (cookiePath.endsWith('/')) return reqPath.startsWith(cookiePath)
  return reqPath.startsWith(`${cookiePath}/`)
}

function isIpLiteral(host: string): boolean {
  return /^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(':')
}

/** Record any `Set-Cookie` headers from `response` into `jar` for the request's host (RFC 6265 Path/Secure/Domain). */
export function collectSetCookies(response: ReplayResponseSnapshot, requestUrl: string, jar: SequenceCookieJar): void {
  let parsed: URL
  try {
    parsed = new URL(requestUrl)
  } catch {
    return
  }
  const host = parsed.hostname.toLowerCase().replace(/\.+$/, '')
  let meta = jarMeta.get(jar)
  if (!meta) {
    meta = new Map()
    jarMeta.set(jar, meta)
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
    let path = defaultCookiePath(parsed.pathname)
    let secure = false
    let expired = false
    let rejectedDomain = false
    for (const attr of parts.slice(1)) {
      const aEq = attr.indexOf('=')
      const lower = (aEq === -1 ? attr : attr.slice(0, aEq)).trim().toLowerCase()
      const av = (aEq === -1 ? '' : attr.slice(aEq + 1)).trim()
      if (lower === 'domain' && av) {
        const d = av.replace(/^\.+|\.+$/g, '').toLowerCase()
        const validHost = !isIpLiteral(host) && !isPublicSuffixDomain(d)
        if (d && validHost && (host === d || host.endsWith(`.${d}`))) bucketKey = `.${d}`
        else if (d && d === host) bucketKey = host
        else rejectedDomain = true
      } else if (lower === 'path' && av) {
        path = av.startsWith('/') ? av : defaultCookiePath(parsed.pathname)
      } else if (lower === 'secure') {
        secure = true
      } else if (lower === 'max-age' && av !== '') {
        const secs = Number(av)
        if (Number.isFinite(secs) && secs <= 0) expired = true
      } else if (lower === 'expires' && av) {
        const ts = Date.parse(av)
        if (!Number.isNaN(ts) && ts <= Date.now()) expired = true
      }
    }
    if (rejectedDomain) continue
    const metaKey = `${bucketKey}\0${path}\0${cname}`
    let bucket = jar.get(bucketKey)
    if (expired) {
      meta.delete(metaKey)
      if (bucket) {
        const stillHas = [...meta.values()].some((c) => c.domainKey === bucketKey && c.name === cname)
        if (!stillHas) bucket.delete(cname)
      }
    } else {
      meta.set(metaKey, { name: cname, value: cval, domainKey: bucketKey, path, secure, order: ++cookieOrderSeq })
      if (!bucket) jar.set(bucketKey, (bucket = new Map()))
      bucket.set(cname, cval)
    }
  }
}

/** Merge matching jar cookies into a step's request headers (RFC 6265 specificity; step-explicit cookies override jar values). */
export function applyCookieJar(req: ReplayRequestSnapshot, jar: SequenceCookieJar): ReplayRequestSnapshot {
  let parsed: URL
  try {
    parsed = new URL(req.url)
  } catch {
    return req
  }
  const host = parsed.hostname.toLowerCase().replace(/\.+$/, '')
  const reqPath = parsed.pathname || '/'
  const isSecureReq = parsed.protocol === 'https:' || parsed.protocol === 'wss:'
  const merged = new Map<string, string>()

  const meta = jarMeta.get(jar)
  if (meta) {
    const matched: JarCookie[] = []
    for (const c of meta.values()) {
      if (c.secure && !isSecureReq) continue
      const domainMatches = c.domainKey.startsWith('.')
        ? host === c.domainKey.slice(1) || host.endsWith(c.domainKey)
        : host === c.domainKey
      if (!domainMatches) continue
      if (!cookiePathMatches(reqPath, c.path)) continue
      matched.push(c)
    }
    // Least-specific first so most-specific (host-only, longer domain, longer path, newer) wins on duplicate names.
    matched.sort((a, b) => {
      const aHostOnly = a.domainKey.startsWith('.') ? 0 : 1
      const bHostOnly = b.domainKey.startsWith('.') ? 0 : 1
      if (aHostOnly !== bHostOnly) return aHostOnly - bHostOnly
      if (a.domainKey.length !== b.domainKey.length) return a.domainKey.length - b.domainKey.length
      if (a.path.length !== b.path.length) return a.path.length - b.path.length
      return a.order - b.order
    })
    for (const c of matched) merged.set(c.name, c.value)
  } else {
    const keys = [...jar.keys()].sort((a, b) => {
      const aHostOnly = a.startsWith('.') ? 0 : 1
      const bHostOnly = b.startsWith('.') ? 0 : 1
      if (aHostOnly !== bHostOnly) return aHostOnly - bHostOnly
      return a.length - b.length
    })
    for (const key of keys) {
      const matches = key.startsWith('.') ? host === key.slice(1) || host.endsWith(key) : host === key
      if (!matches) continue
      for (const [k, v] of jar.get(key)!) merged.set(k, v)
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

const FORBIDDEN_JSON_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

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
    if (FORBIDDEN_JSON_KEYS.has(key) || !Object.hasOwn(cur, key)) return null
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
    const key = ex.name.trim()
    if (!key || FORBIDDEN_JSON_KEYS.has(key)) continue
    const v = extractValue(ex, response)
    if (v !== null) out[key] = v
  }
  return out
}

function sanitizeStepTarget(raw: unknown): RequestTarget | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const t = raw as Record<string, unknown>
  if ((t.protocol !== 'http:' && t.protocol !== 'https:') || typeof t.host !== 'string' || !t.host.trim()) return undefined
  const port = typeof t.port === 'number' && Number.isInteger(t.port) && t.port >= 1 && t.port <= 65535 ? t.port : undefined
  return { protocol: t.protocol, host: t.host.trim().slice(0, 255), ...(port !== undefined ? { port } : {}) }
}

function sanitizeStepOptions(raw: unknown): TransportOptions | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const o = raw as Record<string, unknown>
  const out: TransportOptions = {}
  if (typeof o.ignoreTlsErrors === 'boolean') out.ignoreTlsErrors = o.ignoreTlsErrors
  if (typeof o.followRedirects === 'boolean') out.followRedirects = o.followRedirects
  if (typeof o.maxRedirects === 'number' && Number.isInteger(o.maxRedirects) && o.maxRedirects >= 0 && o.maxRedirects <= 20) out.maxRedirects = o.maxRedirects
  if (typeof o.http2 === 'boolean') out.http2 = o.http2
  if (typeof o.timeoutMs === 'number' && Number.isFinite(o.timeoutMs) && o.timeoutMs > 0) out.timeoutMs = Math.min(300_000, Math.round(o.timeoutMs))
  if (typeof o.rawWire === 'boolean') out.rawWire = o.rawWire
  return Object.keys(out).length ? out : undefined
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
    .map((s: SequenceStep) => {
      const target = sanitizeStepTarget(s.request.target)
      const options = sanitizeStepOptions(s.request.options)
      return {
        id: typeof s.id === 'string' ? s.id : '',
        name: typeof s.name === 'string' ? s.name.slice(0, 120) : 'Step',
        request: {
          method: typeof s.request.method === 'string' ? s.request.method : 'GET',
          url: typeof s.request.url === 'string' ? s.request.url : '',
          ...(typeof s.request.rawPath === 'string' ? { rawPath: s.request.rawPath } : {}),
          headers: Array.isArray(s.request.headers)
            ? s.request.headers.filter((h): h is [string, string] => Array.isArray(h) && h.length === 2 && typeof h[0] === 'string' && typeof h[1] === 'string')
            : [],
          body: typeof s.request.body === 'string' ? s.request.body : '',
          ...(typeof s.request.bodyBase64 === 'string' ? { bodyBase64: s.request.bodyBase64 } : {}),
          ...(target ? { target } : {}),
          ...(options ? { options } : {})
        },
        extractions: Array.isArray(s.extractions) ? s.extractions.map(sanitizeExtraction).filter((e): e is Extraction => !!e).slice(0, 20) : []
      }
    })
    .slice(0, MAX_STEPS)
}

/** Variables a sequence references but never defines or extracts before use (a best-effort warning). */
export function unresolvedVars(seq: Pick<Sequence, 'steps'>, defined: Set<string>): string[] {
  const known = new Set(defined)
  const missing = new Set<string>()
  const scan = (text: string | undefined) => {
    if (!text) return
    for (const name of varsIn(text)) if (!known.has(name)) missing.add(name)
  }
  for (const step of seq.steps) {
    scan(step.request.url)
    scan(step.request.rawPath)
    scan(step.request.target?.host)
    scan(step.request.method)
    scan(step.request.body)
    for (const [k, v] of step.request.headers) (scan(k), scan(v))
    for (const ex of step.extractions) if (ex.name.trim()) known.add(ex.name.trim())
  }
  return [...missing]
}
