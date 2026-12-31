import type { Header, ReplayAttempt, ReplayRequestSnapshot } from './types'
import { buildCookieHeader } from './http'
import { compareResponses, snapshotToCompareInput } from './diff'

/**
 * Replay As & Auto-Authz: re-send a request with another identity's credentials.
 *
 * An identity's credentials come from two places:
 *  - its cookie jar (the Electron partition), read at send time for the target URL;
 *  - auth headers its own pages sent (Authorization, API keys, CSRF tokens…),
 *    which live in JS memory or localStorage and are invisible to the jar, so
 *    Wirestoat remembers the last value seen per identity and origin.
 *
 * Projects may also configure custom auth header names, explicit cross-origin
 * auth mappings (e.g. app.target.com → api.target.com), and body/query token
 * replacement rules.
 */

const AUTH_HEADERS = new Set([
  'authorization',
  'api-key',
  'apikey',
  'x-api-key',
  'x-api-secret',
  'x-secret-key',
  'x-client-secret',
  'private-token',
  'access-token',
  'auth-token',
  'session-token',
  'ocp-apim-subscription-key',
  'x-auth-token',
  'x-access-token',
  'x-csrf-token',
  'x-xsrf-token',
  'x-csrftoken',
  'csrf-token',
  'x-session-id',
  'x-session-token',
  'x-amz-security-token'
])
/** Custom `x-` headers whose name says they carry a credential. */
const AUTH_X_HEADER = /^x-(.+-)?(auth|token|csrf|xsrf|session|api-?key|secret|jwt)(-.+)?$/

/** Explicit rule to replace or strip a credential carried in query, JSON body, or form body. */
export interface BodyQueryAuthRule {
  id: string
  location: 'query' | 'json' | 'form'
  /** Parameter name, form key, or JSON dot-path (e.g. `auth.token`). */
  key: string
  /** Per-identity replacement values (`sessionId` -> value). Missing/empty strips the field. */
  values: Record<string, string>
}

/** Explicit opt-in mapping to reuse captured auth headers from one origin onto another origin. */
export interface CrossOriginAuthMap {
  id: string
  /** Origin where auth headers were observed, e.g. `https://app.example.com`. */
  fromOrigin: string
  /** Target origin where those headers should also apply, e.g. `https://api.example.com`. */
  toOrigin: string
}

/** Per-project identity credential customization. */
export interface IdentityConfig {
  /** Extra header names (case-insensitive) treated as credentials in addition to defaults. */
  customAuthHeaders: string[]
  /** Explicit origin-to-origin auth header sharing rules. */
  crossOriginMaps: CrossOriginAuthMap[]
  /** Optional query/JSON/form credential substitution rules per identity. */
  bodyQueryRules: BodyQueryAuthRule[]
}

export const DEFAULT_IDENTITY_CONFIG: IdentityConfig = {
  customAuthHeaders: [],
  crossOriginMaps: [],
  bodyQueryRules: []
}

const UNSAFE_JSON_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype'])

function hasUnsafeJsonPath(key: string): boolean {
  return key
    .split('.')
    .map((s) => s.trim())
    .some((s) => UNSAFE_JSON_SEGMENTS.has(s))
}

