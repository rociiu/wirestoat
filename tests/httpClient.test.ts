import http from 'node:http'
import net, { type AddressInfo } from 'node:net'
import { deflateRawSync, gzipSync } from 'node:zlib'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadClientTlsFromSettings, openProxyTunnel, parseRawWireResponse, sendRequest, shouldBypassProxy } from '../src/main/replay/httpClient'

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

  it('prevents decoupled-target redirect credential leaks, fixes <local> IPv6 bypass, keeps HEAD on 303, and rejects SOCKS5 length overflow', async () => {
    // Public IPv6 must NOT match <local>, while ::1 and single-label hosts do
    expect(shouldBypassProxy('2606:4700::1', '<local>')).toBe(false)
    expect(shouldBypassProxy('[2606:4700::1]', '<local>')).toBe(false)
    expect(shouldBypassProxy('::1', '<local>')).toBe(true)
    expect(shouldBypassProxy('intranet', '<local>')).toBe(true)

    // SOCKS5 rejects >255 byte hostnames and unsupported proxy protocols
    await expect(openProxyTunnel(new URL('socks5://127.0.0.1:1080'), `${'a'.repeat(260)}.test`, 80, 1000)).rejects.toThrow(/255-byte/)
    await expect(openProxyTunnel(new URL('socks4://127.0.0.1:1080'), 'example.com', 80, 1000)).rejects.toThrow(/Unsupported upstream proxy protocol/)

    // Decoupled target redirect strips cookies/auth when leaving target; HEAD stays HEAD on 303
    let hop2Auth: string | undefined
    let hop2Cookie: string | undefined
    let hop2Method: string | undefined
    const realOrigin = http.createServer((req, res) => {
      hop2Auth = req.headers.authorization
      hop2Cookie = req.headers.cookie
      hop2Method = req.method
      res.writeHead(200)
      res.end()
    })
    const staging = http.createServer((_req, res) => {
      res.writeHead(303, { Location: '/next' })
      res.end()
    })
    await Promise.all([
      new Promise<void>((r) => realOrigin.listen(0, '127.0.0.1', r)),
      new Promise<void>((r) => staging.listen(0, '127.0.0.1', r))
    ])
    const realPort = (realOrigin.address() as AddressInfo).port
    const stagingPort = (staging.address() as AddressInfo).port
    try {
      const res = await sendRequest(
        {
          method: 'HEAD',
          url: `http://127.0.0.1:${realPort}/start`,
          target: { protocol: 'http:', host: '127.0.0.1', port: stagingPort },
          headers: [
            ['Authorization', 'Bearer staging-secret'],
            ['Cookie', 'sid=staging']
          ],
          body: '',
          options: { followRedirects: true }
        }
      )
      expect(res.error).toBeUndefined()
      expect(res.response?.status).toBe(200)
      expect(hop2Method).toBe('HEAD')
      expect(hop2Auth).toBeUndefined()
      expect(hop2Cookie).toBeUndefined()
    } finally {
      realOrigin.closeAllConnections()
      staging.closeAllConnections()
      await Promise.all([
        new Promise<void>((r) => realOrigin.close(() => r())),
        new Promise<void>((r) => staging.close(() => r()))
      ])
    }
  })

  it('rejects non-file/oversized mTLS paths, clears cache when disabled, and fails fast on premature HTTP/1 close', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'wirestoat-mtls-'))
    try {
      expect(() =>
        loadClientTlsFromSettings({ clientPfxPath: dir, clientCertPath: '', clientKeyPath: '', clientCertPassphrase: '' })
      ).toThrow(/regular file/)
      const cert = join(dir, 'c.pem')
      const key = join(dir, 'k.key')
      writeFileSync(cert, 'CERT-DATA')
      writeFileSync(key, 'KEY-DATA')
      expect(loadClientTlsFromSettings({ clientPfxPath: '', clientCertPath: cert, clientKeyPath: key, clientCertPassphrase: '' })?.cert).toBeDefined()
      expect(loadClientTlsFromSettings({ clientPfxPath: '', clientCertPath: '', clientKeyPath: '', clientCertPassphrase: '' })).toBeUndefined()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }

    // Server sends headers claiming Content-Length: 1000 then destroys the socket mid-body.
    const rawSrv = net.createServer((sock) => {
      sock.once('data', () => {
        sock.write('HTTP/1.1 200 OK\r\nContent-Length: 1000\r\n\r\npartial')
        sock.destroy()
      })
    })
    await new Promise<void>((r) => rawSrv.listen(0, '127.0.0.1', r))
    const port = (rawSrv.address() as AddressInfo).port
    try {
      const started = Date.now()
      const res = await sendRequest({
        method: 'GET',
        url: `http://127.0.0.1:${port}/cut`,
        headers: [],
        body: ''
      }, { timeoutMs: 5000 })
      expect(Date.now() - started).toBeLessThan(2000)
      expect(res.error).toBeDefined()
    } finally {
      await new Promise<void>((r) => rawSrv.close(() => r()))
    }
  })
})
