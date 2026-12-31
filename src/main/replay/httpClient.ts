import { readFileSync, statSync } from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import http2 from 'node:http2'
import net from 'node:net'
import tls from 'node:tls'
import zlib from 'node:zlib'
import { createHash } from 'node:crypto'
import type { Header, NetworkSettings, RedirectHop, ReplayRequestSnapshot, ReplayResponseSnapshot } from '@shared/types'
import { MAX_STORED_BODY_BYTES } from '@shared/types'
import { getHeader, getHeaders, HOP_BY_HOP, rawPathFromUrl } from '@shared/http'
import { isAuthHeader } from '@shared/identity'

/** Optional mTLS client certificate material loaded from PEM files or a PKCS#12 (.p12/.pfx) bundle. */
export interface ClientTlsCredentials {
  cert?: Buffer | string
  key?: Buffer | string
  pfx?: Buffer
  passphrase?: string
}

let cachedClientTls: { key: string; creds: ClientTlsCredentials } | null = null
const MAX_CLIENT_TLS_FILE_BYTES = 5 * 1024 * 1024

function statRegularCertFile(filePath: string, label: string): number {
  const info = statSync(filePath)
  if (!info.isFile()) throw new Error(`${label} must be a regular file`)
  if (info.size > MAX_CLIENT_TLS_FILE_BYTES) throw new Error(`${label} exceeds the 5 MB limit`)
  return info.mtimeMs
}

/** Load configured mTLS client credentials from disk (mtime-cached), or return undefined when not configured. */
export function loadClientTlsFromSettings(
  net: Pick<NetworkSettings, 'clientCertPath' | 'clientKeyPath' | 'clientPfxPath' | 'clientCertPassphrase'>
): ClientTlsCredentials | undefined {
  const pfxPath = net.clientPfxPath?.trim()
  const certPath = net.clientCertPath?.trim()
  const keyPath = net.clientKeyPath?.trim()
  const passphrase = net.clientCertPassphrase || undefined
  if (pfxPath) {
    const mtime = statRegularCertFile(pfxPath, 'mTLS PKCS#12 bundle')
    const cacheKey = `pfx:${pfxPath}:${mtime}:${passphrase ?? ''}`
    if (cachedClientTls?.key === cacheKey) return cachedClientTls.creds
    const creds: ClientTlsCredentials = { pfx: readFileSync(pfxPath), ...(passphrase ? { passphrase } : {}) }
    cachedClientTls = { key: cacheKey, creds }
    return creds
  }
  if (certPath || keyPath) {
    if (!certPath || !keyPath) throw new Error('mTLS PEM requires both a client certificate path and a private key path')
    const cm = statRegularCertFile(certPath, 'mTLS client certificate')
    const km = statRegularCertFile(keyPath, 'mTLS private key')
    const cacheKey = `pem:${certPath}:${cm}:${keyPath}:${km}:${passphrase ?? ''}`
    if (cachedClientTls?.key === cacheKey) return cachedClientTls.creds
    const creds: ClientTlsCredentials = {
      cert: readFileSync(certPath),
      key: readFileSync(keyPath),
      ...(passphrase ? { passphrase } : {})
    }
    cachedClientTls = { key: cacheKey, creds }
    return creds
  }
  // Clear cached private key material once mTLS is disabled.
  cachedClientTls = null
  return undefined
}

function tlsClientOpts(c?: ClientTlsCredentials): Partial<tls.ConnectionOptions> {
  if (!c) return {}
  return {
    ...(c.pfx ? { pfx: c.pfx } : {}),
    ...(c.cert ? { cert: c.cert } : {}),
    ...(c.key ? { key: c.key } : {}),
    ...(c.passphrase ? { passphrase: c.passphrase } : {})
  }
}

export interface SendOptions {
  timeoutMs?: number
  /** Hard cap on bytes read from the wire. */
  maxReadBytes?: number
  /** Hard decoded-byte limit, enforced by the asynchronous decompressor. */
  maxDecodedBytes?: number
  /** Cap on the body text kept on the snapshot (rest is dropped, `truncated` set). */
  maxBodyBytes?: number
  /** Abort the request mid-flight (e.g. when an Intruder run or Repeater send is stopped). */
  signal?: AbortSignal
  /** Allow self-signed / expired / mismatched TLS certificates (e.g. staging targets). */
  ignoreTlsErrors?: boolean
  /** Follow 3xx redirects up to `maxRedirects`. */
  followRedirects?: boolean
  maxRedirects?: number
  /** Prefer HTTP/2 over TLS (ALPN h2). */
  http2?: boolean
  /** Send over a raw TCP/TLS HTTP/1.1 socket preserving exact request-target, header casing/order, and hop-by-hop headers. */
  rawWire?: boolean
  /** Upstream proxy URL: http://host:port, https://host:port, or socks5://host:port. */
  upstreamProxy?: string
  /** Comma-separated hostnames that bypass `upstreamProxy`. */
  proxyBypass?: string
  /** Optional mTLS client certificate credentials for HTTPS targets. */
  clientTls?: ClientTlsCredentials
  /** Optional default User-Agent header applied when the request does not already set one. */
  defaultUserAgent?: string
  /** Optional scope check before following any 3xx redirect target. Returning false stops redirecting safely. */
  canFollowUrl?: (url: string) => boolean
  /** Additional custom auth header names to strip on cross-origin redirects. */
  customAuthHeaders?: string[]
  /** Optional hook called on each 3xx hop so callers (e.g. Sequences cookie jar) can observe Set-Cookie and adjust next headers. */
  onRedirectHop?: (res: ReplayResponseSnapshot, currentUrl: string, nextUrl: URL, nextHeaders: Header[]) => Header[]
}

export interface SendResult {
  response?: ReplayResponseSnapshot
  error?: string
  durationMs: number
}

const BINARY_MIME = /^(image|audio|video|font)\/|octet-stream|zip|pdf|wasm|protobuf/i
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

async function decompressOnce(buf: Buffer, enc: string, maxOutputLength: number): Promise<Buffer> {
  if (enc === 'br') {
    return new Promise((resolve, reject) => {
      zlib.brotliDecompress(buf, { maxOutputLength }, (error, output) => (error ? reject(error) : resolve(output)))
    })
  }
  if (enc === 'deflate') {
    return new Promise((resolve, reject) => {
      zlib.inflate(buf, { maxOutputLength }, (error, output) => {
        if (!error) return resolve(output)
        // RFC 1951 raw deflate fallback when server omits zlib header wrapper.
        zlib.inflateRaw(buf, { maxOutputLength }, (rawErr, rawOut) => (rawErr ? reject(error) : resolve(rawOut)))
      })
    })
  }
  if (enc === 'gzip' || enc === 'x-gzip') {
    return new Promise((resolve, reject) => {
      zlib.gunzip(buf, { maxOutputLength }, (error, output) => (error ? reject(error) : resolve(output)))
    })
  }
  return buf
}

