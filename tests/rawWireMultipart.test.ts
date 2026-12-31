import { describe, expect, it, vi } from 'vitest'
import { formatRawRequest, parseRawRequest, rawPathFromUrl } from '@shared/http'
import { buildMultipart, formatHexDump, parseMultipart, parseMultipartBody, sandboxHtmlPreview } from '@shared/multipart'
import { buildRawWireRequest, decodeChunkedBody, parseRawWireResponse } from '../src/main/replay/httpClient'
import { WirestoatDb } from '../src/main/db/database'
import { Controller } from '../src/main/controller'
import type { HttpEngine } from '../src/main/replay/engine'

vi.mock('electron', () => ({
  session: { fromPartition: () => ({ cookies: { get: async () => [] }, setProxy: async () => {} }) },
  dialog: {},
  BaseWindow: class {},
  BrowserWindow: class {},
  WebContentsView: class {},
  Menu: {},
  clipboard: {}
}))

describe('Raw-wire HTTP/1.1 request fidelity', () => {
  it('preserves un-normalized paths, header casing, order, and hop-by-hop headers', () => {
    expect(rawPathFromUrl('https://api.example.com/v1/../admin?x=1')).toBe('/v1/../admin?x=1')

    const parsed = parseRawRequest(
      'POST /api/../internal/check HTTP/1.1\nHost: vhost.internal\nX-Weird-Case: AbC\nTransfer-Encoding: identity\n\nhello=1',
      'https://target.example.com'
    )
    expect(parsed.rawPath).toBe('/api/../internal/check')
    expect(formatRawRequest(parsed)).toContain('POST /api/../internal/check HTTP/1.1')

    const wire = buildRawWireRequest(parsed, new URL('https://target.example.com/internal/check')).toString('utf8')
    expect(wire.startsWith('POST /api/../internal/check HTTP/1.1\r\n')).toBe(true)
    expect(wire).toContain('Host: vhost.internal\r\n')
    expect(wire).toContain('X-Weird-Case: AbC\r\n')
    expect(wire).toContain('Transfer-Encoding: identity\r\n')
    expect(wire).not.toContain('Content-Length:')
    expect(wire.endsWith('\r\n\r\nhello=1')).toBe(true)
  })

  it('decodes chunked HTTP/1.1 raw wire responses cleanly', async () => {
    const chunked = Buffer.from('5\r\nHello\r\n7\r\n, world\r\n0\r\n\r\n', 'utf8')
    expect(decodeChunkedBody(chunked).toString('utf8')).toBe('Hello, world')

    const rawRes = Buffer.from(
      'HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nHello\r\n0\r\n\r\n',
      'utf8'
    )
    const parsed = await parseRawWireResponse(rawRes, false, 1024 * 1024, 1024 * 1024)
    expect(parsed.error).toBeUndefined()
    expect(parsed.response?.status).toBe(200)
    expect(parsed.response?.body).toBe('Hello')
  })
})

