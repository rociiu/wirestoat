import http from 'node:http'
import { gzipSync } from 'node:zlib'
import type { AddressInfo } from 'node:net'
import { expect, it } from 'vitest'
import { sendRequest } from '../src/main/replay/httpClient'

it('rejects a compressed response at the decoded-byte limit', async () => {
  const packed = gzipSync(Buffer.alloc(8192, 'a'))
  const server = http.createServer((_req, res) => { res.setHeader('Content-Encoding', 'gzip'); res.end(packed) })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
    const result = await sendRequest({ method: 'GET', url, headers: [], body: '' }, { maxDecodedBytes: 1024 })
    expect(result.error).toMatch(/decoded-byte limit/)
    expect(result.response).toBeUndefined()
  } finally { await new Promise<void>((resolve) => server.close(() => resolve())) }
})

it('retains distinct binary bytes and full-body hashes', async () => {
  const server = http.createServer((req, res) => { res.setHeader('Content-Type', 'application/octet-stream'); res.end(Buffer.from(req.url === '/a' ? [0, 1] : [0, 2])) })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const a = await sendRequest({ method: 'GET', url: `${base}/a`, headers: [], body: '' })
    const b = await sendRequest({ method: 'GET', url: `${base}/b`, headers: [], body: '' })
    expect(a.response?.bodyBase64).toBe('AAE=')
    expect(a.response?.bodyHash).not.toBe(b.response?.bodyHash)
  } finally { await new Promise<void>((resolve) => server.close(() => resolve())) }
})
