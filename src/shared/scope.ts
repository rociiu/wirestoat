import type { ScopeRule } from './types'

/**
 * Scope patterns are host based:
 *   example.com        exact host (any port)
 *   example.com:8443   exact host and port
 *   *.example.com      any subdomain, and the apex itself
 *   api.*.example.com  `*` matches within a single wildcard position
 * A scheme prefix or trailing path is tolerated and ignored.
 */
export function normalizePattern(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
    .replace(/[/?#].*$/, '')
}

function globToRegExp(glob: string): RegExp {
  const escaped = glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')
  return new RegExp(`^${escaped}$`)
}

export function hostMatches(pattern: string, host: string): boolean {
  const p = normalizePattern(pattern)
  const h = host.toLowerCase()
  if (!p) return false
  const patternHasPort = /:\d+$/.test(p)
  const hostname = patternHasPort ? h : h.replace(/:\d+$/, '')
  if (p.startsWith('*.')) {
    const apex = p.slice(2)
    if (hostname === apex) return true
  }
  return globToRegExp(p).test(hostname)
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
    if (!rule.enabled || !hostMatches(rule.pattern, host)) continue
    if (rule.kind === 'exclude') return false
    included = true
  }
  return included
}
