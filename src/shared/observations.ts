import type { Header, NetworkRequest } from './types'
import { getHeader, getHeaders, parseSetCookie } from './http'
import { findJwt, decodeJwt } from './jwt'
import { siteOf } from './identity'

/**
 * Passive observations: what can be learned from traffic already captured,
 * without sending anything. These are leads to investigate, not confirmed
 * vulnerabilities, and the UI says so.
 */

export type ObservationCategory = 'Cookies' | 'Headers' | 'CORS' | 'Disclosure' | 'Authentication' | 'API' | 'Cache' | 'Parameters'
export type ObservationLevel = 'notice' | 'info'
/** High-signal security lead vs general hygiene/informational context. */
export type ObservationTier = 'lead' | 'hygiene'

export interface Observation {
  /** Stable: category + check + host (+ subject), so repeats fold into one. */
  key: string
  category: ObservationCategory
  /** `notice` deserves a look; `info` is context (e.g. "GraphQL detected"). */
  level: ObservationLevel
  /** Separates high-signal bounty leads from general hygiene/context observations. */
  tier?: ObservationTier
  title: string
  detail: string
  host: string
  /** Newest first, capped. */
  requestIds: string[]
  count: number
  inScope: boolean
}

const MAX_IDS = 20

const SENSITIVE_COOKIE = /sess|sid|auth|token|jwt|login|remember|csrf|xsrf/i

type Emit = (o: Omit<Observation, 'requestIds' | 'count' | 'inScope' | 'host'> & { subject?: string }, r: NetworkRequest) => void

function isHttps(r: NetworkRequest): boolean {
  return r.scheme === 'https' || r.scheme === 'wss'
}

function checkCookies(r: NetworkRequest, res: Header[], emit: Emit): void {
  for (const raw of getHeaders(res, 'set-cookie').flatMap((v) => v.split('\n'))) {
    if (!raw.trim()) continue
    const c = parseSetCookie(raw)
    const attrs = new Map(c.attributes.map(([k, v]) => [k.toLowerCase(), v]))
    // Deletions (empty value, non-positive Max-Age, or past Expires) are not interesting.
    const maxAgeRaw = attrs.get('max-age')
    const maxAgeNum = maxAgeRaw !== undefined && maxAgeRaw !== '' ? Number(maxAgeRaw) : NaN
    const expiresRaw = attrs.get('expires')
    const expiresMs = expiresRaw ? Date.parse(expiresRaw) : NaN
    if (!c.value || (Number.isFinite(maxAgeNum) && maxAgeNum <= 0) || (!Number.isNaN(expiresMs) && expiresMs <= Date.now())) continue
    const sensitive = SENSITIVE_COOKIE.test(c.name)
    const subject = c.name
    if (isHttps(r) && !attrs.has('secure'))
      emit({ key: `cookie-secure:${c.name}`, subject, category: 'Cookies', level: sensitive ? 'notice' : 'info', title: `Cookie “${c.name}” without Secure`, detail: 'Set over HTTPS without the Secure flag, so the browser would also send it over plain HTTP.' }, r)
    if (sensitive && !attrs.has('httponly'))
      emit({ key: `cookie-httponly:${c.name}`, subject, category: 'Cookies', level: 'notice', title: `Session-like cookie “${c.name}” without HttpOnly`, detail: 'Page scripts can read it (document.cookie), so an XSS could steal it.' }, r)
    const sameSite = attrs.get('samesite')?.toLowerCase()
    if (sensitive && (!sameSite || sameSite === 'none'))
      emit({
        key: `cookie-samesite:${c.name}`,
        subject,
        category: 'Cookies',
        level: sameSite === 'none' ? 'notice' : 'info',
        title: `Cookie “${c.name}” ${sameSite === 'none' ? 'is SameSite=None' : 'has no SameSite attribute'}`,
        detail: sameSite === 'none' ? 'It is sent on cross-site requests; check CSRF protections.' : 'Browsers default to Lax, but older ones send it cross-site.'
      }, r)
    const domain = attrs.get('domain')?.replace(/^\./, '').toLowerCase()
    const cleanHost = r.host.replace(/:\d+$/, '').replace(/\.+$/, '').toLowerCase()
    if (domain && domain === siteOf(r.host) && domain !== cleanHost)
      emit({ key: `cookie-domain:${c.name}`, subject, category: 'Cookies', level: 'info', title: `Cookie “${c.name}” scoped to the whole of ${domain}`, detail: `Domain=${domain} shares it with every subdomain of ${domain}.` }, r)
  }
}

