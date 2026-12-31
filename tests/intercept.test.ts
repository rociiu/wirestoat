import { describe, expect, it } from 'vitest'
import { activeInterceptFilterCount, continueOverrides, DEFAULT_INTERCEPT_FILTER, MAX_QUEUE, parseRawResponse, sanitizeInterceptFilter, shouldPause } from '../src/shared/intercept'

const base = { resourceType: 'XHR', url: 'https://api.test/x', inScope: true, scoped: true, onlyInScope: true, queued: 0 }
const req = { method: 'GET', url: 'https://a.test/', headers: [['A', '1']] as [string, string][], body: '' }

describe('intercept', () => {
  it('pauses API and document requests, in scope only', () => {
    expect(shouldPause(base)).toBe(true)
    expect(shouldPause({ ...base, resourceType: 'Image' })).toBe(false)
    expect(shouldPause({ ...base, inScope: false })).toBe(false)
    expect(shouldPause({ ...base, inScope: false, scoped: false })).toBe(true)
    expect(shouldPause({ ...base, url: 'data:,x' })).toBe(false)
    expect(shouldPause({ ...base, queued: MAX_QUEUE })).toBe(false)
  })

  it('supports granular breakpoint filters (methods, URL substring/regex, Script type, response status)', () => {
    expect(activeInterceptFilterCount(DEFAULT_INTERCEPT_FILTER)).toBe(0)

    const postOnly = sanitizeInterceptFilter({
      methods: ['post'],
      urlPattern: '/checkout',
      urlRegex: false,
      resourceTypes: ['Fetch', 'XHR', 'Script'],
      statusFilter: '4xx, 500'
    })
    expect(activeInterceptFilterCount(postOnly)).toBe(4)

    expect(shouldPause({ ...base, method: 'POST', url: 'https://api.test/checkout', filter: postOnly })).toBe(true)
    expect(shouldPause({ ...base, method: 'GET', url: 'https://api.test/checkout', filter: postOnly })).toBe(false)
    expect(shouldPause({ ...base, method: 'POST', url: 'https://api.test/profile', filter: postOnly })).toBe(false)
    expect(shouldPause({ ...base, method: 'POST', resourceType: 'Script', url: 'https://api.test/checkout.js', filter: postOnly })).toBe(true)
    expect(shouldPause({ ...base, method: 'POST', url: 'https://api.test/checkout', status: 403, filter: postOnly })).toBe(true)
    expect(shouldPause({ ...base, method: 'POST', url: 'https://api.test/checkout', status: 200, filter: postOnly })).toBe(false)

    const rx = sanitizeInterceptFilter({ urlPattern: '\\.js(\\?|$)', urlRegex: true, resourceTypes: ['Script'] })
    expect(shouldPause({ ...base, resourceType: 'Script', url: 'https://cdn.test/app.js?v=1', filter: rx })).toBe(true)
    expect(shouldPause({ ...base, resourceType: 'Script', url: 'https://cdn.test/app.css', filter: rx })).toBe(false)
  })

  it('sends no overrides for an unchanged request', () => {
    expect(continueOverrides(req, { ...req, headers: [...req.headers] })).toBeNull()
  })

  it('overrides only what changed, drops Content-Length/pseudo-headers, supports bodyBase64, spaces in statusFilter, and clears base64Encoded on text edit', () => {
    const o = continueOverrides(req, {
      ...req,
      method: 'POST',
      body: 'x=1',
      headers: [...req.headers, ['Content-Length', '9'] as [string, string], [':authority', 'a.test'] as [string, string], ['', 'empty'] as [string, string]]
    })
    expect(o).toEqual({ method: 'POST', postData: Buffer.from('x=1').toString('base64'), headers: [{ name: 'A', value: '1' }] })

    const bin = continueOverrides(req, { ...req, bodyBase64: 'AQID' })
    expect(bin?.postData).toBe('AQID')

    const spaced = sanitizeInterceptFilter({ statusFilter: '>= 400, 200 - 204' })
    expect(shouldPause({ ...base, status: 404, filter: spaced })).toBe(true)
    expect(shouldPause({ ...base, status: 201, filter: spaced })).toBe(true)
    expect(shouldPause({ ...base, status: 302, filter: spaced })).toBe(false)

    const fallback = { status: 200, statusText: 'OK', headers: [], body: 'AQID', base64Encoded: true }
    expect(parseRawResponse('HTTP/1.1 200 OK\r\nX-A: 1\r\n\r\nAQID', fallback).base64Encoded).toBe(true)
    expect(parseRawResponse('HTTP/1.1 200 OK\r\n\r\n{"edited":true}', fallback).base64Encoded).toBe(false)
  })
})
