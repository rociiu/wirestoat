import type { Header, NetworkRequest, ReplayRequestSnapshot, ReplayResponseSnapshot, ResourceType } from './types'
import { graphqlOperation } from './endpoints'
import { compileSafeRegex } from './safeRegex'

/** Verdict for one test identity against the baseline browsing response. */
export type AuthzVerdict = 'bypassed' | 'enforced' | 'inconclusive' | 'error'

/** Rules used to decide whether access control was enforced or bypassed. */
export interface EnforcementDetector {
  /** HTTP status codes that signal enforcement when different from the baseline status. */
  enforcedStatuses: number[]
  /** Optional regex on response body signaling enforcement (e.g. `unauthorized|forbidden|sign in`). */
  enforcedBodyRegex: string
  /** Optional regex on response body signaling a bypass (e.g. sensitive field or success indicator). */
  bypassBodyRegex: string
  /** Same-status responses whose size differs by <= this % are treated as likely bypassed. */
  lengthTolerancePct: number
}

export interface AuthzConfig {
  /** Master on/off switch for live background Auto-Authz. */
  enabled: boolean
  /** Only replay traffic originating from this browsing session (`null` = any session not in `testTargets`). */
  baselineSessionId: string | null
  /** Identities to replay each matching request as (`null` = No credentials). */
  testTargets: Array<string | null>
  /** Require requests to match project scope (active background testing always requires scope when configured). */
  onlyInScope: boolean
  /** Resource types eligible for automatic testing. */
  includeTypes: ResourceType[]
  /** Substrings in path+query to skip (e.g. logout, token refresh). */
  excludePathPatterns: string[]
  /** Skip re-testing identical `METHOD origin+pathname` already tested since last clear. */
  deduplicate: boolean
  detector: EnforcementDetector
}

export interface AuthzCell {
  /** `null` = No credentials. */
  targetId: string | null
  targetName: string
  targetColor: string
  status?: number
  size?: number
  durationMs: number
  verdict: AuthzVerdict
  reason: string
  error?: string
  request: ReplayRequestSnapshot
  response?: ReplayResponseSnapshot
}

export interface AuthzEntry {
  id: string
  sourceRequestId: string
  timestamp: number
  method: string
  url: string
  host: string
  path: string
  baselineSessionId: string
  baselineSessionName: string
  baselineStatus: number
  baselineSize: number
  baselineRequest: ReplayRequestSnapshot
  baselineResponse?: ReplayResponseSnapshot
  cells: AuthzCell[]
  overall: AuthzVerdict
}

export interface AuthzState {
  config: AuthzConfig
  entries: AuthzEntry[]
  /** Number of background authorization checks currently in flight. */
  activeCount: number
}

export const DEFAULT_AUTHZ_DETECTOR: EnforcementDetector = {
  enforcedStatuses: [401, 403, 404, 302, 303, 307],
  enforcedBodyRegex: '',
  bypassBodyRegex: '',
  lengthTolerancePct: 10
}

export const DEFAULT_AUTHZ_CONFIG: AuthzConfig = {
  enabled: false,
  baselineSessionId: null,
  testTargets: [null],
  onlyInScope: true,
  includeTypes: ['Document', 'XHR', 'Fetch', 'Other'],
  excludePathPatterns: ['/logout', '/signout', '/sign-out', '/auth/refresh'],
  deduplicate: true,
  detector: { ...DEFAULT_AUTHZ_DETECTOR }
}

const ALL_RESOURCE_TYPES = new Set<ResourceType>([
  'Document', 'Stylesheet', 'Image', 'Media', 'Font', 'Script', 'TextTrack',
  'XHR', 'Fetch', 'Prefetch', 'EventSource', 'WebSocket', 'Manifest',
  'SignedExchange', 'Ping', 'CSPViolationReport', 'Preflight', 'Other'
])

