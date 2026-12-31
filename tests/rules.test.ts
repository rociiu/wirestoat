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

  it('sanitizes malformed input and strips CRLF from headers', () => {
    const clean = sanitizeRules([
      { id: 'a', name: 'N', match: {}, actions: [{ type: 'x', name: ' H\r\nEvil ', value: 'v\r\nX-Injected: 1', regex: true }] },
      7
    ])
    expect(clean).toHaveLength(1)
    expect(clean[0].actions[0]).toEqual({ type: 'setHeader', name: 'HEvil', value: 'vX-Injected: 1' })
  })

  it('escapes $ in env vars during regex replacement, syncs Content-Length/rawPath, verifies removeHeader, and normalizes default ports', () => {
    expect(ruleMatches(rule({ match: { host: 'api.example.com:443', pathContains: '', methods: [] } }), req)).toBe(true)
    expect(ruleMatches(rule({ match: { host: 'api.example.com:80', pathContains: '', methods: [] } }), req)).toBe(false)

    const out = applyRules(
      {
        method: 'POST',
        url: 'https://api.example.com/v2/items',
        rawPath: '/v2/items',
        headers: [['Content-Length', '5']],
        body: 'id=old'
      },
      [
        rule({
          name: 'EnvRegex',
          actions: [
            { type: 'removeHeader', name: 'X-Absent', value: '' },
            { type: 'rewriteUrl', name: '/v2/', value: '/v3/' },
            { type: 'replaceRequestBody', name: 'id=(old)', value: 'id=$1&tok={{tok}}', regex: true }
          ]
        })
      ],
      { env: [{ name: 'tok', value: "a$&b$'c", enabled: true }] }
    )
    expect(out.request.url).toBe('https://api.example.com/v3/items')
    expect(out.request.rawPath).toBeUndefined()
    expect(out.request.body).toBe("id=old&tok=a$&b$'c")
    expect(out.request.headers).toContainEqual(['Content-Length', String(Buffer.byteLength("id=old&tok=a$&b$'c"))])
    expect(out.applied).not.toContain('EnvRegex: remove X-Absent')
  })
})