async function decompress(buf: Buffer, encodingHeaders: string[], maxOutputLength: number): Promise<Buffer> {
  if (buf.length === 0) return buf
  const encodings = encodingHeaders
    .flatMap((h) => h.split(','))
    .map((e) => e.trim().toLowerCase())
    .filter((e) => e && e !== 'identity')
  let out = buf
  // Content-Encoding tokens are applied in order, so decode in reverse order (RFC 9110 §8.4).
  for (let i = encodings.length - 1; i >= 0; i--) {
    const enc = encodings[i]
    if (enc === 'gzip' || enc === 'x-gzip' || enc === 'deflate' || enc === 'br') {
      out = await decompressOnce(out, enc, maxOutputLength)
    }
  }
  if (out.length > maxOutputLength) throw new Error('Decoded response exceeds the byte limit')
  return out
}

function unbracketHost(host: string): string {
  return host.replace(/^\[|\]$/g, '')
}

function formatHostPort(host: string, port?: number): string {
  const bare = unbracketHost(host)
  const formatted = bare.includes(':') ? `[${bare}]` : bare
  return port !== undefined ? `${formatted}:${port}` : formatted
}

function safeDecodeUriComponent(s: string): string {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

function isLocalHost(host: string): boolean {
  const h = unbracketHost(host).toLowerCase()
  if (!h) return false
  if (h === 'localhost' || h.endsWith('.localhost')) return true
  const ipVer = net.isIP(h)
  if (ipVer === 4) return h.startsWith('127.')
  if (ipVer === 6) return h === '::1' || h.startsWith('fe80:') || h.startsWith('fc') || h.startsWith('fd')
  return !h.includes('.')
}

export function shouldBypassProxy(host: string, bypassList: string | undefined): boolean {
  if (!bypassList) return false
  const h = unbracketHost(host).toLowerCase()
  for (const raw of bypassList.split(/[,\s;]+/)) {
    const entry = unbracketHost(raw.trim()).toLowerCase()
    if (!entry) continue
    if (entry === '*') return true
    if (entry === '<local>') {
      if (isLocalHost(h)) return true
      continue
    }
    if (entry.startsWith('*.') && (h === entry.slice(2) || h.endsWith(entry.slice(1)))) return true
    if (h === entry) return true
  }
  return false
}

const SUPPORTED_PROXY_PROTOCOLS = new Set(['http:', 'https:', 'socks5:', 'socks5h:'])

function ipv6ToBytes(ip: string): Buffer | null {
  const clean = unbracketHost(ip).split('%')[0]
  const halves = clean.split('::')
  if (halves.length > 2) return null
  const parsePart = (part: string): number[] | null => {
    if (!part) return []
    const segs = part.split(':')
    const out: number[] = []
    for (let i = 0; i < segs.length; i++) {
      const seg = segs[i]
      if (seg.includes('.') && i === segs.length - 1) {
        const octs = seg.split('.').map(Number)
        if (octs.length !== 4 || octs.some((o) => !Number.isInteger(o) || o < 0 || o > 255)) return null
        out.push((octs[0] << 8) | octs[1], (octs[2] << 8) | octs[3])
      } else {
        if (!/^[0-9a-fA-F]{1,4}$/.test(seg)) return null
        out.push(parseInt(seg, 16))
      }
    }
    return out
  }
  const left = parsePart(halves[0])
  const right = halves.length === 2 ? parsePart(halves[1]) : []
  if (!left || !right) return null
  const missing = 8 - (left.length + right.length)
  if ((halves.length === 1 && missing !== 0) || (halves.length === 2 && missing < 1)) return null
  const groups = halves.length === 2 ? [...left, ...Array<number>(missing).fill(0), ...right] : left
  const buf = Buffer.alloc(16)
  for (let i = 0; i < 8; i++) buf.writeUInt16BE(groups[i], i * 2)
  return buf
}

/** Establish a TCP tunnel through an HTTP CONNECT or SOCKS5 upstream proxy. */
export async function openProxyTunnel(
  proxyUrl: URL,
  destHost: string,
  destPort: number,
  timeoutMs: number,
  signal?: AbortSignal,
  ignoreTlsErrors = false
): Promise<net.Socket> {
  if (signal?.aborted) throw new Error('Stopped')
  if (!SUPPORTED_PROXY_PROTOCOLS.has(proxyUrl.protocol)) {
    throw new Error(`Unsupported upstream proxy protocol: ${proxyUrl.protocol}`)
  }
  const proxyHost = unbracketHost(proxyUrl.hostname)
  const proxyPort = proxyUrl.port ? Number(proxyUrl.port) : proxyUrl.protocol === 'https:' ? 443 : proxyUrl.protocol.startsWith('socks') ? 1080 : 8080
  const cleanDestHost = unbracketHost(destHost)

  if (proxyUrl.protocol === 'socks5:' || proxyUrl.protocol === 'socks5h:') {
    const user = safeDecodeUriComponent(proxyUrl.username || '')
    const pass = safeDecodeUriComponent(proxyUrl.password || '')
    const uBuf = Buffer.from(user, 'utf8')
    const pBuf = Buffer.from(pass, 'utf8')
    if (uBuf.length > 255 || pBuf.length > 255) {
      throw new Error('SOCKS5 proxy credentials exceed the 255-byte protocol limit')
    }
    const ipVer = net.isIP(cleanDestHost)
    const hostBuf = Buffer.from(cleanDestHost, 'utf8')
    if (ipVer === 0 && hostBuf.length > 255) {
      throw new Error('Destination hostname exceeds the 255-byte SOCKS5 protocol limit')
    }
    return new Promise((resolve, reject) => {
      const socket = net.connect({ host: proxyHost, port: proxyPort })
      let stage: 'greeting' | 'auth' | 'connect' = 'greeting'
      let buf = Buffer.alloc(0)
      const hasAuth = uBuf.length > 0 || pBuf.length > 0
      const cleanup = () => {
        socket.removeListener('data', onData)
        socket.removeListener('error', onErr)
        socket.removeListener('close', onClose)
        socket.removeListener('end', onClose)
        socket.removeListener('timeout', onTimeout)
        signal?.removeEventListener('abort', onAbort)
      }
      const fail = (err: Error) => {
        cleanup()
        socket.destroy()
        reject(err)
      }
      const onErr = (err: Error) => fail(err)
      const onClose = () => fail(new Error('Upstream SOCKS5 proxy closed connection during handshake'))
      const onTimeout = () => fail(new Error('Upstream SOCKS5 proxy timed out'))
      const onAbort = () => fail(new Error('Stopped'))
      socket.setTimeout(timeoutMs)
      socket.on('error', onErr)
      socket.on('close', onClose)
      socket.on('end', onClose)
      socket.on('timeout', onTimeout)
      signal?.addEventListener('abort', onAbort, { once: true })

      const sendConnect = () => {
        stage = 'connect'
        let req: Buffer
        if (ipVer === 4) {
          req = Buffer.alloc(10)
          req[0] = 0x05
          req[1] = 0x01
          req[2] = 0x00
          req[3] = 0x01 // IPv4
          const octs = cleanDestHost.split('.').map(Number)
          for (let i = 0; i < 4; i++) req[4 + i] = octs[i]
          req.writeUInt16BE(destPort, 8)
        } else if (ipVer === 6) {
          const v6 = ipv6ToBytes(cleanDestHost)
          if (!v6) return fail(new Error(`Invalid IPv6 destination: ${cleanDestHost}`))
          req = Buffer.alloc(22)
          req[0] = 0x05
          req[1] = 0x01
          req[2] = 0x00
          req[3] = 0x04 // IPv6
          v6.copy(req, 4)
          req.writeUInt16BE(destPort, 20)
        } else {
          req = Buffer.alloc(7 + hostBuf.length)
          req[0] = 0x05
          req[1] = 0x01 // CONNECT
          req[2] = 0x00
          req[3] = 0x03 // DOMAINNAME
          req[4] = hostBuf.length
          hostBuf.copy(req, 5)
          req.writeUInt16BE(destPort, 5 + hostBuf.length)
        }
        socket.write(req)
      }

      const onData = (chunk: Buffer) => {
        buf = Buffer.concat([buf, chunk])
        if (stage === 'greeting') {
          if (buf.length < 2) return
          if (buf[0] !== 0x05) return fail(new Error('Invalid SOCKS5 proxy response'))
          const method = buf[1]
          buf = buf.subarray(2)
          if (method === 0x00) {
            sendConnect()
          } else if (method === 0x02 && hasAuth) {
            stage = 'auth'
            const authReq = Buffer.concat([Buffer.from([0x01, uBuf.length]), uBuf, Buffer.from([pBuf.length]), pBuf])
            socket.write(authReq)
          } else {
            return fail(new Error('SOCKS5 proxy rejected authentication method'))
          }
        } else if (stage === 'auth') {
          if (buf.length < 2) return
          if (buf[0] !== 0x01 || buf[1] !== 0x00) return fail(new Error('SOCKS5 proxy authentication failed'))
          buf = buf.subarray(2)
          sendConnect()
        } else if (stage === 'connect') {
          if (buf.length < 4) return
          if (buf[0] !== 0x05 || buf[1] !== 0x00) return fail(new Error(`SOCKS5 CONNECT failed (code ${buf[1]})`))
          const atyp = buf[3]
          if (atyp !== 0x01 && atyp !== 0x03 && atyp !== 0x04) return fail(new Error(`Unsupported SOCKS5 address type (${atyp})`))
          const need = atyp === 0x01 ? 10 : atyp === 0x04 ? 22 : buf.length < 5 ? Infinity : 7 + buf[4]
          if (buf.length < need) return
          const extra = buf.length > need ? Buffer.from(buf.subarray(need)) : null
          cleanup()
          socket.setTimeout(0)
          if (extra && extra.length) socket.unshift(extra)
          resolve(socket)
        }
      }

      socket.on('data', onData)
      socket.once('connect', () => {
        socket.write(hasAuth ? Buffer.from([0x05, 0x02, 0x00, 0x02]) : Buffer.from([0x05, 0x01, 0x00]))
      })
    })
  }

  // HTTP / HTTPS proxy CONNECT tunnel
  return new Promise((resolve, reject) => {
    const authHeader =
      proxyUrl.username || proxyUrl.password
        ? `Basic ${Buffer.from(`${safeDecodeUriComponent(proxyUrl.username)}:${safeDecodeUriComponent(proxyUrl.password)}`).toString('base64')}`
        : undefined
    const authority = formatHostPort(cleanDestHost, destPort)
    const lib = proxyUrl.protocol === 'https:' ? https : http
    const connectReq = lib.request({
      host: proxyHost,
      port: proxyPort,
      method: 'CONNECT',
      path: authority,
      headers: {
        Host: authority,
        ...(authHeader ? { 'Proxy-Authorization': authHeader } : {})
      },
      timeout: timeoutMs,
      ...(proxyUrl.protocol === 'https:' ? { rejectUnauthorized: !ignoreTlsErrors } : {})
    })
    const onAbort = () => {
      connectReq.destroy()
      reject(new Error('Stopped'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    connectReq.on('connect', (res, socket, head) => {
      signal?.removeEventListener('abort', onAbort)
      if (res.statusCode !== 200) {
        socket.destroy()
        return reject(new Error(`Upstream proxy CONNECT failed (${res.statusCode})`))
      }
      if (head && head.length) socket.unshift(head)
      resolve(socket)
    })
    connectReq.on('timeout', () => {
      signal?.removeEventListener('abort', onAbort)
      connectReq.destroy()
      reject(new Error('Upstream proxy CONNECT timed out'))
    })
    connectReq.on('error', (err) => {
      signal?.removeEventListener('abort', onAbort)
      reject(err)
    })
    connectReq.end()
  })
}

function resolveDestination(req: ReplayRequestSnapshot, url: URL): { protocol: 'http:' | 'https:'; host: string; port: number } {
  const protocol = req.target?.protocol ?? (url.protocol as 'http:' | 'https:')
  const host = (req.target?.host || url.hostname).replace(/^\[|\]$/g, '')
  const port = req.target?.port ?? (url.port ? Number(url.port) : protocol === 'https:' ? 443 : 80)
  return { protocol, host, port }
}

function buildBodyBuffer(req: ReplayRequestSnapshot): Buffer | undefined {
  if (req.bodyBase64) return Buffer.from(req.bodyBase64, 'base64')
  if (req.body) return Buffer.from(req.body, 'utf8')
  return undefined
}

async function buildResponseSnapshot(
  status: number,
  statusText: string,
  httpVersion: string,
  respHeaders: Header[],
  raw: Buffer,
  cutOff: boolean,
  maxDecodedBytes: number,
  maxBodyBytes: number
): Promise<{ response?: ReplayResponseSnapshot; error?: string }> {
  const encodings = getHeaders(respHeaders, 'content-encoding')
  let decoded: Buffer
  if (cutOff && encodings.some((e) => /\b(gzip|x-gzip|deflate|br)\b/i.test(e))) {
    // Truncated compressed stream cannot be safely decompressed; preserve status, headers, and partial wire bytes.
    decoded = raw
  } else {
    try {
      decoded = await decompress(raw, encodings, maxDecodedBytes)
    } catch (e) {
      return { error: `Response decoding failed or exceeded the decoded-byte limit: ${e instanceof Error ? e.message : String(e)}` }
    }
  }
  const mimeType = (getHeader(respHeaders, 'content-type') ?? '').split(';')[0].trim()
  const isBinary = BINARY_MIME.test(mimeType)
  let text = isBinary ? `[binary content, ${decoded.length} bytes]` : decoded.toString('utf8')
  let truncated = cutOff
  if (decoded.length > maxBodyBytes) {
    if (!isBinary) text = decoded.subarray(0, maxBodyBytes).toString('utf8')
    truncated = true
  }
  return {
    response: {
      status,
      statusText,
      httpVersion,
      headers: respHeaders,
      body: text,
      ...(isBinary ? { bodyBase64: decoded.subarray(0, maxBodyBytes).toString('base64') } : {}),
      ...(!cutOff ? { bodyHash: createHash('sha256').update(decoded).digest('hex') } : {}),
      truncated,
      size: decoded.length,
      mimeType
    }
  }
}

async function sendHttp2Once(
  req: ReplayRequestSnapshot,
  url: URL,
  dest: { protocol: 'http:' | 'https:'; host: string; port: number },
  opts: {
    timeoutMs: number
    maxReadBytes: number
    maxDecodedBytes: number
    maxBodyBytes: number
    ignoreTlsErrors: boolean
    proxyUrl?: URL
    clientTls?: ClientTlsCredentials
    defaultUserAgent?: string
    signal?: AbortSignal
  }
): Promise<SendResult> {
  const started = performance.now()
  const elapsed = () => performance.now() - started
  if (opts.signal?.aborted) return { error: 'Stopped', durationMs: 0 }

  let tunneledSocket: net.Socket | undefined
  if (opts.proxyUrl) {
    try {
      tunneledSocket = await openProxyTunnel(opts.proxyUrl, dest.host, dest.port, opts.timeoutMs, opts.signal, opts.ignoreTlsErrors)
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e), durationMs: elapsed() }
    }
    if (opts.signal?.aborted) {
      tunneledSocket.destroy()
      return { error: 'Stopped', durationMs: elapsed() }
    }
  }

  return new Promise<SendResult>((resolve) => {
    let settled = false
    let deadline: ReturnType<typeof setTimeout> | undefined
    const authority = getHeader(req.headers, 'host') || url.host
    const body = buildBodyBuffer(req)
    const clientTls = tlsClientOpts(opts.clientTls)
    const connectOpts: http2.SecureClientSessionOptions = {
      rejectUnauthorized: !opts.ignoreTlsErrors,
      ...clientTls,
      ...(net.isIP(dest.host) ? {} : { servername: dest.host }),
      ...(tunneledSocket
        ? {
            createConnection: () =>
              tls.connect({
                socket: tunneledSocket!,
                servername: net.isIP(dest.host) ? undefined : dest.host,
                rejectUnauthorized: !opts.ignoreTlsErrors,
                ALPNProtocols: ['h2'],
                ...clientTls
              })
          }
        : {})
    }

    let client: http2.ClientHttp2Session
    try {
      client = http2.connect(`${dest.protocol}//${formatHostPort(dest.host, dest.port)}`, connectOpts)
    } catch (e) {
      tunneledSocket?.destroy()
      resolve({ error: e instanceof Error ? e.message : String(e), durationMs: elapsed() })
      return
    }
    const done = (r: Omit<SendResult, 'durationMs'>) => {
      if (settled) return
      settled = true
      clearTimeout(deadline)
      if (opts.signal) opts.signal.removeEventListener('abort', onAbort)
      try {
        client.close()
      } catch {
        /* ignore */
      }
      resolve({ ...r, durationMs: elapsed() })
    }
    const onAbort = () => {
      client.destroy()
      done({ error: 'Stopped' })
    }
    opts.signal?.addEventListener('abort', onAbort, { once: true })
    deadline = setTimeout(() => {
      client.destroy()
      done({ error: `Timed out after ${opts.timeoutMs / 1000}s` })
    }, opts.timeoutMs)

    client.on('error', (e: NodeJS.ErrnoException) => done({ error: e.code ? `${e.code}: ${e.message}` : e.message }))

    const h2Headers: http2.OutgoingHttpHeaders = {
      ':method': req.method.toUpperCase(),
      ':path': `${url.pathname}${url.search}` || '/',
      ':scheme': dest.protocol.replace(/:$/, ''),
      ':authority': authority
    }
    for (const [k, v] of req.headers) {
      const lower = k.toLowerCase()
      if (!k || lower === 'host' || HOP_BY_HOP.has(lower) || lower === 'content-length' || lower.startsWith(':')) continue
      const existing = h2Headers[lower]
      h2Headers[lower] = existing === undefined ? v : Array.isArray(existing) ? [...existing, v] : [String(existing), v]
    }
    if (opts.defaultUserAgent && h2Headers['user-agent'] === undefined) h2Headers['user-agent'] = opts.defaultUserAgent
    if (body) h2Headers['content-length'] = String(body.length)
    else if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method.toUpperCase())) h2Headers['content-length'] = '0'

    let stream: http2.ClientHttp2Stream
    try {
      stream = client.request(h2Headers)
    } catch (e) {
      client.destroy()
      done({ error: e instanceof Error ? e.message : String(e) })
      return
    }
    const respHeaders: Header[] = []
    let status = 0
    const chunks: Buffer[] = []
    let read = 0
    let cutOff = false

    stream.on('response', (headers) => {
      status = Number(headers[':status'] ?? 0)
      for (const [k, v] of Object.entries(headers)) {
        if (k.startsWith(':') || v === undefined) continue
        if (Array.isArray(v)) for (const item of v) respHeaders.push([k, item])
        else respHeaders.push([k, String(v)])
      }
    })
    stream.on('data', (c: Buffer) => {
      const remaining = Math.max(0, opts.maxReadBytes - read)
      chunks.push(c.subarray(0, remaining))
      read += c.length
      if (read > opts.maxReadBytes) {
        cutOff = true
        stream.close()
      }
    })
    let finishing = false
    let ended = false
    const finish = async () => {
      if (finishing || settled) return
      finishing = true
      const built = await buildResponseSnapshot(status, '', 'HTTP/2', respHeaders, Buffer.concat(chunks), cutOff, opts.maxDecodedBytes, opts.maxBodyBytes)
      done(built)
    }
    stream.on('end', () => {
      ended = true
      void finish()
    })
    stream.on('close', () => {
      if (cutOff) void finish()
      else if (!ended && !settled && !finishing) {
        done({ error: stream.rstCode ? `HTTP/2 stream reset (code ${stream.rstCode})` : 'HTTP/2 stream closed before response completed' })
      }
    })
    stream.on('error', (e) => (cutOff ? finish() : done({ error: e.message })))
    client.on('close', () => {
      if (!ended && !settled && !finishing) done({ error: 'HTTP/2 session closed before response completed' })
    })
    if (body) stream.write(body)
    stream.end()
  })
}