export function sanitizeAuthzConfig(raw: unknown): AuthzConfig {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_AUTHZ_CONFIG, testTargets: [...DEFAULT_AUTHZ_CONFIG.testTargets], includeTypes: [...DEFAULT_AUTHZ_CONFIG.includeTypes], excludePathPatterns: [...DEFAULT_AUTHZ_CONFIG.excludePathPatterns], detector: { ...DEFAULT_AUTHZ_DETECTOR, enforcedStatuses: [...DEFAULT_AUTHZ_DETECTOR.enforcedStatuses] } }
  }
  const r = raw as Record<string, unknown>
  const targetsRaw = Array.isArray(r.testTargets) ? r.testTargets : DEFAULT_AUTHZ_CONFIG.testTargets
  const seen = new Set<string | null>()
  const testTargets: Array<string | null> = []
  for (const t of targetsRaw) {
    const val = typeof t === 'string' && t.trim() ? t : t === null ? null : undefined
    if (val !== undefined && !seen.has(val)) {
      seen.add(val)
      testTargets.push(val)
    }
  }
  const includeTypes = Array.isArray(r.includeTypes)
    ? r.includeTypes.filter((t): t is ResourceType => typeof t === 'string' && ALL_RESOURCE_TYPES.has(t as ResourceType))
    : [...DEFAULT_AUTHZ_CONFIG.includeTypes]
  const excludePathPatterns = Array.isArray(r.excludePathPatterns)
    ? r.excludePathPatterns.filter((p): p is string => typeof p === 'string').map((p) => p.trim()).filter(Boolean).slice(0, 50)
    : [...DEFAULT_AUTHZ_CONFIG.excludePathPatterns]

  const det = (r.detector && typeof r.detector === 'object' ? r.detector : {}) as Record<string, unknown>
  const enforcedStatuses = Array.isArray(det.enforcedStatuses)
    ? [...new Set(det.enforcedStatuses.map((n) => Number(n)).filter((n) => Number.isInteger(n) && n >= 100 && n <= 599))]
    : [...DEFAULT_AUTHZ_DETECTOR.enforcedStatuses]
  const tol = Number(det.lengthTolerancePct)

  return {
    enabled: r.enabled === true,
    baselineSessionId: typeof r.baselineSessionId === 'string' && r.baselineSessionId ? r.baselineSessionId : null,
    testTargets: testTargets.length ? testTargets : [null],
    onlyInScope: r.onlyInScope !== false,
    includeTypes: includeTypes.length ? includeTypes : [...DEFAULT_AUTHZ_CONFIG.includeTypes],
    excludePathPatterns,
    deduplicate: r.deduplicate !== false,
    detector: {
      enforcedStatuses,
      enforcedBodyRegex: typeof det.enforcedBodyRegex === 'string' ? det.enforcedBodyRegex.slice(0, 300) : '',
      bypassBodyRegex: typeof det.bypassBodyRegex === 'string' ? det.bypassBodyRegex.slice(0, 300) : '',
      lengthTolerancePct: Number.isFinite(tol) ? Math.max(0, Math.min(100, Math.round(tol))) : DEFAULT_AUTHZ_DETECTOR.lengthTolerancePct
    }
  }
}

const RPC_QUERY_KEYS = new Set(['action', 'op', 'operation', 'operationname', 'cmd', 'method', 'func', 'route', 'handler', 'task'])

function shortHash(text: string): string {
  let h = 2166136261
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 1677619)
  }
  return (h >>> 0).toString(16)
}

/**
 * Canonical deduplication key: `METHOD origin+pathname`, augmented with GraphQL operation
 * name/hash or RPC action query parameters so GraphQL & action-routed APIs are not collapsed.
 */
