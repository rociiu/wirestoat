import { describe, expect, it } from 'vitest'
import { applyRules, ruleMatches, sanitizeRules, type Rule } from '../src/shared/rules'

const rule = (over: Partial<Rule> = {}): Rule => ({
  id: 'r1',
  name: 'Test',
  enabled: true,
  live: false,
  match: { host: '', pathContains: '', methods: [] },
  actions: [{ type: 'setHeader', name: 'X-Test', value: '1' }],
  ...over
})
const req = { method: 'GET', url: 'https://api.example.com/v2/users?id=1', headers: [['Accept', '*/*']] as [string, string][], body: '' }

describe('rules', () => {
  it('matches on host, method and path', () => {
    expect(ruleMatches(rule({ match: { host: '*.example.com', pathContains: '/v2/', methods: ['GET'] } }), req)).toBe(true)
    expect(ruleMatches(rule({ match: { host: 'other.com', pathContains: '', methods: [] } }), req)).toBe(false)
    expect(ruleMatches(rule({ match: { host: '', pathContains: '/admin', methods: [] } }), req)).toBe(false)
    expect(ruleMatches(rule({ match: { host: '', pathContains: '', methods: ['POST'] } }), req)).toBe(false)
  })

  it('sets and removes headers, reporting what changed', () => {
    const r = applyRules(req, [
      rule({ name: 'Auth', actions: [{ type: 'setHeader', name: 'Authorization', value: 'Bearer x' }] }),
      rule({ name: 'Strip', actions: [{ type: 'removeHeader', name: 'Accept', value: '' }] })
    ])
    expect(r.request.headers).toEqual([['Authorization', 'Bearer x']])
    expect(r.applied).toEqual(['Auth: set Authorization', 'Strip: remove Accept'])
  })

  it('leaves the request untouched when nothing matches', () => {
    const r = applyRules(req, [rule({ enabled: false })])
    expect(r.request).toBe(req)
    expect(r.applied).toEqual([])
  })

  it('sanitizes malformed input', () => {
    const clean = sanitizeRules([{ id: 'a', name: 'N', match: {}, actions: [{ type: 'x', name: ' H ' }] }, 7])
    expect(clean).toHaveLength(1)
    expect(clean[0].actions[0]).toEqual({ type: 'setHeader', name: 'H', value: '' })
  })
})
