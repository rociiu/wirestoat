import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { sendRequest } from '../src/main/replay/httpClient'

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