describe('Multipart builder, Hex dump, and sandboxed HTML preview', () => {
  it('builds and round-trips multipart/form-data including binary file parts', () => {
    const built = buildMultipart(
      [
        { id: '1', name: 'title', value: 'hello' },
        { id: '2', name: 'avatar', value: '', filename: 'a.bin', contentType: 'application/octet-stream', base64: Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64') }
      ],
      'BOUND123'
    )
    expect(built.contentType).toBe('multipart/form-data; boundary=BOUND123')
    expect(built.bodyBase64).toBeDefined()
    const rawBuf = Buffer.from(built.bodyBase64!, 'base64')
    expect(rawBuf.includes(Buffer.from([0x89, 0x50, 0x4e, 0x47]))).toBe(true)

    // Byte-level round-trip preserves exact binary part bytes across tab switch & sibling field edits
    const reparsedBin = parseMultipartBody(built.body, built.contentType, built.bodyBase64)
    expect(reparsedBin).toHaveLength(2)
    expect(reparsedBin[0]).toMatchObject({ name: 'title', value: 'hello' })
    expect(reparsedBin[0].base64).toBeUndefined()
    expect(reparsedBin[1].base64).toBe(Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64'))
    const edited = buildMultipart([{ ...reparsedBin[0], value: 'updated' }, reparsedBin[1]], 'BOUND123')
    expect(edited.bodyBase64).toBeDefined()
    expect(Buffer.from(edited.bodyBase64!, 'base64').includes(Buffer.from([0x89, 0x50, 0x4e, 0x47]))).toBe(true)

    const textBuilt = buildMultipart([{ id: '1', name: 'k', value: 'v1' }], 'B2')
    expect(textBuilt.bodyBase64).toBeUndefined()
    const reparsed = parseMultipart(textBuilt.body, textBuilt.contentType)
    expect(reparsed).toHaveLength(1)
    expect(reparsed[0]).toMatchObject({ name: 'k', value: 'v1' })

    // Collision-free boundary, CRLF stripping in Content-Type, quoting non-token boundary, and preserving filename=""
    const colliding = buildMultipart(
      [{ id: '1', name: 'note', value: 'contains --MY=BOUND inside', filename: '', contentType: 'text/plain\r\nX-Evil: 1' }],
      'MY=BOUND'
    )
    expect(colliding.contentType).toMatch(/boundary="MY=BOUND_\d+"/)
    expect(colliding.body).toContain('filename=""')
    expect(colliding.body).not.toContain('\r\nX-Evil: 1')
    const parsedColliding = parseMultipart(colliding.body, colliding.contentType)
    expect(parsedColliding).toHaveLength(1)
    expect(parsedColliding[0]).toMatchObject({ name: 'note', value: 'contains --MY=BOUND inside', filename: '' })
  })

  it('formats 16-byte hex dumps and injects offline CSP into sandboxed HTML previews', () => {
    const hex = formatHexDump(new Uint8Array([0x48, 0x69, 0x00, 0xff]))
    expect(hex.dump).toContain('00000000  48 69 00 ff')
    expect(hex.dump).toContain('|Hi..|')
    expect(hex.totalBytes).toBe(4)

    const doc = sandboxHtmlPreview('<html><head><title>x</title></head><body><h1>Hi</h1></body></html>')
    expect(doc).toContain("default-src 'none'")
    expect(doc).toContain('<h1>Hi</h1>')
  })
})

describe('Repeater pre-request macro (CSRF/nonce refresh before send)', () => {
  it('runs preRequestSequenceId before resolving {{csrf}} and sending the request', async () => {
    const db = new WirestoatDb(':memory:')
    const seenRequests: Array<{ url: string; csrf?: string }> = []
    const engine: HttpEngine = {
      name: 'mock',
      async send(req) {
        if (req.url.endsWith('/csrf')) {
          return {
            durationMs: 5,
            response: { status: 200, statusText: 'OK', httpVersion: 'HTTP/1.1', headers: [], body: '{"csrf":"tok_fresh_99"}', truncated: false, size: 23, mimeType: 'application/json' }
          }
        }
        seenRequests.push({ url: req.url, csrf: req.headers.find(([k]) => k.toLowerCase() === 'x-csrf')?.[1] })
        return {
          durationMs: 5,
          response: { status: 200, statusText: 'OK', httpVersion: 'HTTP/1.1', headers: [], body: '{"saved":true}', truncated: false, size: 14, mimeType: 'application/json' }
        }
      }
    }
    try {
      const fakeUi: any = { isDestroyed: () => false, webContents: { isDestroyed: () => false, send: vi.fn(), isFocused: () => true, focus: () => {} } }
      const ctrl = new Controller(db, fakeUi, engine)
      ctrl.addScope('api.example.com', 'include')

      const seq = db.createSequence(ctrl.workspace.project.id, 'Get CSRF')
      db.updateSequence(seq.id, {
        steps: [
          {
            id: 'st1',
            name: 'Fetch token',
            request: { method: 'GET', url: 'https://api.example.com/csrf', headers: [], body: '' },
            extractions: [{ name: 'csrf', source: 'json', expr: 'csrf' }]
          }
        ]
      })

      const rep = await ctrl.createReplay({
        request: {
          method: 'POST',
          url: 'https://api.example.com/submit',
          headers: [['X-CSRF', '{{csrf}}']],
          body: '{}',
          options: { preRequestSequenceId: seq.id }
        }
      })

      const attempt = await ctrl.sendReplay(rep.id, rep.request)
      expect(seenRequests).toEqual([{ url: 'https://api.example.com/submit', csrf: 'tok_fresh_99' }])
      expect(attempt.appliedRules).toContain('Pre-request macro: Get CSRF')
      expect(attempt.response?.status).toBe(200)
    } finally {
      db.close()
    }
  })
})