export function authzDedupKey(method: string, url: string, postData?: string): string {
  const m = method.toUpperCase()
  let base: string
  let parsed: URL | null = null
  try {
    parsed = new URL(url)
    base = `${m} ${parsed.origin}${parsed.pathname}`
  } catch {
    base = `${m} ${url}`
  }

  // Distinguish GraphQL operations (including JSON batch arrays) sharing a single /graphql endpoint.
  if (postData && postData.trimStart().startsWith('[')) {
    try {
      const arr = JSON.parse(postData)
      if (Array.isArray(arr) && arr.length && arr.every((x) => x && typeof x === 'object' && typeof (x as { query?: unknown }).query === 'string')) {
        const ops = arr
          .map((item) => {
            const op = graphqlOperation(JSON.stringify(item))
            return op ? (op.name !== '(anonymous)' ? `${op.type}:${op.name}` : `${op.type}:anon:${shortHash(String((item as { query: string }).query).replace(/\s+/g, ' ').trim())}`) : 'op'
          })
          .slice(0, 10)
        return `${base} [gql-batch:${ops.join(',')}]`
      }
    } catch {
      /* not JSON array */
    }
  }
  const gql =
    graphqlOperation(postData) ??
    (parsed && /graphql/i.test(parsed.pathname) && parsed.searchParams.get('query')
      ? graphqlOperation(
          JSON.stringify({
            query: parsed.searchParams.get('query'),
            operationName: parsed.searchParams.get('operationName') ?? undefined
          })
        )
      : null)
  if (gql) {
    if (gql.name !== '(anonymous)') return `${base} [gql:${gql.type}:${gql.name}]`
    const normalized = (postData ?? parsed?.searchParams.get('query') ?? '').replace(/\s+/g, ' ').trim()
    return `${base} [gql:${gql.type}:anon:${shortHash(normalized)}]`
  }

  // Distinguish JSON-RPC / JSON action bodies (e.g. {"jsonrpc":"2.0","method":"admin.deleteUser"}).
  if (postData && postData.trimStart().startsWith('{')) {
    try {
      const obj = JSON.parse(postData) as Record<string, unknown>
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        for (const key of ['method', 'action', 'operation', 'op', 'cmd']) {
          if (typeof obj[key] === 'string' && obj[key]) {
            return `${base} [rpc:${key}=${String(obj[key]).slice(0, 80)}]`
          }
        }
      }
    } catch {
      /* not JSON */
    }
  }

  // Distinguish form-urlencoded RPC/action bodies (e.g. action=deleteUser&id=1).
  if (postData && !postData.trimStart().startsWith('{') && !postData.trimStart().startsWith('[') && postData.includes('=')) {
    try {
      const formParams = new URLSearchParams(postData)
      const formRpc: string[] = []
      for (const [k, v] of formParams.entries()) {
        if (RPC_QUERY_KEYS.has(k.toLowerCase()) && v) formRpc.push(`${k.toLowerCase()}=${v.slice(0, 80)}`)
      }
      if (formRpc.length) {
        formRpc.sort()
        return `${base} [form:${formRpc.join('&')}]`
      }
    } catch {
      /* ignore */
    }
  }

  // Distinguish RPC/action-routed endpoints (?action=deleteUser vs ?action=listUsers).
  if (parsed && parsed.search) {
    const rpcParts: string[] = []
    for (const [k, v] of parsed.searchParams.entries()) {
      if (RPC_QUERY_KEYS.has(k.toLowerCase()) && v) rpcParts.push(`${k.toLowerCase()}=${v}`)
    }
    if (rpcParts.length) {
      rpcParts.sort()
      return `${base}?${rpcParts.join('&')}`
    }
  }

  return base
}

/** Decide whether a finished browser request should be automatically tested by Auto-Authz. */
export function shouldAutoTestRequest(
  req: Pick<NetworkRequest, 'method' | 'url' | 'path' | 'query' | 'sessionId' | 'resourceType' | 'inScope' | 'finished' | 'failed' | 'response'>,
  config: AuthzConfig,
  opts: { scoped: boolean }
): boolean {
  if (!config.enabled) return false
  if (!req.finished || req.failed || !req.response) return false
  if (!/^https?:\/\//i.test(req.url)) return false
  if (req.method.toUpperCase() === 'OPTIONS') return false
  // Active background testing always requires a configured scope and in-scope match.
  if (!opts.scoped || !req.inScope) return false
  if (!config.includeTypes.includes(req.resourceType)) return false
  if (config.baselineSessionId) {
    if (req.sessionId !== config.baselineSessionId) return false
  } else if (config.testTargets.includes(req.sessionId)) {
    // Avoid infinite loops / self-testing when browsing with one of the target identities.
    return false
  }
  const pathAndQuery = `${req.path}${req.query ? `?${req.query}` : ''}`.toLowerCase()
  for (const pat of config.excludePathPatterns) {
    if (pat && pathAndQuery.includes(pat.toLowerCase())) return false
  }
  // Test 2xx (including 204 No Content for DELETE/PUT) and 3xx; skip baseline 4xx/5xx error noise.
  if (req.response.status >= 400) return false
  return true
}

function safeRegex(pattern: string): RegExp | null {
  if (!pattern.trim()) return null
  return compileSafeRegex(pattern, 'i')
}

function headerLocation(headers?: Header[]): string | undefined {
  if (!headers) return undefined
  for (const [k, v] of headers) {
    if (k.toLowerCase() === 'location') return v.trim()
  }
  return undefined
}

function deepJsonEqual(a: unknown, b: unknown, depth = 0): boolean {
  if (a === b) return true
  if (depth > 32 || a == null || b == null || typeof a !== typeof b) return false
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) if (!deepJsonEqual(a[i], b[i], depth + 1)) return false
    return true
  }
  if (typeof a === 'object' && !Array.isArray(b)) {
    const ka = Object.keys(a as Record<string, unknown>)
    const kb = Object.keys(b as Record<string, unknown>)
    if (ka.length !== kb.length) return false
    for (const k of ka) {
      if (!Object.prototype.hasOwnProperty.call(b, k)) return false
      if (!deepJsonEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], depth + 1)) return false
    }
    return true
  }
  return false
}

