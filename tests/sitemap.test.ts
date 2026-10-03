import { describe, expect, it } from 'vitest'
import { buildSitemap, type SitemapNode } from '../src/shared/sitemap'
import type { ScopeRule } from '../src/shared/types'
import { makeRequest } from './helpers'

const api = (url: string, status = 200) => makeRequest({ url, status })
const rule = (pattern: string): ScopeRule => ({ id: pattern, projectId: 'p', pattern, kind: 'include', enabled: true })

function find(n: SitemapNode, path: string): SitemapNode | undefined {
  if (n.path === path) return n
  for (const c of n.children) {
    const hit = find(c, path)
    if (hit) return hit
  }
  return undefined
}

describe('sitemap', () => {
  it('groups endpoints into a path tree per site', () => {
    const sites = buildSitemap(
      [api('https://identity.local/api/v2/user'), api('https://identity.local/api/v2/vehicle/7'), api('https://identity.local/api/v2/vehicle/9')],
      []
    )
    expect(sites).toHaveLength(1)
    const root = sites[0].root
    expect(sites[0].endpoints).toBe(2) // user, vehicle/:id
    // The shared /api/v2 prefix collapses into one branch.
    const branch = root.children[0]
    expect(branch.path).toBe('/api/v2')
    expect(find(root, '/api/v2/user')?.endpoints).toHaveLength(1)
    expect(find(root, '/api/v2/vehicle/:id')?.endpoints).toHaveLength(1)
  })

  it('orders sites in-scope first and reports scope state', () => {
    const sites = buildSitemap([api('https://a.test/x'), api('https://b.test/y'), api('https://b.test/z')], [rule('a.test')])
    expect(sites.map((s) => [s.host, s.scope])).toEqual([
      ['a.test', 'in'],
      ['b.test', 'out']
    ])
  })
})