function checkDocumentHeaders(r: NetworkRequest, res: Header[], emit: Emit): void {
  const missing: string[] = []
  const cspHeaders = getHeaders(res, 'content-security-policy').filter((v) => v.trim())
  const csp = cspHeaders.join('; ')
  if (!csp) missing.push('Content-Security-Policy')
  if (isHttps(r) && !getHeader(res, 'strict-transport-security')) missing.push('Strict-Transport-Security')
  if (getHeader(res, 'x-content-type-options')?.toLowerCase() !== 'nosniff') missing.push('X-Content-Type-Options: nosniff')
  if (!getHeader(res, 'referrer-policy')) missing.push('Referrer-Policy')
  if (!/\bframe-ancestors\b/i.test(csp) && !getHeader(res, 'x-frame-options')) missing.push('frame protection (X-Frame-Options / frame-ancestors)')
  if (missing.length)
    emit({ key: 'doc-headers', category: 'Headers', level: 'info', title: 'Pages without common security headers', detail: `Missing: ${missing.join(', ')}.` }, r)
  if (csp && /'unsafe-inline'|'unsafe-eval'|(^|\s)\*(\s|;|$)/i.test(csp))
    emit({ key: 'csp-weak', category: 'Headers', level: 'notice', title: 'Permissive Content-Security-Policy', detail: `The policy allows ${[/'unsafe-inline'/i.test(csp) && "'unsafe-inline'", /'unsafe-eval'/i.test(csp) && "'unsafe-eval'", /(^|\s)\*(\s|;|$)/.test(csp) && 'wildcard sources'].filter(Boolean).join(', ')}.` }, r)
}

function safeOriginHost(origin: string): string | null {
  try {
    return new URL(origin).host
  } catch {
    return null
  }
}

function checkCors(r: NetworkRequest, res: Header[], emit: Emit): void {
  const acao = getHeader(res, 'access-control-allow-origin')
  if (!acao) return
  const creds = getHeader(res, 'access-control-allow-credentials')?.toLowerCase() === 'true'
  const origin = getHeader(r.headers, 'origin')
  if (acao === 'null')
    emit({ key: 'cors-null', category: 'CORS', level: 'notice', title: 'CORS allows the “null” origin', detail: 'Sandboxed iframes and local files send Origin: null, so any site can reach this API.' }, r)
  else if (acao === '*' && creds)
    emit({ key: 'cors-wildcard-creds', category: 'CORS', level: 'notice', title: 'CORS wildcard with credentials', detail: 'Access-Control-Allow-Origin: * together with Allow-Credentials: true (browsers reject it, but it shows intent).' }, r)
  else if (origin && acao === origin && creds) {
    const originHost = safeOriginHost(origin)
    if (!originHost || siteOf(originHost) !== siteOf(r.host))
      emit({ key: 'cors-reflect', category: 'CORS', level: 'notice', title: 'CORS trusts a cross-site origin with credentials', detail: `${origin} may read authenticated responses. Check whether any origin is reflected.` }, r)
  } else if (acao === '*')
    emit({ key: 'cors-wildcard', category: 'CORS', level: 'info', title: 'CORS open to any origin', detail: 'Access-Control-Allow-Origin: * (without credentials): fine for public data.' }, r)
}