async function sendHttp1Once(
  req: ReplayRequestSnapshot,
  url: URL,
  dest: { protocol: 'http:' | 'https:'; host: string; port: number },
  opts: {
    timeoutMs: number
    maxReadBytes: number
    maxDecodedBytes: number
    maxBodyBytes: number
    ignoreTlsErrors: boolean
    proxyUrl?: URL
    clientTls?: ClientTlsCredentials
    defaultUserAgent?: string
    signal?: AbortSignal
  }
): Promise<SendResult> {
  const started = performance.now()
  const elapsed = () => performance.now() - started
  if (opts.signal?.aborted) return { error: 'Stopped', durationMs: 0 }

  let tunneledSocket: net.Socket | undefined
  const usePlainHttpProxy = !!opts.proxyUrl && dest.protocol === 'http:' && (opts.proxyUrl.protocol === 'http:' || opts.proxyUrl.protocol === 'https:')
  if (opts.proxyUrl && !usePlainHttpProxy) {
    try {
      tunneledSocket = await openProxyTunnel(opts.proxyUrl, dest.host, dest.port, opts.timeoutMs, opts.signal, opts.ignoreTlsErrors)
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e), durationMs: elapsed() }
    }
    if (opts.signal?.aborted) {
      tunneledSocket.destroy()
      return { error: 'Stopped', durationMs: elapsed() }
    }
  }

  return new Promise<SendResult>((resolve) => {
    const body = buildBodyBuffer(req)
    const headers: Record<string, string | string[]> = Object.create(null)
    let explicitHost: string | undefined
    for (const [k, v] of req.headers) {
      const lower = k.toLowerCase()
      if (!k || HOP_BY_HOP.has(lower) || lower === 'content-length' || lower.startsWith(':')) continue
      if (lower === 'host') explicitHost = v
      const existing = headers[lower]
      headers[lower] = existing === undefined ? v : Array.isArray(existing) ? [...existing, v] : [existing, v]
    }
    if (!explicitHost) headers['host'] = url.host
    if (opts.defaultUserAgent && headers['user-agent'] === undefined) headers['user-agent'] = opts.defaultUserAgent
    if (body) headers['content-length'] = String(body.length)
    else if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method.toUpperCase())) headers['content-length'] = '0'

    if (usePlainHttpProxy && opts.proxyUrl && (opts.proxyUrl.username || opts.proxyUrl.password)) {
      headers['proxy-authorization'] = `Basic ${Buffer.from(
        `${safeDecodeUriComponent(opts.proxyUrl.username)}:${safeDecodeUriComponent(opts.proxyUrl.password)}`
      ).toString('base64')}`
    }

    const reqLib = usePlainHttpProxy
      ? opts.proxyUrl!.protocol === 'https:'
        ? https
        : http
      : dest.protocol === 'https:'
        ? https
        : http

    const clientTls = tlsClientOpts(opts.clientTls)
    const requestOptions: https.RequestOptions = usePlainHttpProxy
      ? {
          host: unbracketHost(opts.proxyUrl!.hostname),
          port: opts.proxyUrl!.port ? Number(opts.proxyUrl!.port) : opts.proxyUrl!.protocol === 'https:' ? 443 : 8080,
          path: `${dest.protocol}//${formatHostPort(dest.host, dest.port === 80 ? undefined : dest.port)}${url.pathname}${url.search}`,
          method: req.method.toUpperCase(),
          headers,
          agent: false,
          timeout: opts.timeoutMs,
          ...(opts.proxyUrl!.protocol === 'https:' ? { rejectUnauthorized: !opts.ignoreTlsErrors } : {})
        }
      : {
          host: dest.host,
          port: dest.port,
          path: `${url.pathname}${url.search}` || '/',
          method: req.method.toUpperCase(),
          headers,
          agent: false,
          timeout: opts.timeoutMs,
          ...(dest.protocol === 'https:'
            ? {
                rejectUnauthorized: !opts.ignoreTlsErrors,
                ...clientTls,
                ...(net.isIP(dest.host) ? {} : { servername: dest.host })
              }
            : {}),
          ...(tunneledSocket
            ? {
                createConnection: () =>
                  dest.protocol === 'https:'
                    ? tls.connect({
                        socket: tunneledSocket!,
                        servername: net.isIP(dest.host) ? undefined : dest.host,
                        rejectUnauthorized: !opts.ignoreTlsErrors,
                        ...clientTls
                      })
                    : tunneledSocket!
              }
            : {})
        }

    let settled = false
    let deadline: ReturnType<typeof setTimeout> | undefined
    const done = (r: Omit<SendResult, 'durationMs'>) => {
      if (settled) return
      settled = true
      clearTimeout(deadline)
      if (opts.signal) opts.signal.removeEventListener('abort', onAbort)
      resolve({ ...r, durationMs: elapsed() })
    }
    const onAbort = () => {
      clientReq.destroy()
      done({ error: 'Stopped' })
    }

    let clientReq: http.ClientRequest
    try {
      clientReq = reqLib.request(requestOptions, (res) => {
        const chunks: Buffer[] = []
        let read = 0
        let cutOff = false
        res.on('data', (c: Buffer) => {
          const remaining = Math.max(0, opts.maxReadBytes - read)
          chunks.push(c.subarray(0, remaining))
          read += c.length
          if (read > opts.maxReadBytes) {
            cutOff = true
            res.destroy()
          }
        })
        let finishing = false
        let ended = false
        const finish = async () => {
          if (finishing || settled) return
          finishing = true
          const respHeaders: Header[] = []
          for (let i = 0; i < res.rawHeaders.length; i += 2) respHeaders.push([res.rawHeaders[i], res.rawHeaders[i + 1]])
          const built = await buildResponseSnapshot(
            res.statusCode ?? 0,
            res.statusMessage ?? '',
            `HTTP/${res.httpVersion}`,
            respHeaders,
            Buffer.concat(chunks),
            cutOff,
            opts.maxDecodedBytes,
            opts.maxBodyBytes
          )
          done(built)
        }
        res.on('end', () => {
          ended = true
          void finish()
        })
        res.on('close', () => {
          if (cutOff) void finish()
          else if (!ended && !settled && !finishing) done({ error: 'Connection closed before response completed' })
        })
        res.on('error', (e) => (cutOff ? finish() : done({ error: e.message })))
      })
    } catch (e) {
      tunneledSocket?.destroy()
      done({ error: e instanceof Error ? e.message : String(e) })
      return
    }
    clientReq.on('timeout', () => {
      clientReq.destroy()
      done({ error: `Timed out after ${opts.timeoutMs / 1000}s` })
    })
    clientReq.on('error', (e: NodeJS.ErrnoException) => done({ error: e.code ? `${e.code}: ${e.message}` : e.message }))
    deadline = setTimeout(() => {
      clientReq.destroy()
      done({ error: `Timed out after ${opts.timeoutMs / 1000}s` })
    }, opts.timeoutMs)
    if (opts.signal) opts.signal.addEventListener('abort', onAbort, { once: true })
    if (body) clientReq.write(body)
    clientReq.end()
  })
}