export function sanitizeIdentityConfig(raw: unknown): IdentityConfig {
  if (!raw || typeof raw !== 'object') return { customAuthHeaders: [], crossOriginMaps: [], bodyQueryRules: [] }
  const r = raw as Record<string, unknown>
  const customAuthHeaders = Array.isArray(r.customAuthHeaders)
    ? [...new Set(r.customAuthHeaders.filter((h): h is string => typeof h === 'string').map((h) => h.trim().toLowerCase()).filter(Boolean))].slice(0, 50)
    : []
  const crossOriginMaps: CrossOriginAuthMap[] = Array.isArray(r.crossOriginMaps)
    ? r.crossOriginMaps
        .filter((m): m is CrossOriginAuthMap => !!m && typeof m === 'object' && typeof (m as CrossOriginAuthMap).fromOrigin === 'string' && typeof (m as CrossOriginAuthMap).toOrigin === 'string')
        .map((m, i) => ({
          id: typeof m.id === 'string' && m.id ? m.id : `map-${i}`,
          fromOrigin: normalizeOrigin(m.fromOrigin),
          toOrigin: normalizeOrigin(m.toOrigin)
        }))
        .filter((m) => m.fromOrigin && m.toOrigin)
        .slice(0, 50)
    : []
  const bodyQueryRules: BodyQueryAuthRule[] = Array.isArray(r.bodyQueryRules)
    ? r.bodyQueryRules
        .filter((b): b is BodyQueryAuthRule => !!b && typeof b === 'object' && typeof (b as BodyQueryAuthRule).key === 'string')
        .map((b, i) => {
          const loc: BodyQueryAuthRule['location'] = b.location === 'json' || b.location === 'form' ? b.location : 'query'
          const values: Record<string, string> = {}
          if (b.values && typeof b.values === 'object') {
            for (const [k, v] of Object.entries(b.values)) {
              if (typeof k === 'string' && typeof v === 'string') values[k] = v
            }
          }
          return {
            id: typeof b.id === 'string' && b.id ? b.id : `bq-${i}`,
            location: loc,
            key: b.key.trim(),
            values
          }
        })
        .filter((b) => b.key.length > 0 && (b.location !== 'json' || !hasUnsafeJsonPath(b.key)))
        .slice(0, 50)
    : []
  return { customAuthHeaders, crossOriginMaps, bodyQueryRules }
}

function normalizeOrigin(input: string): string {
  const s = input.trim().replace(/\/+$/, '')
  if (!s) return ''
  try {
    return new URL(s).origin.toLowerCase()
  } catch {
    return s.toLowerCase()
  }
}

export function isAuthHeader(name: string, customHeaders?: string[]): boolean {
  const n = name.toLowerCase()
  if (AUTH_HEADERS.has(n) || AUTH_X_HEADER.test(n)) return true
  if (customHeaders?.length) {
    for (const c of customHeaders) if (c.trim().toLowerCase() === n) return true
  }
  return false
}

/** Auth headers from a request, deduplicated by name (last wins). */
export function authHeadersOf(headers: Header[], customHeaders?: string[]): Header[] {
  const m = new Map<string, Header>()
  for (const [k, v] of headers) if (isAuthHeader(k, customHeaders) && v) m.set(k.toLowerCase(), [k, v])
  return [...m.values()]
}

/** Auth headers last seen for one identity on one host. */
export interface SeenAuth {
  host: string
  headers: Header[]
  updatedAt: number
}

function stripPort(host: string): string {
  const lower = host.trim().toLowerCase()
  const m = lower.match(/^(\[[^\]]+\]|[^:]+):\d+$/)
  return (m ? m[1] : lower).replace(/\.+$/, '')
}

/** Common multi-label public suffixes (ccTLD second-level zones & major multi-tenant hosting suffixes). */
export const MULTI_LABEL_PUBLIC_SUFFIXES = new Set([
  'co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'me.uk', 'ltd.uk', 'plc.uk', 'net.uk',
  'com.au', 'net.au', 'org.au', 'edu.au', 'gov.au',
  'co.nz', 'net.nz', 'org.nz', 'govt.nz',
  'co.jp', 'ne.jp', 'or.jp', 'go.jp', 'ac.jp',
  'com.br', 'net.br', 'org.br', 'gov.br',
  'com.cn', 'net.cn', 'org.cn', 'gov.cn',
  'com.hk', 'com.sg', 'com.tw', 'com.mx', 'com.ar', 'com.tr', 'com.ua', 'com.pl', 'com.my',
  'co.in', 'net.in', 'org.in', 'gov.in',
  'co.za', 'co.kr', 'co.il', 'co.id', 'co.th',
  'github.io', 'gitlab.io', 'pages.dev', 'workers.dev', 'vercel.app', 'netlify.app',
  'herokuapp.com', 'appspot.com', 'azurewebsites.net', 'cloudfront.net',
  'amazonaws.com', 'googleapis.com', 'firebaseapp.com', 'web.app',
  'fly.dev', 'onrender.com', 'railway.app', 'surge.sh'
])

export function isPublicSuffixDomain(domain: string): boolean {
  const d = domain.replace(/^\.+|\.+$/g, '').toLowerCase()
  if (!d) return true
  if (!d.includes('.')) return true
  return MULTI_LABEL_PUBLIC_SUFFIXES.has(d)
}

