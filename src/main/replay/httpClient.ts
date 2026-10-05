import http from 'node:http'
import https from 'node:https'
import zlib from 'node:zlib'
import type { Header, ReplayRequestSnapshot, ReplayResponseSnapshot } from '@shared/types'
import { MAX_STORED_BODY_BYTES } from '@shared/types'
import { HOP_BY_HOP } from '@shared/http'

export interface SendOptions {
  timeoutMs?: number
  /** Hard cap on bytes read from the wire. */
  maxReadBytes?: number
  /** Cap on the body text kept on the snapshot (rest is dropped, `truncated` set). */
  maxBodyBytes?: number
  /** Abort the request mid-flight (e.g. when an Intruder run is stopped). */
  signal?: AbortSignal
}

export interface SendResult {
  response?: ReplayResponseSnapshot
  error?: string
  durationMs: number
}

const BINARY_MIME = /^(image|audio|video|font)\/|octet-stream|zip|pdf|wasm|protobuf/i

function decompress(buf: Buffer, encoding: string | undefined): Buffer {
  const enc = (encoding ?? '').toLowerCase().trim()
  try {
    if (enc === 'gzip' || enc === 'x-gzip') return zlib.gunzipSync(buf)
    if (enc === 'deflate') return zlib.inflateSync(buf)
    if (enc === 'br') return zlib.brotliDecompressSync(buf)
  } catch {
    /* fall through: show the raw bytes rather than failing the whole replay */
  }
  return buf
}

/**
 * Tracebit's own HTTP client for Replay. Deliberately low-level: it sends
 * exactly the headers it is given (no cookie jar, no redirect following, no
 * implicit headers except Content-Length) so tests are reproducible.
 * Speaks HTTP/1.1 only.
 */
export function sendRequest(req: ReplayRequestSnapshot, opts: SendOptions = {}): Promise<SendResult> {
  const { timeoutMs = 30_000, maxReadBytes = 20 * 1024 * 1024, maxBodyBytes = MAX_STORED_BODY_BYTES * 4, signal } = opts
  const started = performance.now()
  const elapsed = () => performance.now() - started

  return new Promise<SendResult>((resolve) => {
    if (signal?.aborted) return resolve({ error: 'Stopped', durationMs: 0 })
    let url: URL
    try {
      url = new URL(req.url)
    } catch {
      return resolve({ error: `Invalid URL: ${req.url}`, durationMs: 0 })
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return resolve({ error: `Unsupported protocol: ${url.protocol}`, durationMs: 0 })
    }

    const body = req.body ? Buffer.from(req.body, 'utf8') : undefined
    const headers: Record<string, string | string[]> = {}
    for (const [k, v] of req.headers) {
      const lower = k.toLowerCase()
      if (!k || HOP_BY_HOP.has(lower) || lower === 'content-length' || lower.startsWith(':')) continue
      const existing = headers[lower]
      headers[k] = existing === undefined ? v : Array.isArray(existing) ? [...existing, v] : [existing, v]
    }
    if (body) headers['Content-Length'] = String(body.length)
    else if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method.toUpperCase())) headers['Content-Length'] = '0'

    const lib = url.protocol === 'https:' ? https : http
    let settled = false
    const done = (r: Omit<SendResult, 'durationMs'>) => {
      if (settled) return
      settled = true
      if (signal) signal.removeEventListener('abort', onAbort)
      resolve({ ...r, durationMs: elapsed() })
    }
    const onAbort = () => {
      clientReq.destroy()
      done({ error: 'Stopped' })
    }

    const clientReq = lib.request(
      url,
      { method: req.method.toUpperCase(), headers, agent: false, timeout: timeoutMs },
      (res) => {
        const chunks: Buffer[] = []
        let read = 0
        let cutOff = false
        res.on('data', (c: Buffer) => {
          read += c.length
          chunks.push(c)
          if (read > maxReadBytes) {
            cutOff = true
            res.destroy()
          }
        })
        const finish = () => {
          const raw = Buffer.concat(chunks)
          const respHeaders: Header[] = []
          for (let i = 0; i < res.rawHeaders.length; i += 2) respHeaders.push([res.rawHeaders[i], res.rawHeaders[i + 1]])
          const encoding = res.headers['content-encoding'] as string | undefined
          const decoded = cutOff ? raw : decompress(raw, encoding)
          const mimeType = String(res.headers['content-type'] ?? '').split(';')[0].trim()
          const isBinary = BINARY_MIME.test(mimeType)
          let text = isBinary ? `[binary content, ${decoded.length} bytes]` : decoded.toString('utf8')
          let truncated = cutOff
          if (!isBinary && decoded.length > maxBodyBytes) {
            text = decoded.subarray(0, maxBodyBytes).toString('utf8')
            truncated = true
          }
          done({
            response: {
              status: res.statusCode ?? 0,
              statusText: res.statusMessage ?? '',
              httpVersion: `HTTP/${res.httpVersion}`,
              headers: respHeaders,
              body: text,
              truncated,
              size: decoded.length,
              mimeType
            }
          })
        }
        res.on('end', finish)
        res.on('close', () => cutOff && finish())
        res.on('error', (e) => (cutOff ? finish() : done({ error: e.message })))
      }
    )
    clientReq.on('timeout', () => {
      clientReq.destroy()
      done({ error: `Timed out after ${timeoutMs / 1000}s` })
    })
    clientReq.on('error', (e: NodeJS.ErrnoException) => done({ error: e.code ? `${e.code}: ${e.message}` : e.message }))
    if (signal) signal.addEventListener('abort', onAbort, { once: true })
    if (body) clientReq.write(body)
    clientReq.end()
  })
}
