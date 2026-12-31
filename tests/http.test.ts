import { describe, expect, it } from 'vitest'
import {
  formatRawRequest, parseRawRequest, toCurl, toFfuf, withParams, paramsOf, parseCookieHeader,
  buildCookieHeader, parseSetCookie, setHeader, headersFromObject
} from '@shared/http'
import { normalizeAddress, splitUrl } from '@shared/url'
import { formatBytes, formatDuration, mimeLabel } from '@shared/format'

const req = {
  method: 'POST',
  url: 'https://example.com/api/profile?a=1',
  headers: [['Content-Type', 'application/json'], ['Authorization', "Bearer it's"]] as Array<[string, string]>,
  body: '{"name":"Alice"}'
}

describe('raw requests', () => {
  it('round-trips', () => {
    const raw = formatRawRequest(req)
    expect(raw.split('\n')[0]).toBe('POST /api/profile?a=1 HTTP/1.1')
    expect(raw).toContain('Host: example.com')
    const back = parseRawRequest(raw, req.url)
    expect(back.method).toBe('POST')
    expect(back.url).toBe(req.url)
    expect(back.body).toBe(req.body)
    expect(back.headers).toContainEqual(['Authorization', "Bearer it's"])
  })
  it('honours an edited Host header', () => {
    const back = parseRawRequest('GET /x HTTP/1.1\nHost: other.test\n\n', 'https://example.com/')
    expect(back.url).toBe('https://other.test/x')
  })
})

describe('curl', () => {
  it('quotes safely', () => {
    const c = toCurl(req)
    expect(c).toContain("-X POST 'https://example.com/api/profile?a=1'")
    expect(c).toContain(`'Authorization: Bearer it'\\''s'`)
    expect(c).toContain(`--data-raw '{"name":"Alice"}'`)
  })
  it('shell-quotes hostile HTTP methods in toCurl and toFfuf', () => {
    const hostile = { ...req, method: "GET;$(touch /tmp/pwn)'" }
    expect(toCurl(hostile)).toContain(`-X 'GET;$(touch /tmp/pwn)'\\'''`)
    expect(toFfuf(hostile)).toContain(`-X 'GET;$(touch /tmp/pwn)'\\'''`)
  })
})

describe('params & cookies', () => {
  it('edits query params', () => {
    const p = paramsOf('https://x.io/a?q=1&r=a%20b#h')
    expect(p).toEqual([['q', '1'], ['r', 'a b']])
    expect(withParams('https://x.io/a?q=1#h', [['q', '2'], ['z', 'a b']])).toBe('https://x.io/a?q=2&z=a%20b#h')
    expect(withParams('https://x.io/a?q=1', [])).toBe('https://x.io/a')
  })
  it('parses cookies', () => {
    const c = parseCookieHeader('a=1; b=2=3')
    expect(c).toEqual([['a', '1'], ['b', '2=3']])
    expect(buildCookieHeader(c)).toBe('a=1; b=2=3')
    const sc = parseSetCookie('sid=abc; Path=/; HttpOnly; SameSite=Lax')
    expect(sc.name).toBe('sid')
    expect(sc.attributes).toContainEqual(['HttpOnly', ''])
  })
  it('sets headers', () => {
    expect(setHeader([['A', '1'], ['a', '2']], 'a', '3')).toEqual([['A', '3']])
    expect(setHeader([['A', '1']], 'a', null)).toEqual([])
    expect(headersFromObject({ 'Set-Cookie': 'a=1\nb=2' })).toEqual([['Set-Cookie', 'a=1'], ['Set-Cookie', 'b=2']])
  })
})

describe('url & format', () => {
  it('normalizes address input', () => {
    expect(normalizeAddress('example.com')).toBe('https://example.com')
    expect(normalizeAddress('localhost:3000/x')).toBe('http://localhost:3000/x')
    expect(normalizeAddress('http://a.b')).toBe('http://a.b')
    expect(normalizeAddress('how to hack')).toContain('duckduckgo.com')
    expect(normalizeAddress('')).toBe('about:blank')
    expect(splitUrl('https://a.io:8080/p?q=1')).toEqual({ scheme: 'https', host: 'a.io:8080', path: '/p', query: 'q=1' })
  })
  it('formats', () => {
    expect(formatBytes(342)).toBe('342 B')
    expect(formatBytes(2048)).toBe('2.0 KB')
    expect(formatDuration(84)).toBe('84 ms')
    expect(formatDuration(1500)).toBe('1.50 s')
    expect(mimeLabel('application/json; charset=utf-8')).toBe('JSON')
  })
})
