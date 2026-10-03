import type { NetworkRequest, ScopeRule } from './types'
import { buildEndpoints } from './endpoints'
import { hasScope, isInScope } from './scope'

/**
 * A Site is a known origin host (`host[:port]`) of a project. Sites are derived from captured
 * traffic; scope is separate: a site can be fully, partly or not at all in scope.
 */
export interface Site {
  host: string
  requests: number
  endpoints: number
  /** 'none' when the project has no scope rules. */
  scope: 'in' | 'partial' | 'out' | 'none'
  lastSeen: number
}

/** The site of a URL (`host[:port]`), or null for non-http(s) URLs. */
export function siteOf(url: string): string | null {
  if (!url.startsWith('http')) return null
  try {
    return new URL(url).host
  } catch {
    return null
  }
}

/** Sites seen in `requests`, busiest first. */
export function buildSites(requests: NetworkRequest[], scope: ScopeRule[]): Site[] {
  const scoped = hasScope(scope)
  const by = new Map<string, { reqs: NetworkRequest[]; inScope: number; lastSeen: number }>()
  for (const r of requests) {
    const host = siteOf(r.url)
    if (!host) continue
    let s = by.get(host)
    if (!s) by.set(host, (s = { reqs: [], inScope: 0, lastSeen: 0 }))
    s.reqs.push(r)
    if (scoped && isInScope(scope, r.url)) s.inScope++
    s.lastSeen = Math.max(s.lastSeen, r.timestamp)
  }
  const out: Site[] = []
  for (const [host, s] of by) {
    out.push({
      host,
      requests: s.reqs.length,
      endpoints: buildEndpoints(s.reqs).length,
      scope: !scoped ? 'none' : s.inScope === s.reqs.length ? 'in' : s.inScope === 0 ? 'out' : 'partial',
      lastSeen: s.lastSeen
    })
  }
  return out.sort((a, b) => b.requests - a.requests || a.host.localeCompare(b.host))
}