/**
 * Assemble an exact HTTP/1.1 wire buffer preserving raw request-target (e.g. `/../`),
 * original header casing/order, duplicate headers, hop-by-hop headers, and explicit Content-Length.
 */
export function buildRawWireRequest(req: ReplayRequestSnapshot, url: URL): Buffer {
  const path = req.rawPath || rawPathFromUrl(req.url) || `${url.pathname}${url.search}` || '/'
  const body = buildBodyBuffer(req)
  const lines: string[] = [`${req.method.toUpperCase()} ${path} HTTP/1.1`]
  let hasHost = false
  let hasContentLength = false
  let hasTransferEncoding = false
  let hasConnection = false
  for (const [k, v] of req.headers) {
    if (!k || k.startsWith(':')) continue
    const lower = k.toLowerCase()
    if (lower === 'host') hasHost = true
    else if (lower === 'content-length') hasContentLength = true
    else if (lower === 'transfer-encoding') hasTransferEncoding = true
    else if (lower === 'connection') hasConnection = true
    lines.push(`${k}: ${v}`)
  }
  if (!hasHost) lines.push(`Host: ${url.host}`)
  if (!hasContentLength && !hasTransferEncoding) {
    if (body) lines.push(`Content-Length: ${body.length}`)
    else if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method.toUpperCase())) lines.push('Content-Length: 0')
  }
  if (!hasConnection) lines.push('Connection: close')
  const headBuf = Buffer.from(`${lines.join('\r\n')}\r\n\r\n`, 'utf8')
  return body ? Buffer.concat([headBuf, body]) : headBuf
}