/** Registrable domain (eTLD+1) aware of common multi-label public suffixes; IPs and single-label hosts as-is. */
export function siteOf(host: string): string {
  const h = stripPort(host)
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h) || h.startsWith('[') || h.includes(':') || !h.includes('.')) return h
  const labels = h.split('.').filter(Boolean)
  if (labels.length <= 2) return labels.join('.')
  const lastTwo = labels.slice(-2).join('.')
  if (MULTI_LABEL_PUBLIC_SUFFIXES.has(lastTwo) && labels.length >= 3) {
    return labels.slice(-3).join('.')
  }
  return lastTwo
}

/**
 * Credentials are bound to the exact origin, including scheme and port.
 * Legacy host-only records are never selected for an origin URL.
 * When `crossOriginMaps` is provided, an explicit mapping `fromOrigin -> toOrigin`
 * allows falling back to headers captured on `fromOrigin` when `toOrigin` matches `host`.
 */
export function pickSeenHeaders(records: SeenAuth[], host: string, crossOriginMaps?: CrossOriginAuthMap[]): SeenAuth | undefined {
  const target = host.toLowerCase()
  const exact = records.find((r) => r.host.toLowerCase() === target)
  if (exact) return exact
  if (crossOriginMaps?.length) {
    for (const m of crossOriginMaps) {
      if (m.toOrigin.toLowerCase() === target) {
        const mapped = records.find((r) => r.host.toLowerCase() === m.fromOrigin.toLowerCase())
        if (mapped) return mapped
      }
    }
  }
  return undefined
}

export interface Credentials {
  cookies: Array<[string, string]>
  headers: Header[]
}

/** What was changed on the request, by name only (values stay out of the UI summary). */
export interface AppliedAuth {
  removed: string[]
  cookies: string[]
  headers: string[]
}

export interface ApplyCredentialsOptions {
  customAuthHeaders?: string[]
  bodyQueryRules?: BodyQueryAuthRule[]
  sessionId?: string | null
}

function applyJsonDotPath(obj: unknown, parts: string[], value: string | undefined): boolean {
  if (!obj || typeof obj !== 'object' || !parts.length) return false
  for (const part of parts) {
    if (UNSAFE_JSON_SEGMENTS.has(part)) return false
  }
  let cur = obj as Record<string, unknown>
  for (let i = 0; i < parts.length - 1; i++) {
    const seg = parts[i]
    if (!Object.prototype.hasOwnProperty.call(cur, seg)) return false
    const next = cur[seg]
    if (!next || typeof next !== 'object') return false
    cur = next as Record<string, unknown>
  }
  const leaf = parts[parts.length - 1]
  if (!Object.prototype.hasOwnProperty.call(cur, leaf)) return false
  if (value === undefined) delete cur[leaf]
  else cur[leaf] = value
  return true
}

/**
 * Replace browser cookies, recognized (plus project-configured custom) auth headers, URL userinfo,
 * and any explicit body/query credential rules configured for the project.
 */
