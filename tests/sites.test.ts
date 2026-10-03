import { describe, expect, it } from 'vitest'
import { buildSites, sanitizeSiteStatus, siteOf } from '../src/shared/sites'
import type { ScopeRule } from '../src/shared/types'
import { makeRequest } from './helpers'

const rule = (pattern: string, kind: 'include' | 'exclude' = 'include'): ScopeRule => ({ id: pattern, projectId: 'p', pattern, kind, enabled: true })

describe('sites', () => {
  it('keys a site by host and port', () => {
    expect(siteOf('http://localhost:8888/a?b')).toBe('localhost:8888')
    expect(siteOf('https://api.example.com/')).toBe('api.example.com')
    expect(siteOf('data:text/plain,x')).toBeNull()
  })

  it('groups requests per site, busiest first, with scope state', () => {
    const reqs = [
      makeRequest({ url: 'https://api.example.com/v1/users/1' }),
      makeRequest({ url: 'https://api.example.com/v1/users/2' }),
      makeRequest({ url: 'https://cdn.example.com/app.js' })
    ]
    expect(buildSites(reqs, []).map((s) => [s.host, s.requests, s.scope])).toEqual([
      ['api.example.com', 2, 'none'],
      ['cdn.example.com', 1, 'none']
    ])
    const sites = buildSites(reqs, [rule('api.example.com')])
    expect(sites.find((s) => s.host === 'api.example.com')?.scope).toBe('in')
    expect(sites.find((s) => s.host === 'cdn.example.com')?.scope).toBe('out')
  })

  it('applies triage status, defaulting unknown hosts to new', () => {
    const reqs = [makeRequest({ url: 'https://a.example.com/' }), makeRequest({ url: 'https://b.example.com/' })]
    const sites = buildSites(reqs, [], { 'a.example.com': { status: 'known', at: 1 } })
    expect(sites.find((s) => s.host === 'a.example.com')?.status).toBe('known')
    expect(sites.find((s) => s.host === 'b.example.com')?.status).toBe('new')
  })

  it('sanitizes stored triage, dropping malformed entries', () => {
    expect(sanitizeSiteStatus({ 'a.com': { status: 'known', at: 5 }, 'b.com': { status: 'bogus' }, 'c.com': 7 })).toEqual({
      'a.com': { status: 'known', at: 5 }
    })
    expect(sanitizeSiteStatus(null)).toEqual({})
  })
})