/** Find the earliest HTTP header terminator (`\r\n\r\n` or `\n\n`) starting at `from`. */
function findHeaderEnd(buf: Buffer, from = 0): { idx: number; len: number } | null {
  const crlf = buf.indexOf('\r\n\r\n', from)
  const lf = buf.indexOf('\n\n', from)
  if (crlf === -1 && lf === -1) return null
  if (crlf !== -1 && (lf === -1 || crlf <= lf)) return { idx: crlf, len: 4 }
  return { idx: lf, len: 2 }
}

/** Decode an HTTP/1.1 `Transfer-Encoding: chunked` body buffer. */
export function decodeChunkedBody(buf: Buffer): Buffer {
  const out: Buffer[] = []
  let off = 0
  while (off < buf.length) {
    const crlf = buf.indexOf('\r\n', off)
    const lf = buf.indexOf('\n', off)
    let lineEnd = -1
    let nlLen = 0
    if (crlf !== -1 && (lf === -1 || crlf < lf)) {
      lineEnd = crlf
      nlLen = 2
    } else if (lf !== -1) {
      lineEnd = lf
      nlLen = 1
    } else {
      break
    }
    const sizeHex = buf.subarray(off, lineEnd).toString('ascii').split(';')[0].trim()
    if (!/^[0-9a-fA-F]+$/.test(sizeHex)) break
    const size = parseInt(sizeHex, 16)
    if (!Number.isSafeInteger(size) || size < 0) break
    off = lineEnd + nlLen
    if (size === 0) break
    const end = Math.min(buf.length, off + size)
    out.push(buf.subarray(off, end))
    off = end
    if (buf[off] === 0x0d && buf[off + 1] === 0x0a) off += 2
    else if (buf[off] === 0x0a) off += 1
    else break
  }
  return Buffer.concat(out)
}