const VERSION = /\d+(\.\d+)+/
const STACK_TRACE = /Traceback \(most recent call last\)|at [\w$.<>]{1,120} \([^)\n]{0,300}:\d+:\d+\)|Exception in thread|\.java:\d+\)|stack trace/i
const API_DOCS = /\/(swagger(-ui)?(\.html|\/)|api-docs|openapi(\.json|\.ya?ml)?|swagger\.json|graphiql|playground)(\/|$|\?)/i

function checkDisclosure(r: NetworkRequest, res: Header[], emit: Emit, body?: string): void {
  for (const name of ['server', 'x-powered-by', 'x-aspnet-version', 'x-aspnetmvc-version']) {
    const v = getHeader(res, name)
    if (v && VERSION.test(v))
      emit({ key: `version:${name}`, subject: v, category: 'Disclosure', level: 'info', title: `Version disclosed in ${name}`, detail: `${name}: ${v}` }, r)
  }
  if (r.path.endsWith('.map') && r.response && r.response.status < 400)
    emit({ key: 'sourcemap', category: 'Disclosure', level: 'info', title: 'Source maps are served', detail: 'The original client-side source can be reconstructed.' }, r)
  else if (getHeader(res, 'sourcemap') || getHeader(res, 'x-sourcemap'))
    emit({ key: 'sourcemap', category: 'Disclosure', level: 'info', title: 'Source maps are referenced', detail: 'Scripts point to source maps; the original source may be retrievable.' }, r)
  if (API_DOCS.test(r.path) && r.response && r.response.status < 400)
    emit({ key: 'api-docs', category: 'API', level: 'notice', title: 'API documentation is exposed', detail: `${r.path} answered ${r.response.status}.` }, r)
  if (body && r.response && r.response.status >= 400 && STACK_TRACE.test(body.slice(0, 64 * 1024)))
    emit({ key: 'stack-trace', category: 'Disclosure', level: 'notice', title: 'Error response contains a stack trace', detail: `${r.method} ${r.path} → ${r.response.status}` }, r)
  if (getHeaders(res, 'x-debug-token').length || getHeader(res, 'x-debug'))
    emit({ key: 'debug-header', category: 'Disclosure', level: 'notice', title: 'Debug headers in responses', detail: 'The application answers with debug headers (e.g. X-Debug-Token).' }, r)
}

function checkAuth(r: NetworkRequest, emit: Emit, now: number): void {
  const authz = getHeader(r.headers, 'authorization')
  const jwt = authz ? findJwt(authz) : null
  if (jwt) {
    let d: ReturnType<typeof decodeJwt> | null = null
    try {
      d = decodeJwt(jwt, now)
    } catch {
      /* not decodable: still a bearer token */
    }
    const exp = (d?.payload as { exp?: unknown } | undefined)?.exp
    const alg = String((d?.header as { alg?: unknown } | undefined)?.alg ?? '')
    const life = typeof exp === 'number' ? exp * 1000 - r.timestamp : undefined
    emit({
      key: 'jwt',
      category: 'Authentication',
      level: alg.toLowerCase() === 'none' ? 'notice' : 'info',
      title: alg.toLowerCase() === 'none' ? 'JWT with alg “none”' : 'JWT bearer tokens in use',
      detail: [alg && `Algorithm ${alg}`, life === undefined ? 'no expiry (exp) claim' : `valid for ~${Math.round(life / 60000)} min when sent`].filter(Boolean).join(' · ')
    }, r)
    if (life === undefined || life > 24 * 3600 * 1000)
      emit({ key: 'jwt-long', category: 'Authentication', level: 'notice', title: life === undefined ? 'JWT without expiry' : 'Long-lived JWT', detail: life === undefined ? 'The token has no exp claim.' : `Still valid ${Math.round(life / 3600000)} h after it was sent.` }, r)
  } else if (authz && /^basic /i.test(authz)) {
    emit({ key: 'basic-auth', category: 'Authentication', level: isHttps(r) ? 'info' : 'notice', title: 'HTTP Basic authentication', detail: isHttps(r) ? 'Credentials are sent with every request.' : 'Credentials are sent in clear text over HTTP.' }, r)
  }
  if (/[?&]response_type=[^&]*(code|token)/.test(`?${r.query}`) && /[?&]client_id=/.test(`?${r.query}`))
    emit({ key: 'oauth', category: 'Authentication', level: 'info', title: 'OAuth / OpenID Connect flow', detail: `Authorization request to ${r.path}${/[?&]state=/.test(`?${r.query}`) ? '' : ' without a state parameter'}.` }, r)
  if (/[?&](access_token|id_token|api_key|apikey|token)=/i.test(`?${r.query}`))
    emit({ key: 'token-in-url', category: 'Authentication', level: 'notice', title: 'Credential in URL query string', detail: 'Tokens in URLs end up in logs, history and Referer headers.' }, r)
}

