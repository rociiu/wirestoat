import type { Endpoint } from './endpoints'
import { buildEndpoints } from './endpoints'
import type { NetworkRequest, ScopeRule } from './types'
import { siteOf } from './sites'
import { hasScope, isInScope } from './scope'

/**
 * A node in the sitemap tree. A site's endpoints are arranged by their path template, so
 * `GET /api/v2/user` and `GET /api/v2/vehicle/:id` share the `/api/v2` branch. Each node may
 * carry endpoints that terminate at its path (usually differing only by method).
 */
export interface SitemapNode {
  /** Last path segment shown as the label (`:id`, `user`, …); the site node uses the host. */
  label: string
  /** Full path up to and including this segment, e.g. `/api/v2/user`. */
  path: string
  children: SitemapNode[]
  /** Endpoints whose template ends exactly here. */
  endpoints: Endpoint[]
  /** Total endpoints at or below this node. */
  count: number
}

export interface SitemapSite {
  host: string
  scope: 'in' | 'partial' | 'out' | 'none'
  endpoints: number
  root: SitemapNode
}

function node(label: string, path: string): SitemapNode {
  return { label, path, children: [], endpoints: [], count: 0 }
}

/** Split a template into path segments, dropping empties (so `/a/b/` → ['a','b']). */
function segmentsOf(template: string): string[] {
  return template.split('/').filter((s) => s.length > 0)
}

function insert(root: SitemapNode, endpoint: Endpoint): void {
  const segs = segmentsOf(endpoint.template)
  let cur = root
  let path = ''
  for (const seg of segs) {
    path += `/${seg}`
    let child = cur.children.find((c) => c.label === seg)
    if (!child) {
      child = node(seg, path)
      cur.children.push(child)
    }
    cur = child
  }
  cur.endpoints.push(endpoint)
}

/** Collapse a run of single-child, endpoint-free nodes into one (`api` → `v2` → `user`). */
function collapse(n: SitemapNode): void {
  n.children.forEach(collapse)
  n.children.sort((a, b) => a.label.localeCompare(b.label))
  if (n.endpoints.length === 0 && n.children.length === 1 && n.path !== '') {
    const only = n.children[0]
    n.label = `${n.label}/${only.label}`
    n.path = only.path
    n.children = only.children
    n.endpoints = only.endpoints
  }
}

function countUp(n: SitemapNode): number {
  n.count = n.endpoints.length + n.children.reduce((sum, c) => sum + countUp(c), 0)
  return n.count
}

/**
 * Build the sitemap: Site → path tree → endpoints. Sites are ordered in-scope first, then by
 * endpoint count. GraphQL and WebSocket endpoints group under a `/graphql` / `/ws` style path
 * because that is where their template points.
 */
export function buildSitemap(requests: NetworkRequest[], scope: ScopeRule[]): SitemapSite[] {
  const scoped = hasScope(scope)
  const endpoints = buildEndpoints(requests)
  const bySite = new Map<string, Endpoint[]>()
  for (const e of endpoints) {
    const host = e.host.toLowerCase()
    let list = bySite.get(host)
    if (!list) bySite.set(host, (list = []))
    list.push(e)
  }
  // Scope per site: look at the actual requests, so a site can be partly in scope.
  const siteReqs = new Map<string, { total: number; inScope: number }>()
  if (scoped) {
    for (const r of requests) {
      const host = siteOf(r.url)
      if (!host) continue
      let s = siteReqs.get(host)
      if (!s) siteReqs.set(host, (s = { total: 0, inScope: 0 }))
      s.total++
      if (isInScope(scope, r.url)) s.inScope++
    }
  }
  const sites: SitemapSite[] = []
  for (const [host, eps] of bySite) {
    const root = node(host, '')
    for (const e of eps) insert(root, e)
    root.children.forEach(collapse)
    root.children.sort((a, b) => a.label.localeCompare(b.label))
    countUp(root)
    const sr = siteReqs.get(host)
    const scopeState = !scoped ? 'none' : !sr || sr.inScope === 0 ? 'out' : sr.inScope === sr.total ? 'in' : 'partial'
    sites.push({ host, scope: scopeState, endpoints: eps.length, root })
  }
  return sites.sort((a, b) => Number(b.scope === 'in') - Number(a.scope === 'in') || b.endpoints - a.endpoints || a.host.localeCompare(b.host))
}
