import { describe, expect, it } from 'vitest'
import { hasScope, hostMatches, isInScope, normalizePattern, normalizeScopePattern, urlMatchesScope } from '@shared/scope'
import type { ScopeRule } from '@shared/types'

const rule = (pattern: string, kind: 'include' | 'exclude' = 'include', enabled = true): ScopeRule => ({
  id: pattern,
  projectId: 'p',
  pattern,
  kind,
  enabled
})

describe('scope', () => {
  it('normalizes patterns', () => {
    expect(normalizePattern(' https://API.example.com/path ')).toBe('api.example.com')
  })
  it('matches exact hosts ignoring port', () => {
    expect(hostMatches('example.com', 'example.com:8443')).toBe(true)
    expect(hostMatches('example.com:8443', 'example.com:9000')).toBe(false)
    expect(hostMatches('example.com', 'evil-example.com')).toBe(false)
  })
  it('wildcards match subdomains and the apex', () => {
    expect(hostMatches('*.example.com', 'api.example.com')).toBe(true)
    expect(hostMatches('*.example.com', 'a.b.example.com')).toBe(true)
    expect(hostMatches('*.example.com', 'example.com')).toBe(true)
    expect(hostMatches('*.example.com', 'example.com.evil.io')).toBe(false)
  })
  it('include/exclude semantics', () => {
    const rules = [rule('*.example.com'), rule('admin.example.com', 'exclude'), rule('off.io', 'include', false)]
    expect(isInScope(rules, 'https://api.example.com/x')).toBe(true)
    expect(isInScope(rules, 'https://admin.example.com/x')).toBe(false)
    expect(isInScope(rules, 'https://off.io/')).toBe(false)
    expect(isInScope([], 'https://example.com')).toBe(false)
    expect(hasScope(rules)).toBe(true)
    expect(hasScope([rule('x.com', 'exclude')])).toBe(false)
  })

  it('prevents trailing FQDN dot exclude bypasses and strips userinfo', () => {
    const rules = [rule('*.example.com'), rule('admin.example.com', 'exclude')]
    expect(isInScope(rules, 'https://admin.example.com./secret')).toBe(false)
    expect(isInScope(rules, 'https://admin.example.com.:443/secret')).toBe(false)
    expect(hostMatches('admin.example.com.', 'admin.example.com')).toBe(true)
    expect(normalizePattern('https://user:pass@api.example.com./v1')).toBe('api.example.com')
    expect(normalizeScopePattern('https://user:pass@api.example.com./v1?x=1')).toBe('https://api.example.com/v1?x=1')
  })

  it('treats ? literally in globs, matches non-wildcard query paths, and prevents glob/regex ReDoS', () => {
    expect(() => urlMatchesScope('example.com/a???*', 'https://example.com/a???foo')).not.toThrow()
    expect(urlMatchesScope('example.com/a???*', 'https://example.com/a???foo')).toBe(true)
    expect(urlMatchesScope('example.com/a???*', 'https://example.com/afoo')).toBe(false)
    expect(urlMatchesScope('example.com/api?foo=*', 'https://example.com/api?foo=bar')).toBe(true)
    expect(urlMatchesScope('example.com/api?v=1', 'https://example.com/api?v=1')).toBe(true)
    expect(urlMatchesScope('example.com/api?v=1', 'https://example.com/api?v=1&x=2')).toBe(true)
    expect(urlMatchesScope('example.com/api?v=1', 'https://example.com/api?v=2')).toBe(false)

    // Pathological multi-star glob runs in linear time (<50ms)
    const start = Date.now()
    const pat = `example.com/${'*a'.repeat(40)}*b`
    expect(urlMatchesScope(pat, `https://example.com/${'a'.repeat(100)}c`)).toBe(false)
    expect(Date.now() - start).toBeLessThan(50)

    // Catastrophic re: rule rejected without hanging
    const reStart = Date.now()
    expect(urlMatchesScope('re:^(a+)+$', `https://example.com/${'a'.repeat(40)}!`)).toBe(false)
    expect(Date.now() - reStart).toBeLessThan(50)
    // Safe re: rule still works
    expect(urlMatchesScope('re:^https://(api|app)\\.example\\.com/v[12]/', 'https://api.example.com/v2/users')).toBe(true)
  })
})
