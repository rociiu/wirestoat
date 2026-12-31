import type { ScopeRule } from './types'
import { compileSafeRegex } from './safeRegex'

/**
 * Scope patterns support:
 *   example.com                 exact host (any port, any path)
 *   example.com:8443            exact host and port
 *   *.example.com               any subdomain and apex
 *   *.example.com/api/*         host + path prefix/glob
 *   https://example.com/admin/* scheme + host + path prefix/glob
 *   re:^https://example\.com/v[12]/  full-URL regular expression
 */
function stripTrailingDots(host: string): string {
  if (/^\[[^\]]+\](:\d+)?$/.test(host)) return host
  const portMatch = host.match(/^([^:]+)(:\d+)$/)
  if (portMatch) return `${portMatch[1].replace(/\.+$/, '')}${portMatch[2]}`
  return host.replace(/\.+$/, '')
}

function stripHostPort(host: string): string {
  const m = host.match(/^(\[[^\]]+\]|[^:]+):\d+$/)
  return m ? m[1] : host
}

export function normalizePattern(input: string): string {
  const raw = input
    .trim()
    .toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
    .replace(/[/?#].*$/, '')
    .replace(/^[^@]*@/, '')
  return stripTrailingDots(raw)
}

/**
 * Normalizes a full scope rule pattern while preserving scheme, path globs,
 * and `re:` regular expressions. Host-only patterns normalize identically to
 * {@link normalizePattern}.
 */
export function normalizeScopePattern(input: string): string {
  const trimmed = input.trim()
  if (!trimmed) return ''
  if (/^re:/i.test(trimmed)) {
    const body = trimmed.slice(3).trim()
    return body ? `re:${body}` : ''
  }
  const schemeMatch = trimmed.match(/^([a-z][a-z0-9+.-]*):\/\/(.*)$/i)
  const scheme = schemeMatch ? schemeMatch[1].toLowerCase() : null
  const rest = (schemeMatch ? schemeMatch[2] : trimmed).replace(/#.*$/, '')
  const sep = rest.search(/[/?]/)
  const rawAuthority = (sep === -1 ? rest : rest.slice(0, sep)).toLowerCase()
  const host = stripTrailingDots(rawAuthority.replace(/^[^@]*@/, ''))
  if (!host) return ''
  const path = sep === -1 ? '' : rest[sep] === '?' ? `/${rest.slice(sep)}` : rest.slice(sep)
  const cleanPath = path === '/' ? '' : path
  if (!scheme && !cleanPath) return host
  return `${scheme ? `${scheme}://` : ''}${host}${cleanPath}`
}

/**
 * Linear-time glob matcher supporting `*` wildcards while treating `?` and all
 * regex metacharacters as literals (immune to ReDoS and SyntaxError).
 */
export function globMatchLinear(pattern: string, value: string, slashSafe = false): boolean {
  let pi = 0
  let vi = 0
  let starPi = -1
  let starVi = -1
  while (vi < value.length) {
    if (pi < pattern.length && pattern[pi] === '*') {
      starPi = pi++
      starVi = vi
    } else if (pi < pattern.length && pattern[pi] === value[vi]) {
      pi++
      vi++
    } else if (starPi !== -1) {
      if (slashSafe && value[starVi] === '/') return false
      vi = ++starVi
      pi = starPi + 1
    } else {
      return false
    }
  }
  while (pi < pattern.length && pattern[pi] === '*') pi++
  return pi === pattern.length
}

const regexCache = new Map<string, RegExp | null>()
const MAX_REGEX_CACHE = 256

function compileScopeRegex(source: string): RegExp | null {
  if (regexCache.has(source)) return regexCache.get(source)!
  const compiled = compileSafeRegex(source)
  if (regexCache.size >= MAX_REGEX_CACHE) {
    regexCache.delete(regexCache.keys().next().value!)
  }
  regexCache.set(source, compiled)
  return compiled
}

export function hostMatches(pattern: string, host: string): boolean {
  const p = normalizePattern(pattern)
  const h = stripTrailingDots(host.trim().toLowerCase().replace(/^[^@]*@/, ''))
  if (!p || !h) return false
  const patternHasPort = /:\d+$/.test(p)
  const hostname = patternHasPort ? h : stripHostPort(h)
  if (p.startsWith('*.')) {
    const apex = p.slice(2)
    if (hostname === apex) return true
  }
  return globMatchLinear(p, hostname, true)
}

function pathMatches(patternPath: string, actualPathWithQuery: string): boolean {
  if (!patternPath || patternPath === '/') return true
  const actualPath = actualPathWithQuery.split('?')[0] || '/'
  if (patternPath.includes('*')) {
    const target = patternPath.includes('?') ? actualPathWithQuery : actualPath
    return globMatchLinear(patternPath, target, false)
  }
  if (patternPath.includes('?')) {
    return actualPathWithQuery === patternPath || actualPathWithQuery.startsWith(`${patternPath}&`)
  }
  const normalized = patternPath.endsWith('/') ? patternPath.slice(0, -1) : patternPath
  return actualPath === normalized || actualPath.startsWith(`${normalized}/`) || actualPathWithQuery.startsWith(`${normalized}?`)
}

/** Match a scope pattern (host, scheme+host, host+path, or `re:` regex) against a full URL. */
export function urlMatchesScope(pattern: string, url: string): boolean {
  const norm = normalizeScopePattern(pattern)
  if (!norm) return false
  if (norm.startsWith('re:')) {
    const re = compileScopeRegex(norm.slice(3))
    return re ? re.test(url) : false
  }
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return false
  }
  const schemeMatch = norm.match(/^([a-z][a-z0-9+.-]*):\/\/(.*)$/)
  if (schemeMatch) {
    const expectedScheme = `${schemeMatch[1]}:`
    if (parsed.protocol.toLowerCase() !== expectedScheme) return false
  }
  const rest = schemeMatch ? schemeMatch[2] : norm
  const slash = rest.indexOf('/')
  const hostPat = slash === -1 ? rest : rest.slice(0, slash)
  const pathPat = slash === -1 ? '' : rest.slice(slash)
  const defaultPort = parsed.protocol === 'https:' || parsed.protocol === 'wss:' ? '443' : parsed.protocol === 'http:' || parsed.protocol === 'ws:' ? '80' : ''
  const hostWithPort = parsed.port || !defaultPort ? parsed.host : `${parsed.hostname}:${defaultPort}`
  if (!hostMatches(hostPat, /:\d+$/.test(hostPat) ? hostWithPort : parsed.host)) return false
  if (pathPat && !pathMatches(pathPat, `${parsed.pathname}${parsed.search}`)) return false
  return true
}

export function hostFromUrl(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return ''
  }
}

/** True when at least one enabled include rule exists. */
export function hasScope(rules: ScopeRule[]): boolean {
  return rules.some((r) => r.enabled && r.kind === 'include')
}

/** In scope = matches an enabled include rule and no enabled exclude rule. */
export function isInScope(rules: ScopeRule[], url: string): boolean {
  const host = hostFromUrl(url)
  if (!host) return false
  let included = false
  for (const rule of rules) {
    if (!rule.enabled || !urlMatchesScope(rule.pattern, url)) continue
    if (rule.kind === 'exclude') return false
    included = true
  }
  return included
}
