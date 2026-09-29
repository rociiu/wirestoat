import { describe, expect, it } from 'vitest'
import { hasScope, hostMatches, isInScope, normalizePattern } from '@shared/scope'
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
})
