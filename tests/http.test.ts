import { describe, expect, it } from 'vitest'
import {
  formatRawRequest, parseRawRequest, toCurl, toFfuf, withParams, paramsOf, parseCookieHeader,
  buildCookieHeader, parseSetCookie, setHeader, headersFromObject
} from '@shared/http'
import { fencedEvidence } from '@shared/evidence'
import { projectReportToMarkdown } from '@shared/notebook'
import { buildSampleOperation, isGraphqlRequest, parseGraphqlBody, parseIntrospection } from '@shared/graphql'
import { decodeJwt, findJwt } from '@shared/jwt'
import { observe } from '@shared/observations'
import { extractSetCookie, sanitizeSteps, unresolvedVars } from '@shared/sequence'
import { makeRequest } from './helpers'
import { normalizeAddress, splitUrl } from '@shared/url'
import { formatBytes, formatClock, formatDuration, formatIsoDate, mimeLabel } from '@shared/format'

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
    expect(formatIsoDate(NaN)).toBe('—')
    expect(formatIsoDate(9e16, 'Invalid date')).toBe('Invalid date')
    expect(formatClock(NaN)).toBe('—')
  })
})

describe('shared domain edge cases (M-15)', () => {
  it('handles empty Host, spaced {{ var }}, CRLF headersFromObject, and empty/binary/decoupled toCurl', () => {
    expect(parseRawRequest('GET /x HTTP/1.1\nHost: \n\n', 'https://fallback.test/').url).toBe('https://fallback.test/x')
    expect(withParams('https://x.io/a', [['t', '{{ token }}']])).toBe('https://x.io/a?t={{ token }}')
    expect(headersFromObject({ 'Set-Cookie': 'a=1\r\nb=2' })).toEqual([['Set-Cookie', 'a=1'], ['Set-Cookie', 'b=2']])

    const curlBin = toCurl({
      method: 'POST',
      url: 'https://orig.test/upload',
      target: { protocol: 'https:', host: '10.0.0.2', port: 8443 },
      headers: [['X-Empty', '']],
      body: '',
      bodyBase64: 'AQID'
    })
    expect(curlBin).toContain("printf %s 'AQID' | base64 -d |")
    expect(curlBin).toContain("-H 'Host: orig.test'")
    expect(curlBin).toContain("-H 'X-Empty;'")
    expect(curlBin).toContain('--data-binary @-')
  })

  it('handles huge backtick counts in fencedEvidence and defaults projectReportToMarkdown redact=true', () => {
    const huge = '`a`'.repeat(150_000)
    expect(fencedEvidence(huge).startsWith('```text\n')).toBe(true)

    const md = projectReportToMarkdown(
      [
        {
          id: 'f1',
          projectId: 'p1',
          title: 'Leak\n## Injected',
          status: 'Confirmed',
          severity: 'High',
          notes: 'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature1234567890',
          tags: [],
          evidence: [],
          createdAt: 1,
          updatedAt: 1
        }
      ],
      { projectName: 'Proj\n# Bad' }
    )
    expect(md).not.toContain('signature1234567890')
    expect(md).not.toContain('\n# Bad')
    expect(md).not.toContain('\n## Injected')
  })

  it('handles GraphQL UNION/batch, JWT overflow/bad-sig/short payload, observations multi-CSP/deletions, and sequence edge cases', () => {
    const schema = parseIntrospection({
      data: {
        __schema: {
          queryType: { name: 'Query' },
          types: [
            { kind: 'OBJECT', name: 'Query', fields: [{ name: 'search', args: [], type: { kind: 'UNION', name: 'SearchResult' } }] },
            { kind: 'UNION', name: 'SearchResult' }
          ]
        }
      }
    })
    expect(buildSampleOperation(schema, 'query', 'search').query).toContain('__typename')
    const batch = JSON.stringify([{ query: '# comment\nquery Q { me }' }])
    expect(isGraphqlRequest({ url: 'https://api.test/g', headers: [], body: batch })).toBe(true)
    expect(parseGraphqlBody(batch).query).toContain('query Q')

    // JWT: minimal payload `{}` -> `e30` (3 chars), overflow exp, malformed signature base64
    const h = Buffer.from(JSON.stringify({ alg: 'HS256' })).toString('base64url')
    const pMin = Buffer.from('{}').toString('base64url')
    expect(findJwt(`Bearer ${h}.${pMin}.sig`)).toBe(`${h}.${pMin}.sig`)
    const pOverflow = Buffer.from(JSON.stringify({ exp: 9e15 })).toString('base64url')
    const decoded = decodeJwt(`${h}.${pOverflow}.!invalid!`)
    expect(decoded.notes.some((n) => /out of range/i.test(n))).toBe(true)
    expect(decoded.notes.some((n) => /Signature is not valid base64url/i.test(n))).toBe(true)

    // Observations: merges multiple CSP headers case-insensitively and ignores expired cookie deletions
    const docReq = makeRequest({
      url: 'https://sec.test/',
      host: 'sec.test',
      scheme: 'https',
      resourceType: 'Document',
      response: {
        status: 200,
        statusText: 'OK',
        protocol: 'HTTP/1.1',
        mimeType: 'text/html',
        fromCache: false,
        headers: [
          ['Content-Security-Policy', "default-src 'self'"],
          ['Content-Security-Policy', "FRAME-ANCESTORS 'none'"],
          ['Strict-Transport-Security', 'max-age=31536000'],
          ['X-Content-Type-Options', 'nosniff'],
          ['Referrer-Policy', 'no-referrer'],
          ['Set-Cookie', 'session_id=old; Max-Age=-1'],
          ['Set-Cookie', 'auth_tok=old; Expires=Thu, 01 Jan 1970 00:00:00 GMT']
        ]
      }
    })
    const obs = observe([docReq])
    expect(obs.some((o) => o.key.startsWith('doc-headers'))).toBe(false)
    expect(obs.some((o) => o.key.startsWith('cookie-'))).toBe(false)

    // Sequence: last Set-Cookie wins, sanitizeSteps preserves rawPath/validates target, unresolvedVars scans rawPath & target.host
    const lastCookie = extractSetCookie(
      {
        status: 200,
        statusText: 'OK',
        httpVersion: 'HTTP/1.1',
        headers: [
          ['Set-Cookie', 'sid=first; Path=/'],
          ['Set-Cookie', 'sid=second; Path=/']
        ],
        body: '',
        truncated: false,
        size: 0,
        mimeType: 'text/plain'
      },
      'sid'
    )
    expect(lastCookie).toBe('second')
    const steps = sanitizeSteps([
      {
        id: 's1',
        name: 'S1',
        request: {
          method: 'GET',
          url: 'https://a.test/',
          rawPath: '/{{p}}',
          target: { protocol: 'https:', host: '{{host}}', port: 443 },
          headers: [],
          body: ''
        },
        extractions: []
      }
    ])
    expect(steps[0].request.rawPath).toBe('/{{p}}')
    expect(unresolvedVars({ steps }, new Set())).toEqual(['p', 'host'])
  })
})