function sameJsonTopShape(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) !== Array.isArray(b)) return false
  if (a && b && typeof a === 'object' && !Array.isArray(a)) {
    const ka = Object.keys(a as Record<string, unknown>)
    const kb = Object.keys(b as Record<string, unknown>)
    if (ka.length === 0 && kb.length === 0) return true
    const setB = new Set(kb)
    let shared = 0
    for (const k of ka) if (setB.has(k)) shared++
    const union = ka.length + kb.length - shared
    return union > 0 && shared / union >= 0.5
  }
  return typeof a === typeof b
}

function compareBodyLight(baseBody: string, testBody: string, mime?: string): 'identical' | 'similar' | 'different' {
  if (baseBody === testBody) return 'identical'
  const trimBase = baseBody.trim()
  const trimTest = testBody.trim()
  if (trimBase === trimTest) return 'identical'
  const looksJson =
    !!(mime && /json/i.test(mime)) ||
    ((trimBase.startsWith('{') || trimBase.startsWith('[')) && (trimTest.startsWith('{') || trimTest.startsWith('[')))
  if (looksJson) {
    try {
      const pa = JSON.parse(trimBase)
      const pb = JSON.parse(trimTest)
      if (deepJsonEqual(pa, pb)) return 'identical'
      return sameJsonTopShape(pa, pb) ? 'similar' : 'different'
    } catch {
      return 'different'
    }
  }
  // Lightweight token Jaccard similarity on capped slices to reject unrelated equal-length text bodies
  const tok = (s: string) => new Set(s.slice(0, 16_384).split(/[\s<>"'=,:;{}()[\]]+/).filter((t) => t.length >= 2).slice(0, 400))
  const ta = tok(trimBase)
  const tb = tok(trimTest)
  if (!ta.size && !tb.size) return 'identical'
  if (!ta.size || !tb.size) return 'different'
  let shared = 0
  for (const t of ta) if (tb.has(t)) shared++
  const union = ta.size + tb.size - shared
  return union > 0 && shared / union >= 0.4 ? 'similar' : 'different'
}

const LOGIN_REDIRECT_RE = /(?:login|signin|sign-in|auth|sso|oauth|unauthorized|forbidden|denied|session[_-]?expired)/i

/**
 * Evaluate one Auto-Authz test response against the baseline browsing response.
 */
export function evaluateAuthzCell(
  baseline: { status: number; headers?: Header[]; body?: string; size: number; mimeType?: string; truncated?: boolean },
  test: { response?: ReplayResponseSnapshot; error?: string },
  detector: EnforcementDetector
): { verdict: AuthzVerdict; reason: string } {
  if (test.error || !test.response) {
    return { verdict: 'error', reason: test.error ?? 'No response' }
  }
  const res = test.response
  const enfRe = safeRegex(detector.enforcedBodyRegex)
  const bypRe = safeRegex(detector.bypassBodyRegex)

  // 1. Explicit enforcement status code (when baseline didn't also return it).
  if (detector.enforcedStatuses.includes(res.status) && res.status !== baseline.status) {
    return { verdict: 'enforced', reason: `Enforced (${res.status})` }
  }

  // 2. Explicit enforcement body regex (only when baseline body is known not to match it).
  if (enfRe && !res.bodyBase64 && enfRe.test(res.body)) {
    if (baseline.body !== undefined) {
      if (!enfRe.test(baseline.body)) return { verdict: 'enforced', reason: `Matched enforcement regex` }
    } else {
      return { verdict: 'inconclusive', reason: `Matched enforcement regex (baseline body uncached)` }
    }
  }

  // 3. Explicit bypass body regex.
  if (bypRe && !res.bodyBase64 && bypRe.test(res.body)) {
    return { verdict: 'bypassed', reason: `Matched bypass regex (${res.status})` }
  }

  // 4. Status changed to a 3xx/4xx code -> enforced; 5xx or 2xx change -> inconclusive.
  if (res.status !== baseline.status) {
    if (res.status >= 300 && res.status < 500) return { verdict: 'enforced', reason: `Status changed ${baseline.status} → ${res.status}` }
    return { verdict: 'inconclusive', reason: `Status changed ${baseline.status} → ${res.status}` }
  }

  // 5. Same 3xx status: compare Location headers before treating identical status/empty body as a bypass.
  if (res.status >= 300 && res.status < 400) {
    const baseLoc = headerLocation(baseline.headers)
    const testLoc = headerLocation(res.headers)
    if (baseLoc !== undefined && testLoc !== undefined) {
      if (baseLoc === testLoc) {
        return { verdict: 'bypassed', reason: `Same redirect (${res.status} → ${testLoc.slice(0, 60)})` }
      }
      if (LOGIN_REDIRECT_RE.test(testLoc) && !LOGIN_REDIRECT_RE.test(baseLoc)) {
        return { verdict: 'enforced', reason: `Redirected to auth (${testLoc.slice(0, 60)})` }
      }
      return { verdict: 'inconclusive', reason: `Redirect target differs (${baseLoc.slice(0, 40)} → ${testLoc.slice(0, 40)})` }
    }
    if (testLoc !== undefined && LOGIN_REDIRECT_RE.test(testLoc)) {
      return { verdict: 'enforced', reason: `Redirected to auth (${testLoc.slice(0, 60)})` }
    }
  }

  // 6. Same status code — lightweight body comparison when baseline & test text are available.
  let bodyComparison: 'identical' | 'similar' | 'different' | null = null
  if (baseline.body !== undefined && !baseline.truncated && !res.truncated) {
    bodyComparison = compareBodyLight(baseline.body, res.body, baseline.mimeType ?? res.mimeType)
    if (bodyComparison === 'identical') {
      return { verdict: 'bypassed', reason: `Identical response (${res.status})` }
    }
    if (bodyComparison === 'different') {
      return { verdict: 'inconclusive', reason: `Same status (${res.status}), body content differs` }
    }
  }

  // 7. Compare body size against tolerance.
  const baseSize = Math.max(0, baseline.size)
  const testSize = Math.max(0, res.size)
  if (baseSize > 0) {
    const deltaPct = Math.round((Math.abs(testSize - baseSize) / baseSize) * 100)
    if (baseline.body !== undefined && deltaPct <= detector.lengthTolerancePct) {
      return { verdict: 'bypassed', reason: `Same status (${res.status}), size within ${deltaPct}%` }
    }
    if (baseline.body === undefined && deltaPct <= detector.lengthTolerancePct) {
      return { verdict: 'inconclusive', reason: `Same status (${res.status}), similar size (${deltaPct}%, baseline body uncached)` }
    }
    return { verdict: 'inconclusive', reason: `Same status (${res.status}), body differs (${deltaPct}% size delta)` }
  }

  if (testSize === 0) return { verdict: 'bypassed', reason: `Same status (${res.status}), empty body` }
  return { verdict: 'inconclusive', reason: `Same status (${res.status}), body size ${testSize}B` }
}

const VERDICT_RANK: Record<AuthzVerdict, number> = {
  bypassed: 3,
  inconclusive: 2,
  error: 1,
  enforced: 0
}

/** Overall row verdict: worst cell wins (`bypassed` > `inconclusive` > `error` > `enforced`). */
export function summarizeAuthzVerdict(cells: Array<Pick<AuthzCell, 'verdict'>>): AuthzVerdict {
  if (!cells.length) return 'inconclusive'
  let best: AuthzVerdict = 'enforced'
  for (const c of cells) {
    if (VERDICT_RANK[c.verdict] > VERDICT_RANK[best]) best = c.verdict
  }
  return best
}
