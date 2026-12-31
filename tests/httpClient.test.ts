import http from 'node:http'
import net, { type AddressInfo } from 'node:net'
import { deflateRawSync, gzipSync } from 'node:zlib'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { parseRawWireResponse, sendRequest } from '../src/main/replay/httpClient'

// A server that never responds, so a request only ends when aborted (or times out).
let server: http.Server
let baseUrl: string

beforeAll(async () => {
  server = http.createServer(() => {
    /* hold the connection open: never write a response */
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  baseUrl = `http://127.0.0.1:${port}/`
})

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())))

const request = (): Parameters<typeof sendRequest>[0] => ({ method: 'GET', url: baseUrl, headers: [], body: '' })

describe('sendRequest abort', () => {
  it('resolves immediately when the signal is already aborted', async () => {
    const controller = new AbortController()
    controller.abort()
    const res = await sendRequest(request(), { signal: controller.signal })
    expect(res.error).toBe('Stopped')
    expect(res.response).toBeUndefined()
  })

  it('aborts a request in flight instead of waiting for the timeout', async () => {
    const controller = new AbortController()
    const started = Date.now()
    const pending = sendRequest(request(), { signal: controller.signal, timeoutMs: 30_000 })
    setTimeout(() => controller.abort(), 20)
    const res = await pending
    expect(res.error).toBe('Stopped')
    // Returned well before the 30s timeout — i.e. the abort actually interrupted it.
    expect(Date.now() - started).toBeLessThan(2000)
  })
})

describe('httpClient decompression and raw-wire framing', () => {
  it('succeeds on empty compressed responses (HEAD, 204, 304) and raw-deflate bodies', async () => {
    const srv = http.createServer((req, res) => {
      if (req.url === '/head') {
        res.writeHead(200, { 'Content-Encoding': 'gzip', 'Content-Length': '42' })
        res.end()
        return
      }
      if (req.url === '/204') {
        res.writeHead(204, { 'Content-Encoding': 'br' })
        res.end()
        return
      }
      if (req.url === '/raw-deflate') {
        res.writeHead(200, { 'Content-Encoding': 'deflate', 'Content-Type': 'text/plain' })
        res.end(deflateRawSync(Buffer.from('raw-deflate-ok')))
        return
      }
      res.writeHead(200, { 'Content-Encoding': 'gzip', 'Content-Type': 'text/plain' })
      res.end(gzipSync(Buffer.from('A'.repeat(20000))))
    })
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve))
    const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`
    try {
      const headRes = await sendRequest({ method: 'HEAD', url: `${base}/head`, headers: [], body: '' })
      expect(headRes.error).toBeUndefined()
      expect(headRes.response?.status).toBe(200)
      expect(headRes.response?.body).toBe('')

      const noContentRes = await sendRequest({ method: 'GET', url: `${base}/204`, headers: [], body: '' })
      expect(noContentRes.error).toBeUndefined()
      expect(noContentRes.response?.status).toBe(204)

      const deflateRes = await sendRequest({ method: 'GET', url: `${base}/raw-deflate`, headers: [], body: '' })
      expect(deflateRes.error).toBeUndefined()
      expect(deflateRes.response?.body).toBe('raw-deflate-ok')

      // Truncated compressed response (cutOff) keeps status/headers instead of discarding everything
      const truncRes = await sendRequest({ method: 'GET', url: `${base}/big`, headers: [], body: '' }, { maxReadBytes: 32 })
      expect(truncRes.error).toBeUndefined()
      expect(truncRes.response?.status).toBe(200)
      expect(truncRes.response?.truncated).toBe(true)
    } finally {
      srv.closeAllConnections()
      await new Promise<void>((resolve) => srv.close(() => resolve()))
    }
  })

  it('handles raw-wire 100 Continue, chunked payload containing 0-CRLF-CRLF, trailers, and empty Content-Length', async () => {
    const payloadWithSentinel = 'before\r\n0\r\n\r\nafter'
    const hexLen = Buffer.byteLength(payloadWithSentinel).toString(16)
    const rawSrv = net.createServer((sock) => {
      sock.once('data', () => {
        sock.write(
          'HTTP/1.1 100 Continue\r\n\r\n' +
            'HTTP/1.1 200 OK\r\n' +
            'Content-Type: text/plain\r\n' +
            'Transfer-Encoding: chunked\r\n\r\n' +
            `${hexLen};ext=1\r\n${payloadWithSentinel}\r\n` +
            '0;last=1\r\nX-Trailer: yes\r\n\r\n'
        )
        // Keep socket open briefly to verify framing terminates cleanly without waiting for EOF/timeout
      })
    })
    await new Promise<void>((resolve) => rawSrv.listen(0, '127.0.0.1', resolve))
    const port = (rawSrv.address() as AddressInfo).port
    try {
      const res = await sendRequest(
        { method: 'POST', url: `http://127.0.0.1:${port}/raw`, headers: [['Connection', 'keep-alive']], body: 'hi', options: { rawWire: true } },
        { timeoutMs: 2000 }
      )
      expect(res.error).toBeUndefined()
      expect(res.response?.status).toBe(200)
      expect(res.response?.body).toBe(payloadWithSentinel)
    } finally {
      await new Promise<void>((resolve) => rawSrv.close(() => resolve()))
    }

    // Empty Content-Length header must not wipe the body
    const parsed = await parseRawWireResponse(
      Buffer.from('HTTP/1.1 200 OK\r\nContent-Length:\r\n\r\nhello'),
      false,
      1024 * 1024,
      1024 * 1024
    )
    expect(parsed.response?.body).toBe('hello')
  })
})
