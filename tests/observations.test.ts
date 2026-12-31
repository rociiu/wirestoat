import { describe, expect, it } from 'vitest'
import { observe } from '@shared/observations'
import type { Header } from '@shared/types'
import { makeRequest } from './helpers'

const res = (headers: Header[], status = 200, mimeType = 'text/html') => ({ status, statusText: '', protocol: 'h2', headers, mimeType, fromCache: false })
const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url')

describe('observe', () => {
  it('flags cookies, headers, CORS, disclosure, auth and APIs — folded per host', () => {
    const now = 1_700_000_000_000
    const page = makeRequest({
      url: 'https://shop.test/',
      resourceType: 'Document',
      inScope: true,
      response: res([
        ['set-cookie', 'session=abc; Path=/'],
        ['set-cookie', 'theme=dark; Path=/; Secure'],
        ['content-security-policy', "script-src 'self' 'unsafe-inline'"],
        ['server', 'nginx/1.25.3']
      ])
    })
    const page2 = makeRequest({ ...page, id: 'p2', response: page.response })
    const jwt = `${b64({ alg: 'HS256' })}.${b64({ sub: '1', exp: Math.floor(now / 1000) + 3 * 86400 })}.sig`
    const api = makeRequest({
      url: 'https://api.shop.test/graphql',
      method: 'POST',
      resourceType: 'Fetch',
      timestamp: now,
      headers: [['Authorization', `Bearer ${jwt}`], ['Origin', 'https://evil.test']],
      postData: '{"query":"query Me { me { id } }"}',
      response: res([['access-control-allow-origin', 'https://evil.test'], ['access-control-allow-credentials', 'true']], 200, 'application/json')
    })
    const crash = makeRequest({ url: 'https://api.shop.test/orders/x', status: 500, response: res([], 500, 'text/plain') })
    const docs = makeRequest({ url: 'https://api.shop.test/swagger-ui/', status: 200 })
    const obs = observe([page, page2, api, crash, docs], (id) => (id === crash.id ? 'Error\n    at handler (/srv/app.js:10:5)' : undefined), now)
    const titles = obs.map((o) => o.title)

    expect(titles).toContain('Cookie “session” without Secure')
    expect(titles).toContain('Session-like cookie “session” without HttpOnly')
    expect(titles).not.toContain('Cookie “theme” without Secure')
    expect(titles).toContain('Permissive Content-Security-Policy')
    expect(obs.find((o) => o.title === 'Pages without common security headers')).toMatchObject({ count: 2, host: 'shop.test' })
    expect(titles).toContain('Version disclosed in server')
    expect(titles).toContain('CORS trusts a cross-site origin with credentials')
    expect(titles).toContain('JWT bearer tokens in use')
    expect(titles).toContain('Long-lived JWT')
    expect(titles).toContain('GraphQL endpoint')
    expect(titles).toContain('Error response contains a stack trace')
    expect(titles).toContain('API documentation is exposed')
    // In-scope first, then notices before info.
    expect(obs[0].inScope).toBe(true)
    expect(obs[0].level).toBe('notice')
  })

  it('ignores cookie deletions and plain HTTP Secure checks', () => {
    const r = makeRequest({ url: 'http://shop.test/', resourceType: 'Fetch', response: res([['set-cookie', 'session=; Max-Age=0'], ['set-cookie', 'pref=1']], 200, 'application/json') })
    expect(observe([r]).map((o) => o.key)).toEqual([])
  })

  it('detects PEM private keys in responses and cross-site CORS across multi-label public suffixes', () => {
    const pemReq = makeRequest({
      id: 'pem1',
      url: 'https://bank.co.uk/debug',
      resourceType: 'Fetch',
      headers: [['Origin', 'https://evil.co.uk']],
      response: res([['access-control-allow-origin', 'https://evil.co.uk'], ['access-control-allow-credentials', 'true']], 200, 'text/plain')
    })
    const obs = observe([pemReq], () => '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA...\n-----END RSA PRIVATE KEY-----')
    expect(obs.map((o) => o.key)).toContain('cors-reflect@bank.co.uk')
    expect(obs.some((o) => o.title.includes('Potential secret or key'))).toBe(true)
  })
})
