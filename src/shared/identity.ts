import type { Header, ReplayAttempt, ReplayRequestSnapshot } from './types'
import { buildCookieHeader } from './http'
import { compareResponses, snapshotToCompareInput } from './diff'

/**
 * Replay As: re-send a request with another identity's credentials.
 *
 * An identity's credentials come from two places:
 *  - its cookie jar (the Electron partition), read at send time for the target URL;
 *  - auth headers its own pages sent (Authorization, API keys, CSRF tokens…),
 *    which live in JS memory or localStorage and are invisible to the jar, so
 *    Tracebit remembers the last value seen per identity and host.
 */

const AUTH_HEADERS = new Set([
  'authorization',
  'proxy-authorization',
  'api-key',
  'apikey',
  'x-api-key',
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
const AUTH_X_HEADER = /^x-(.+-)?(auth|token|csrf|xsrf|session|api-?key|jwt)(-.+)?$/

export function isAuthHeader(name: string): boolean {
  const n = name.toLowerCase()
  return AUTH_HEADERS.has(n) || AUTH_X_HEADER.test(n)
}

/** Auth headers from a request, deduplicated by name (last wins). */
export function authHeadersOf(headers: Header[]): Header[] {
  const m = new Map<string, Header>()
  for (const [k, v] of headers) if (isAuthHeader(k) && v) m.set(k.toLowerCase(), [k, v])
  return [...m.values()]
}

/** Auth headers last seen for one identity on one host. */
export interface SeenAuth {
  host: string
  headers: Header[]
  updatedAt: number
}

function stripPort(host: string): string {
  return host.replace(/:\d+$/, '').toLowerCase()
}

/** Rough registrable domain: last two labels (IPs and single-label hosts as-is). */
export function siteOf(host: string): string {
  const h = stripPort(host)
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h) || h.startsWith('[') || !h.includes('.')) return h
  return h.split('.').slice(-2).join('.')
}

/**
 * Credentials are bound to the exact origin, including scheme and port.
 * Legacy host-only records are never selected for an origin URL.
 */
export function pickSeenHeaders(records: SeenAuth[], host: string): SeenAuth | undefined {
  return records.find((r) => r.host.toLowerCase() === host.toLowerCase())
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

/**
 * Replace browser cookies, recognized auth headers and URL userinfo.
 * Body/query credential fields require explicit editing by the tester.
 */
export function applyCredentials(req: ReplayRequestSnapshot, creds: Credentials | null): { request: ReplayRequestSnapshot; applied: AppliedAuth } {
  const removed = new Set<string>()
  const headers: Header[] = []
  for (const h of req.headers) {
    const n = h[0].toLowerCase()
    if (n === 'cookie' || isAuthHeader(n)) removed.add(h[0])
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
  const url = new URL(req.url)
  url.username = ''
  url.password = ''
  return { request: { ...req, url: url.href, headers }, applied }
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
