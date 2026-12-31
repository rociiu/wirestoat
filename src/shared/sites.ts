import type { NetworkRequest, ScopeRule } from './types'
import { buildEndpoints } from './endpoints'
import { hasScope, isInScope } from './scope'

/**
 * Triage state for a site, separate from scope. A site seen in traffic starts as `new`
 * (discovered, not yet triaged); the user marks it `known` to keep it, or `ignored` to hide it.
 */
export type SiteStatus = 'new' | 'known' | 'ignored'

/** Persisted (non-`new`) triage state for one host. */
export interface SiteStatusEntry {
  status: 'known' | 'ignored'
  /** When it was triaged. */
  at: number
}

/** host → triage entry, stored per project in `meta`. Hosts absent from the map are `new`. */
export type SiteStatusMap = Record<string, SiteStatusEntry>

/**
 * A Site is a known origin host (`host[:port]`) of a project. Sites are derived from captured
 * traffic; scope is separate: a site can be fully, partly or not at all in scope.
 */
export interface Site {
  host: string
  /** Last observed URL scheme for this host ('http' or 'https'). */
  scheme: 'http' | 'https'
  requests: number
  endpoints: number
  /** 'none' when the project has no scope rules. */
  scope: 'in' | 'partial' | 'out' | 'none'
  /** Triage state: discovered (`new`), kept (`known`) or hidden (`ignored`). */
  status: SiteStatus
  lastSeen: number
}

/** The site of a URL (`host[:port]`), or null for non-http(s)/ws(s) URLs. */
export function siteOf(url: string): string | null {
  if (!/^(https?|wss?):\/\//i.test(url)) return null
  try {
    return new URL(url).host.toLowerCase()
  } catch {
    return null
  }
}

/** Sites seen in `requests`, busiest first. `statuses` supplies triage state (default `new`). */
export function buildSites(requests: NetworkRequest[], scope: ScopeRule[], statuses: SiteStatusMap = {}): Site[] {
  const scoped = hasScope(scope)
  const by = new Map<string, { reqs: NetworkRequest[]; inScope: number; lastSeen: number; scheme: 'http' | 'https' }>()
  for (const r of requests) {
    const host = siteOf(r.url)
    if (!host) continue
    let s = by.get(host)
    const scheme: 'http' | 'https' = /^(http|ws):\/\//i.test(r.url) ? 'http' : 'https'
    if (!s) by.set(host, (s = { reqs: [], inScope: 0, lastSeen: 0, scheme }))
    s.reqs.push(r)
    if (scoped && isInScope(scope, r.url)) s.inScope++
    if (r.timestamp >= s.lastSeen) {
      s.lastSeen = r.timestamp
      s.scheme = scheme
    }
  }
  const out: Site[] = []
  for (const [host, s] of by) {
    out.push({
      host,
      scheme: s.scheme,
      requests: s.reqs.length,
      endpoints: buildEndpoints(s.reqs).length,
      scope: !scoped ? 'none' : s.inScope === s.reqs.length ? 'in' : s.inScope === 0 ? 'out' : 'partial',
      status: Object.hasOwn(statuses, host) ? statuses[host].status : 'new',
      lastSeen: s.lastSeen
    })
  }
  return out.sort((a, b) => b.requests - a.requests || a.host.localeCompare(b.host))
}

const FORBIDDEN_SITE_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

/** Keep only well-formed triage entries (input from the renderer or an older store). */
export function sanitizeSiteStatus(v: unknown): SiteStatusMap {
  if (!v || typeof v !== 'object') return {}
  const out: SiteStatusMap = {}
  for (const [host, entry] of Object.entries(v as Record<string, unknown>)) {
    if (!host || FORBIDDEN_SITE_KEYS.has(host) || !entry || typeof entry !== 'object') continue
    const status = (entry as SiteStatusEntry).status
    if (status !== 'known' && status !== 'ignored') continue
    const at = Number((entry as SiteStatusEntry).at)
    out[host] = { status, at: Number.isFinite(at) ? at : Date.now() }
  }
  return out
}
