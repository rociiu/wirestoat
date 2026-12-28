import { describe, expect, it, vi } from 'vitest'
import { filterRequests } from '@shared/filter'
import { findTextMatches, highlightSearchMatches } from '../src/renderer/src/lib/highlight'
import { WirestoatDb } from '../src/main/db/database'
import { Controller } from '../src/main/controller'
import { makeRequest } from './helpers'

vi.mock('electron', () => ({
  session: { fromPartition: () => ({ cookies: { get: async () => [] }, setProxy: async () => {} }) },
  dialog: {},
  BaseWindow: class {},
  BrowserWindow: class {},
  WebContentsView: class {},
  Menu: {},
  clipboard: {}
}))

describe('Request body filtering & indexing', () => {
  it('supports body: clause and indexes postData in free-text Traffic search', () => {
    const r1 = makeRequest({
      id: 'r1',
      method: 'POST',
      url: 'https://api.example.com/v1/transfer',
      postData: '{"accountId":"acct_9981","amount":500}',
      hasPostData: true
    })
    const r2 = makeRequest({
      id: 'r2',
      method: 'GET',
      url: 'https://api.example.com/v1/status'
    })
    expect(filterRequests([r1, r2], { query: 'body:acct_9981', quick: 'all', onlyInScope: false }).map((r) => r.id)).toEqual(['r1'])
    expect(filterRequests([r1, r2], { query: 'acct_9981', quick: 'all', onlyInScope: false }).map((r) => r.id)).toEqual(['r1'])
    expect(filterRequests([r1, r2], { query: '-body:acct_9981', quick: 'all', onlyInScope: false }).map((r) => r.id)).toEqual(['r2'])
  })
})

describe('In-pane Find helpers', () => {
  it('finds plain text and regex matches safely and escapes HTML in highlighted output', () => {
    const text = '<b>token=abc</b> and token=ABC'
    const ci = findTextMatches(text, 'token=', { caseSensitive: false })
    expect(ci.ranges).toHaveLength(2)
    const cs = findTextMatches(text, 'token=ABC', { caseSensitive: true })
    expect(cs.ranges).toHaveLength(1)

    const rx = findTextMatches(text, 'token=[a-z]+', { regex: true, caseSensitive: false })
    expect(rx.ranges).toHaveLength(2)

    // Invalid regex does not throw
    const bad = findTextMatches(text, '[unclosed', { regex: true })
    expect(bad.error).toBeDefined()
    expect(bad.ranges).toEqual([])

    // Escapes raw HTML tags safely
    const html = highlightSearchMatches(text, ci.ranges, 1)
    expect(html).toContain('&lt;b&gt;<mark class="find-hit">token=</mark>')
    expect(html).toContain('<mark class="find-hit active" data-find-active="1">token=</mark>')
    expect(html).not.toContain('<b>')
  })
})

describe('Deep body search (Controller.searchBodies)', () => {
  it('searches request bodies, response bodies, and headers with where tags and higher limit', () => {
    const db = new WirestoatDb(':memory:')
    try {
      const fakeUi: any = { isDestroyed: () => false, webContents: { isDestroyed: () => false, send: vi.fn(), isFocused: () => true, focus: () => {} } }
      const ctrl = new Controller(db, fakeUi)
      const req = makeRequest({
        id: 'req-deep-1',
        method: 'POST',
        url: 'https://api.example.com/echo',
        headers: [['X-Trace-Marker', 'canary-hdr']],
        postData: '{"needle":"canary-shared","input":"canary-req"}',
        hasPostData: true,
        finished: true,
        response: { status: 200, statusText: 'OK', protocol: 'HTTP/1.1', headers: [['X-Echo', 'canary-hdr']], mimeType: 'application/json', fromCache: false }
      })
      ctrl.traffic.upsert(req)
      ;(ctrl as any).bodies.set(req.id, { body: '{"echo":"canary-shared","out":"canary-res"}', base64Encoded: false, size: 42, truncated: false }, 42)

      // Match in BOTH request body and response body returns both hits tagged by where
      const shared = ctrl.searchBodies('canary-shared')
      expect(shared.map((h) => h.where).sort()).toEqual(['request', 'response'])

      // Request-only match
      const reqOnly = ctrl.searchBodies('canary-req')
      expect(reqOnly).toHaveLength(1)
      expect(reqOnly[0].where).toBe('request')

      // Regex match across headers
      const hdrOnly = ctrl.searchBodies('/canary-h[a-z]+/i')
      expect(hdrOnly).toHaveLength(1)
      expect(hdrOnly[0].where).toBe('header')
    } finally {
      db.close()
    }
  })
})