/** Incremental O(1)-per-byte HTTP/1.1 chunked framing detector (handles extensions, trailers, and binary payloads). */
class ChunkedFrameTracker {
  private mode: 'size' | 'data' | 'data-cr' | 'data-lf' | 'trailer-start' | 'trailer-line' | 'done' = 'size'
  private lineBuf = ''
  private remaining = 0

  get finished(): boolean {
    return this.mode === 'done'
  }

  feed(buf: Buffer, start = 0): boolean {
    let i = start
    while (i < buf.length && this.mode !== 'done') {
      if (this.mode === 'data') {
        const skip = Math.min(this.remaining, buf.length - i)
        this.remaining -= skip
        i += skip
        if (this.remaining === 0) this.mode = 'data-cr'
        continue
      }
      const b = buf[i++]
      if (this.mode === 'data-cr') {
        if (b === 0x0d) this.mode = 'data-lf'
        else if (b === 0x0a) this.mode = 'size'
        else {
          this.mode = 'done'
          break
        }
      } else if (this.mode === 'data-lf') {
        if (b === 0x0a) this.mode = 'size'
        else {
          this.mode = 'done'
          break
        }
      } else if (this.mode === 'size') {
        if (b === 0x0a) {
          const sizeHex = this.lineBuf.replace(/\r$/, '').split(';')[0].trim()
          this.lineBuf = ''
          if (!/^[0-9a-fA-F]+$/.test(sizeHex)) {
            this.mode = 'done'
            break
          }
          const size = parseInt(sizeHex, 16)
          if (!Number.isSafeInteger(size) || size < 0) {
            this.mode = 'done'
            break
          }
          if (size === 0) {
            this.mode = 'trailer-start'
          } else {
            this.remaining = size
            this.mode = 'data'
          }
        } else if (this.lineBuf.length < 1024) {
          this.lineBuf += String.fromCharCode(b)
        }
      } else if (this.mode === 'trailer-start') {
        if (b === 0x0d) {
          // Expect \n to finish empty trailer line
        } else if (b === 0x0a) {
          this.mode = 'done'
        } else {
          this.mode = 'trailer-line'
        }
      } else if (this.mode === 'trailer-line') {
        if (b === 0x0a) this.mode = 'trailer-start'
      }
    }
    return this.mode === 'done'
  }
}