export function applyCredentials(
  req: ReplayRequestSnapshot,
  creds: Credentials | null,
  opts?: ApplyCredentialsOptions
): { request: ReplayRequestSnapshot; applied: AppliedAuth } {
  const custom = opts?.customAuthHeaders
  const removed = new Set<string>()
  const headers: Header[] = []
  for (const h of req.headers) {
    const n = h[0].toLowerCase()
    if (n === 'cookie' || isAuthHeader(n, custom)) removed.add(h[0])
    else headers.push(h)
  }
  const applied: AppliedAuth = { removed: [...removed], cookies: [], headers: [] }
  if (creds) {
    for (const h of creds.headers) {
      headers.push(h)
      applied.headers.push(h[0])
    }
    if (creds.cookies.length) {
      headers.push(['Cookie', buildCookieHeader(creds.cookies)])
      applied.cookies = creds.cookies.map(([k]) => k)
    }
  }
  let url: URL | null = null
  try {
    url = new URL(req.url)
    url.username = ''
    url.password = ''
  } catch {
    url = null
  }
  let body = req.body
  let bodyModified = false
  let queryModified = false

  if (opts?.bodyQueryRules?.length) {
    const sid = creds && opts.sessionId ? opts.sessionId : null
    for (const rule of opts.bodyQueryRules) {
      const replacement = sid ? rule.values[sid] : undefined
      const effective = replacement !== undefined && replacement !== '' ? replacement : undefined
      if (rule.location === 'query' && url) {
        if (url.searchParams.has(rule.key)) {
          if (effective !== undefined) {
            url.searchParams.set(rule.key, effective)
            applied.headers.push(`query:${rule.key}`)
          } else {
            url.searchParams.delete(rule.key)
            applied.removed.push(`query:${rule.key}`)
          }
          queryModified = true
        }
      } else if (rule.location === 'form' && body) {
        const params = new URLSearchParams(body)
        if (params.has(rule.key)) {
          if (effective !== undefined) {
            params.set(rule.key, effective)
            applied.headers.push(`form:${rule.key}`)
          } else {
            params.delete(rule.key)
            applied.removed.push(`form:${rule.key}`)
          }
          body = params.toString()
          bodyModified = true
        }
      } else if (rule.location === 'json' && body) {
        try {
          const parsed = JSON.parse(body)
          if (applyJsonDotPath(parsed, rule.key.split('.').filter(Boolean), effective)) {
            body = JSON.stringify(parsed)
            bodyModified = true
            if (effective !== undefined) applied.headers.push(`json:${rule.key}`)
            else applied.removed.push(`json:${rule.key}`)
          }
        } catch {
          /* body is not JSON */
        }
      }
    }
  }

  let finalHeaders = headers
  if (bodyModified) {
    const byteLen = String(new TextEncoder().encode(body).byteLength)
    finalHeaders = headers.map(([k, v]): Header => (k.toLowerCase() === 'content-length' ? [k, byteLen] : [k, v]))
  }

  return {
    request: {
      ...req,
      url: url ? url.href : req.url,
      headers: finalHeaders,
      body,
      ...(bodyModified ? { bodyBase64: undefined } : {}),
      ...(queryModified ? { rawPath: undefined } : {})
    },
    applied
  }
}

export function describeAuth(a: Pick<AppliedAuth, 'cookies' | 'headers'>): string {
  const parts: string[] = []
  if (a.cookies.length) parts.push(`${a.cookies.length} cookie${a.cookies.length === 1 ? '' : 's'}`)
  parts.push(...a.headers)
  return parts.length ? parts.join(' · ') : 'no credentials'
}

// ---- identity matrix ------------------------------------------------------

export type Verdict = 'baseline' | 'same' | 'different' | 'error' | 'inconclusive'

export interface IdentityRow {
  attempt: ReplayAttempt
  verdict: Verdict
  /** Number of changed JSON paths / text lines vs the baseline body. */
  changes: number
  statusChanged: boolean
}

/**
 * Compare every attempt of a Replay As run with the first one (the baseline).
 * Headers are ignored for the verdict: Date, request ids and cookies differ on
 * every response and would hide what matters — status and body.
 */
export function identityMatrix(attempts: ReplayAttempt[]): IdentityRow[] {
  const base = attempts[0]
  return attempts.map((attempt, i): IdentityRow => {
    if (!attempt.response) return { attempt, verdict: 'error', changes: 0, statusChanged: false }
    if (i === 0 || !base?.response) return { attempt, verdict: 'baseline', changes: 0, statusChanged: false }
    const r = compareResponses(snapshotToCompareInput(base.response, base.durationMs), snapshotToCompareInput(attempt.response, attempt.durationMs))
    const changes = r.body.kind === 'json' ? r.body.changes.length : r.body.kind === 'text' ? r.body.lines.filter((l) => l.type !== 'equal').length : 0
    if (r.body.kind === 'unavailable') {
      const provenDifferent = r.status.changed || (base.response.bodyHash && attempt.response.bodyHash && base.response.bodyHash !== attempt.response.bodyHash)
      return { attempt, verdict: provenDifferent ? 'different' : 'inconclusive', changes, statusChanged: r.status.changed }
    }
    const different = r.status.changed || r.body.kind !== 'identical'
    return { attempt, verdict: different ? 'different' : 'same', changes, statusChanged: r.status.changed }
  })
}
