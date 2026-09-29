import http from 'node:http'
import zlib from 'node:zlib'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { sendRequest } from '../src/main/replay/httpClient'

let server: http.Server
let base: string

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString()
      if (req.url === '/gzip') {
        res.writeHead(200, { 'content-type': 'application/json', 'content-encoding': 'gzip' })
        return res.end(zlib.gzipSync('{"zipped":true}'))
      }
      if (req.url === '/redirect') {
        res.writeHead(302, { location: '/gzip' })
        return res.end()
      }
      if (req.url === '/binary') {
        res.writeHead(200, { 'content-type': 'image/png' })
        return res.end(Buffer.from([1, 2, 3]))
      }
      if (req.url === '/slow') return
      res.writeHead(201, { 'content-type': 'application/json', 'set-cookie': ['a=1', 'b=2'] })
      res.end(JSON.stringify({ method: req.method, url: req.url, headers: req.headers, body }))
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => server.close())

describe('sendRequest', () => {
  it('sends method, headers and body exactly and reports timing/size', async () => {
    const r = await sendRequest({ method: 'POST', url: `${base}/api?x=1`, headers: [['X-Test', 'yes'], ['Content-Length', '999']], body: '{"name":"Alice"}' })
    expect(r.error).toBeUndefined()
    expect(r.response!.status).toBe(201)
    expect(r.response!.httpVersion).toBe('HTTP/1.1')
    expect(r.durationMs).toBeGreaterThan(0)
    const echo = JSON.parse(r.response!.body)
    expect(echo.method).toBe('POST')
    expect(echo.url).toBe('/api?x=1')
    expect(echo.headers['x-test']).toBe('yes')
    expect(echo.headers['content-length']).toBe('16')
    expect(echo.body).toBe('{"name":"Alice"}')
    expect(r.response!.size).toBe(r.response!.body.length)
    expect(r.response!.headers.filter(([k]) => k.toLowerCase() === 'set-cookie')).toHaveLength(2)
  })
  it('decompresses and does not follow redirects', async () => {
    expect((await sendRequest({ method: 'GET', url: `${base}/gzip`, headers: [['Accept-Encoding', 'gzip']], body: '' })).response!.body).toBe('{"zipped":true}')
    const red = await sendRequest({ method: 'GET', url: `${base}/redirect`, headers: [], body: '' })
    expect(red.response!.status).toBe(302)
  })
  it('placeholders binary bodies', async () => {
    const r = await sendRequest({ method: 'GET', url: `${base}/binary`, headers: [], body: '' })
    expect(r.response!.body).toContain('binary content, 3 bytes')
  })
  it('reports errors instead of throwing', async () => {
    expect((await sendRequest({ method: 'GET', url: 'not a url', headers: [], body: '' })).error).toMatch(/Invalid URL/)
    expect((await sendRequest({ method: 'GET', url: 'http://127.0.0.1:1/', headers: [], body: '' })).error).toMatch(/ECONNREFUSED/)
    expect((await sendRequest({ method: 'GET', url: `${base}/slow`, headers: [], body: '' }, { timeoutMs: 100 })).error).toMatch(/Timed out/)
    expect((await sendRequest({ method: 'GET', url: 'ftp://x/', headers: [], body: '' })).error).toMatch(/Unsupported/)
  })
})