/** Parse a raw HTTP/1.1 response buffer into a {@link ReplayResponseSnapshot}. */
export async function parseRawWireResponse(
  rawWire: Buffer,
  cutOff: boolean,
  maxDecodedBytes: number,
  maxBodyBytes: number
): Promise<{ response?: ReplayResponseSnapshot; error?: string }> {
  let offset = 0
  let sep = findHeaderEnd(rawWire, offset)
  if (!sep) return { error: 'Incomplete HTTP/1.1 response (no header terminator)' }

  // Skip informational 1xx response blocks (e.g. 100 Continue, 103 Early Hints) if a final response follows.
  for (;;) {
    const headPreview = rawWire.subarray(offset, sep.idx).toString('latin1')
    const firstLine = headPreview.split(/\r?\n/, 1)[0] ?? ''
    const m = firstLine.match(/^HTTP\/\d+(?:\.\d+)?\s+(\d{3})\b/i)
    const code = m ? Number(m[1]) : 0
    if (code >= 100 && code < 200 && code !== 101) {
      const nextOffset = sep.idx + sep.len
      const nextSep = findHeaderEnd(rawWire, nextOffset)
      if (nextSep) {
        offset = nextOffset
        sep = nextSep
        continue
      }
    }
    break
  }

  const headText = rawWire.subarray(offset, sep.idx).toString('latin1')
  const bodySlice = rawWire.subarray(sep.idx + sep.len)
  const lines = headText.split(/\r?\n/)
  const statusLine = lines[0] ?? ''
  const sm = statusLine.match(/^(HTTP\/\d+(?:\.\d+)?)\s+(\d{3})(?:\s+(.*))?$/i)
  if (!sm) return { error: `Malformed HTTP response status line: ${statusLine.slice(0, 80)}` }
  const httpVersion = sm[1].toUpperCase()
  const status = Number(sm[2])
  const statusText = (sm[3] ?? '').trim()
  const respHeaders: Header[] = []
  for (let i = 1; i < lines.length; i++) {
    const colon = lines[i].indexOf(':')
    if (colon <= 0) continue
    respHeaders.push([lines[i].slice(0, colon).trim(), lines[i].slice(colon + 1).trim()])
  }
  const teValues = getHeaders(respHeaders, 'transfer-encoding').map((v) => v.toLowerCase())
  const isChunked = teValues.some((v) => v.includes('chunked'))
  let rawBody = isChunked ? decodeChunkedBody(bodySlice) : bodySlice
  const clRaw = getHeader(respHeaders, 'content-length')?.trim()
  if (!isChunked && clRaw !== undefined && /^\d+$/.test(clRaw)) {
    const cl = Number(clRaw)
    if (Number.isSafeInteger(cl) && cl >= 0 && rawBody.length > cl) {
      rawBody = rawBody.subarray(0, cl)
    }
  }
  return buildResponseSnapshot(status, statusText, httpVersion, respHeaders, rawBody, cutOff, maxDecodedBytes, maxBodyBytes)
}

async function sendRawHttp1Once(
  req: ReplayRequestSnapshot,
  url: URL,
  dest: { protocol: 'http:' | 'https:'; host: string; port: number },
  opts: {
    timeoutMs: number
    maxReadBytes: number
    maxDecodedBytes: number
    maxBodyBytes: number
    ignoreTlsErrors: boolean
    proxyUrl?: URL
    clientTls?: ClientTlsCredentials
    signal?: AbortSignal
  }
): Promise<SendResult> {
  const started = performance.now()
  const elapsed = () => performance.now() - started
  if (opts.signal?.aborted) return { error: 'Stopped', durationMs: 0 }

  let tunneled: net.Socket | undefined
  if (opts.proxyUrl) {
    try {
      tunneled = await openProxyTunnel(opts.proxyUrl, dest.host, dest.port, opts.timeoutMs, opts.signal, opts.ignoreTlsErrors)
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e), durationMs: elapsed() }
    }
    if (opts.signal?.aborted) {
      tunneled.destroy()
      return { error: 'Stopped', durationMs: elapsed() }
    }
  }

  return new Promise<SendResult>((resolve) => {
    const wire = buildRawWireRequest(req, url)
    let socket: net.Socket | tls.TLSSocket
    try {
      if (dest.protocol === 'https:') {
        socket = tls.connect({
          ...(tunneled ? { socket: tunneled } : { host: dest.host, port: dest.port }),
          servername: net.isIP(dest.host) ? undefined : dest.host,
          rejectUnauthorized: !opts.ignoreTlsErrors,
          ...tlsClientOpts(opts.clientTls)
        })
      } else {
        socket = tunneled ?? net.connect({ host: dest.host, port: dest.port })
      }
    } catch (e) {
      tunneled?.destroy()
      resolve({ error: e instanceof Error ? e.message : String(e), durationMs: elapsed() })
      return
    }

    let settled = false
    let finishing = false
    const chunks: Buffer[] = []
    let read = 0
    let cutOff = false
    let headerScanOffset = 0
    let headerEnd = -1
    let expectedLen: number | null = null
    let chunkTracker: ChunkedFrameTracker | null = null

    const done = (r: Omit<SendResult, 'durationMs'>) => {
      if (settled) return
      settled = true
      clearTimeout(deadline)
      opts.signal?.removeEventListener('abort', onAbort)
      socket.destroy()
      resolve({ ...r, durationMs: elapsed() })
    }
    const finish = async () => {
      if (finishing || settled) return
      finishing = true
      socket.pause()
      const built = await parseRawWireResponse(Buffer.concat(chunks), cutOff, opts.maxDecodedBytes, opts.maxBodyBytes)
      done(built)
    }
    const onAbort = () => done({ error: 'Stopped' })
    const deadline = setTimeout(() => done({ error: `Timed out after ${opts.timeoutMs / 1000}s` }), opts.timeoutMs)
    opts.signal?.addEventListener('abort', onAbort, { once: true })

    socket.on('error', (e: NodeJS.ErrnoException) => (chunks.length && headerEnd >= 0 ? void finish() : done({ error: e.code ? `${e.code}: ${e.message}` : e.message })))
    socket.on('end', () => void finish())
    socket.on('close', () => {
      if (!settled && chunks.length) void finish()
      else if (!settled) done({ error: 'Connection closed before response' })
    })
    socket.on('data', (c: Buffer) => {
      if (finishing || settled) return
      const remaining = Math.max(0, opts.maxReadBytes - read)
      const slice = c.length > remaining ? c.subarray(0, remaining) : c
      chunks.push(slice)
      read += c.length
      if (read > opts.maxReadBytes) {
        cutOff = true
        socket.pause()
        socket.destroy()
        void finish()
        return
      }
      let newBodyOffsetInSlice = 0
      if (headerEnd === -1) {
        // Only concatenate while searching for the (small) HTTP header block; once found, never concat again until finish().
        const combined = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks)
        for (;;) {
          const sep = findHeaderEnd(combined, headerScanOffset)
          if (!sep) break
          const head = combined.subarray(headerScanOffset, sep.idx).toString('latin1')
          const firstLine = head.split(/\r?\n/, 1)[0] ?? ''
          const statusMatch = firstLine.match(/^HTTP\/\S+\s+(\d{3})\b/i)
          const code = statusMatch ? Number(statusMatch[1]) : 0
          if (code >= 100 && code < 200 && code !== 101) {
            // Skip informational 1xx header block and wait for the real response headers.
            headerScanOffset = sep.idx + sep.len
            continue
          }
          headerEnd = sep.idx + sep.len
          const teMatches = head.match(/^transfer-encoding\s*:\s*(.+)$/gim) ?? []
          const isChunked = teMatches.some((line) => /chunked/i.test(line))
          const clMatch = head.match(/^content-length\s*:\s*(\d+)\s*$/im)
          if (isChunked) chunkTracker = new ChunkedFrameTracker()
          else if (clMatch) expectedLen = Number(clMatch[1])
          if (code === 204 || code === 304 || code === 101 || req.method.toUpperCase() === 'HEAD') expectedLen = 0
          if (chunkTracker && headerEnd < combined.length) {
            if (chunkTracker.feed(combined, headerEnd)) {
              void finish()
              return
            }
          }
          newBodyOffsetInSlice = slice.length // already fed via combined
          break
        }
      }
      if (headerEnd !== -1) {
        if (expectedLen !== null) {
          if (read - headerEnd >= expectedLen) void finish()
        } else if (chunkTracker && newBodyOffsetInSlice < slice.length) {
          if (chunkTracker.feed(slice, newBodyOffsetInSlice)) void finish()
        }
      }
    })

    const sendWire = () => socket.write(wire)
    if (dest.protocol === 'https:') socket.once('secureConnect', sendWire)
    else if (tunneled) sendWire()
    else socket.once('connect', sendWire)
  })
}