function checkApi(r: NetworkRequest, emit: Emit): void {
  if (r.resourceType === 'WebSocket') emit({ key: 'websocket', subject: r.path, category: 'API', level: 'info', title: 'WebSocket endpoint', detail: `${r.scheme}://${r.host}${r.path}` }, r)
  else if (/graphql/i.test(r.path) || (r.postData && /"query"\s*:\s*"\s*(query|mutation|\{)/.test(r.postData)))
    emit({ key: 'graphql', category: 'API', level: 'info', title: 'GraphQL endpoint', detail: `${r.method} ${r.path}` }, r)
}

const REDIRECT_PARAM_RE = /^(next|redirect|redirect_uri|redirect_url|return|return_to|returnto|continue|goto|url|dest|destination|callback_url|target)$/i
const INTERESTING_PARAM_RE = /^(file|filename|path|filepath|template|page|view|doc|document|webhook|endpoint|proxy|fetch|host|domain|user_id|userid|account_id|accountid|org_id|tenant_id|role|is_admin|admin|price|amount|discount)$/i
const RESPONSE_SECRET_RE =
  /(\b(?:AKIA[0-9A-Z]{16}|ASIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk_live_[0-9a-zA-Z]{16,}|xox[baprs]-[A-Za-z0-9-]{10,})\b|-----BEGIN (?:RSA |EC |DSA |OPENSSH |ED25519 |PGP )?PRIVATE KEY-----)/

function checkBountyLeads(r: NetworkRequest, res: Header[], emit: Emit, body?: string): void {
  // 1. Open-redirect & interesting parameter tagging
  if (r.query) {
    const params = new URLSearchParams(r.query)
    const interesting: string[] = []
    const mime = (r.response?.mimeType || '').toLowerCase()
    const checkReflection = !!body && !!r.response && r.response.status < 400 && (mime.includes('html') || mime.includes('javascript') || mime.includes('xml'))
    const bodyPreview = checkReflection ? body.slice(0, 128 * 1024) : ''
    for (const [k, v] of params.entries()) {
      if (REDIRECT_PARAM_RE.test(k) && (/^(https?:)?\/\//i.test(v) || v.startsWith('/'))) {
        emit(
          {
            key: `redirect-param:${k.toLowerCase()}`,
            category: 'Parameters',
            level: 'notice',
            tier: 'lead',
            title: `Redirect parameter “${k}”`,
            detail: `${r.path} accepts redirect target ${k}=${v.slice(0, 80)}. Verify host allow-listing.`
          },
          r
        )
      }
      if (INTERESTING_PARAM_RE.test(k)) interesting.push(k)

      // 2. Reflected query input in HTML / text response body
      if (checkReflection && v.length >= 5 && v.length <= 120 && /[a-zA-Z]/.test(v) && !/^(true|false|null|undefined|https?)$/i.test(v) && bodyPreview.includes(v)) {
        emit(
          {
            key: `reflected:${k.toLowerCase()}`,
            category: 'Parameters',
            level: 'notice',
            tier: 'lead',
            title: `Query parameter “${k}” reflected in response`,
            detail: `Value of “${k}” appears verbatim in ${r.response!.mimeType || 'response'} on ${r.path}. Check output encoding.`
          },
          r
        )
      }
    }
    if (interesting.length) {
      emit(
        {
          key: `interesting-params:${[...new Set(interesting.map((x) => x.toLowerCase()))].sort().join(',')}`,
          category: 'Parameters',
          level: 'info',
          tier: 'lead',
          title: `Interesting parameters: ${[...new Set(interesting)].join(', ')}`,
          detail: `Seen on ${r.method} ${r.path} — review authorization, path handling, or business logic.`
        },
        r
      )
    }
  }

  // 3. Cache clues (CDN/proxy cache hits + Vary headers)
  const xCache = getHeader(res, 'x-cache') ?? getHeader(res, 'cf-cache-status') ?? getHeader(res, 'x-vercel-cache')
  const age = getHeader(res, 'age')
  const vary = getHeader(res, 'vary')
  if (xCache && /hit/i.test(xCache) && r.response && r.response.status < 400 && (r.resourceType === 'Document' || r.resourceType === 'Fetch' || r.resourceType === 'XHR')) {
    emit(
      {
        key: 'cache-hit',
        category: 'Cache',
        level: 'info',
        tier: 'lead',
        title: 'Cached dynamic / API response',
        detail: `Cache hit (${xCache}${age ? `, Age: ${age}s` : ''}${vary ? `, Vary: ${vary}` : ''}) on ${r.path}. Check cache key isolation.`
      },
      r
    )
  }

  // 4. Secret / private key exposure in cached response bodies
  if (body && r.response && r.response.status < 400) {
    const m = RESPONSE_SECRET_RE.exec(body.slice(0, 256 * 1024))
    if (m) {
      emit(
        {
          key: 'secret-leak',
          category: 'Disclosure',
          level: 'notice',
          tier: 'lead',
          title: 'Potential secret or key in response body',
          detail: `Matched credential pattern (${m[1].slice(0, 8)}…) in ${r.method} ${r.path}.`
        },
        r
      )
    }
  }
}

/**
 * Run every check. `bodyOf` may return a cached response body (text) so
 * content checks can run; checks that need a body are skipped otherwise.
 */
export function observe(requests: NetworkRequest[], bodyOf?: (id: string) => string | undefined, now = Date.now()): Observation[] {
  const out = new Map<string, Observation>()
  for (const r of [...requests].sort((a, b) => b.timestamp - a.timestamp)) {
    const emit: Emit = (o, req) => {
      const key = `${o.key}@${req.host}`
      const cur = out.get(key)
      if (cur) {
        cur.count++
        if (cur.requestIds.length < MAX_IDS) cur.requestIds.push(req.id)
        cur.inScope ||= req.inScope
        return
      }
      const { subject: _s, ...rest } = o
      void _s
      const tier: ObservationTier = rest.tier ?? (rest.level === 'notice' ? 'lead' : 'hygiene')
      out.set(key, { ...rest, tier, key, host: req.host, requestIds: [req.id], count: 1, inScope: req.inScope })
    }
    const res = r.response?.headers ?? []
    const body = bodyOf?.(r.id)
    if (r.response) {
      checkCookies(r, res, emit)
      if (r.resourceType === 'Document' && r.response.status < 300) checkDocumentHeaders(r, res, emit)
      checkCors(r, res, emit)
    }
    checkDisclosure(r, res, emit, body)
    checkAuth(r, emit, now)
    checkApi(r, emit)
    checkBountyLeads(r, res, emit, body)
  }
  const rank = (o: Observation) => (o.tier === 'lead' && o.level === 'notice' ? 0 : o.tier === 'lead' ? 1 : o.level === 'notice' ? 2 : 3)
  return [...out.values()].sort((a, b) => Number(b.inScope) - Number(a.inScope) || rank(a) - rank(b) || a.category.localeCompare(b.category) || a.title.localeCompare(b.title))
}