/**
 * Wirestoat's own HTTP client for Replay, Replay As, Intruder, and Automate.
 * Low-level and explicit: sends the exact headers given, supports decoupled
 * target host/port (for Host-header / vhost testing), optional TLS bypass,
 * optional redirect following, HTTP/2 over TLS, binary bodies, and HTTP/SOCKS5
 * upstream proxies.
 */
export async function sendRequest(req: ReplayRequestSnapshot, opts: SendOptions = {}): Promise<SendResult> {
  const timeoutMs = req.options?.timeoutMs ?? opts.timeoutMs ?? 30_000
  const maxReadBytes = opts.maxReadBytes ?? 20 * 1024 * 1024
  const maxDecodedBytes = opts.maxDecodedBytes ?? 20 * 1024 * 1024
  const maxBodyBytes = opts.maxBodyBytes ?? MAX_STORED_BODY_BYTES * 4
  const ignoreTlsErrors = req.options?.ignoreTlsErrors ?? opts.ignoreTlsErrors ?? false
  const followRedirects = req.options?.followRedirects ?? opts.followRedirects ?? false
  const maxRedirects = Math.max(0, Math.min(20, req.options?.maxRedirects ?? opts.maxRedirects ?? 10))
  const useHttp2 = req.options?.http2 ?? opts.http2 ?? false
  const useRawWire = req.options?.rawWire ?? opts.rawWire ?? false

  let proxyUrl: URL | undefined
  if (opts.upstreamProxy?.trim()) {
    try {
      proxyUrl = new URL(opts.upstreamProxy.trim())
    } catch {
      return { error: `Invalid upstream proxy URL: ${opts.upstreamProxy}`, durationMs: 0 }
    }
    if (!SUPPORTED_PROXY_PROTOCOLS.has(proxyUrl.protocol)) {
      return { error: `Unsupported upstream proxy protocol: ${proxyUrl.protocol}`, durationMs: 0 }
    }
  }

  const startedAll = performance.now()
  const overallDeadline = startedAll + timeoutMs
  let current = req
  const hops: RedirectHop[] = []

  for (let attempt = 0; attempt <= (followRedirects ? maxRedirects : 0); attempt++) {
    if (opts.signal?.aborted) return { error: 'Stopped', durationMs: performance.now() - startedAll }
    const remainingMs = overallDeadline - performance.now()
    if (remainingMs <= 0) return { error: `Timed out after ${timeoutMs / 1000}s`, durationMs: performance.now() - startedAll }
    let url: URL
    try {
      url = new URL(current.url)
    } catch {
      return { error: `Invalid URL: ${current.url}`, durationMs: performance.now() - startedAll }
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return { error: `Unsupported protocol: ${url.protocol}`, durationMs: performance.now() - startedAll }
    }
    const dest = resolveDestination(current, url)
    const activeProxy = proxyUrl && !shouldBypassProxy(dest.host, opts.proxyBypass) ? proxyUrl : undefined
    const singleOpts = {
      timeoutMs: Math.max(1, Math.round(remainingMs)),
      maxReadBytes,
      maxDecodedBytes,
      maxBodyBytes,
      ignoreTlsErrors,
      proxyUrl: activeProxy,
      clientTls: opts.clientTls,
      defaultUserAgent: opts.defaultUserAgent,
      signal: opts.signal
    }

    const res =
      useRawWire
        ? await sendRawHttp1Once(current, url, dest, singleOpts)
        : useHttp2 && dest.protocol === 'https:'
          ? await sendHttp2Once(current, url, dest, singleOpts)
          : await sendHttp1Once(current, url, dest, singleOpts)

    if (!res.response || !followRedirects || !REDIRECT_STATUSES.has(res.response.status)) {
      if (res.response && hops.length) res.response.redirects = hops
      return { ...res, durationMs: hops.length ? performance.now() - startedAll : res.durationMs }
    }

    const location = getHeader(res.response.headers, 'location')
    if (!location || attempt === maxRedirects) {
      if (hops.length) res.response.redirects = hops
      return { ...res, durationMs: hops.length ? performance.now() - startedAll : res.durationMs }
    }

    let nextUrl: URL
    try {
      nextUrl = new URL(location, url)
    } catch {
      if (hops.length) res.response.redirects = hops
      return { ...res, durationMs: hops.length ? performance.now() - startedAll : res.durationMs }
    }
    if ((nextUrl.protocol !== 'http:' && nextUrl.protocol !== 'https:') || (opts.canFollowUrl && !opts.canFollowUrl(nextUrl.href))) {
      if (hops.length) res.response.redirects = hops
      return { ...res, durationMs: hops.length ? performance.now() - startedAll : res.durationMs }
    }

    hops.push({ url: current.url, status: res.response.status, location, durationMs: res.durationMs })

    // Leaving a decoupled target host/port is always treated as cross-origin so staging credentials never leak.
    const defaultPort = dest.protocol === 'https:' ? 443 : 80
    const effDestOrigin = `${dest.protocol}//${formatHostPort(dest.host, dest.port === defaultPort ? undefined : dest.port)}`
    const sameOrigin = !current.target && nextUrl.origin === url.origin && nextUrl.origin === effDestOrigin
    const methodUpper = current.method.toUpperCase()
    const switchToGet =
      methodUpper !== 'HEAD' &&
      (res.response.status === 303 || ((res.response.status === 301 || res.response.status === 302) && methodUpper === 'POST'))
    let nextHeaders = current.headers.filter(([k]) => {
      const lower = k.toLowerCase()
      if (lower === 'host' || lower === 'content-length') return false
      if (switchToGet && (lower === 'content-type' || lower === 'transfer-encoding' || lower === 'content-encoding')) return false
      if (!sameOrigin && (lower === 'cookie' || isAuthHeader(k, opts.customAuthHeaders))) return false
      return true
    })
    if (opts.onRedirectHop) {
      nextHeaders = opts.onRedirectHop(res.response, current.url, nextUrl, nextHeaders)
    }
    current = {
      method: switchToGet ? 'GET' : current.method,
      url: nextUrl.href,
      headers: nextHeaders,
      body: switchToGet ? '' : current.body,
      ...(!switchToGet && current.bodyBase64 ? { bodyBase64: current.bodyBase64 } : {}),
      options: current.options
    }
  }

  return { error: 'Redirect loop', durationMs: performance.now() - startedAll }
}
