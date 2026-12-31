import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import tls from 'node:tls'
import zlib from 'node:zlib'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { chmod, mkdir, readFile, stat, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'
import type { Duplex } from 'node:stream'
import type { BodyResult, Header, LocalProxyConfig, LocalProxyState, NetworkRequest, ReplayRequestSnapshot, WsFrame } from '@shared/types'
import type { InterceptResponseSnapshot } from '@shared/intercept'
import { openProxyTunnel, shouldBypassProxy, type ClientTlsCredentials } from '../replay/httpClient'
import { parseServerFrame } from '../replay/wsClient'

const execFileAsync = promisify(execFile)
const MAX_CAPTURE_BODY = 2 * 1024 * 1024
const MAX_DECOMPRESSED_BODY = 8 * 1024 * 1024
const MAX_WS_FRAME_BYTES = 64 * 1024
const MAX_HOST_CERTS = 500

export type ProxyRequestDecision =
  | { action: 'forward'; request: ReplayRequestSnapshot }
  | { action: 'drop' }
  | { action: 'mock'; response: InterceptResponseSnapshot }

export type ProxyResponseDecision =
  | { action: 'forward'; response: InterceptResponseSnapshot; modified: boolean }
  | { action: 'drop' }

function decompressCapture(buf: Buffer, encoding: string | undefined): Promise<Buffer> {
  const enc = (encoding ?? '').toLowerCase().trim()
  if (!buf.length || !['gzip', 'x-gzip', 'deflate', 'br'].includes(enc)) return Promise.resolve(buf)
  return new Promise((resolve) => {
    const cb = (err: Error | null, out: Buffer) => resolve(err ? buf : out)
    if (enc === 'br') zlib.brotliDecompress(buf, { maxOutputLength: MAX_DECOMPRESSED_BODY }, cb)
    else if (enc === 'deflate') zlib.inflate(buf, { maxOutputLength: MAX_DECOMPRESSED_BODY }, cb)
    else zlib.gunzip(buf, { maxOutputLength: MAX_DECOMPRESSED_BODY }, cb)
  })
}

function parseConnectTarget(raw: string): { hostname: string; port: number } | null {
  const s = (raw || '').trim()
  if (!s) return null
  if (s.startsWith('[')) {
    const end = s.indexOf(']')
    if (end <= 1) return null
    const hostname = s.slice(1, end)
    const rest = s.slice(end + 1)
    const port = rest.startsWith(':') ? Number(rest.slice(1)) || 443 : 443
    return { hostname, port }
  }
  const colon = s.lastIndexOf(':')
  if (colon > 0) {
    const port = Number(s.slice(colon + 1))
    if (Number.isInteger(port) && port > 0 && port <= 65535) return { hostname: s.slice(0, colon), port }
  }
  return { hostname: s, port: 443 }
}

export const DEFAULT_LOCAL_PROXY_CONFIG: LocalProxyConfig = {
  enabled: false,
  host: '127.0.0.1',
  port: 8080,
  mitmTls: true
}

export function sanitizeLocalProxyConfig(raw: unknown): LocalProxyConfig {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_LOCAL_PROXY_CONFIG }
  const r = raw as Record<string, unknown>
  const port = Number(r.port)
  const host = typeof r.host === 'string' && r.host.trim() ? r.host.trim() : '127.0.0.1'
  const sessionId = typeof r.sessionId === 'string' && r.sessionId.trim() ? r.sessionId.trim() : undefined
  return {
    enabled: r.enabled === true,
    host,
    port: Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : 8080,
    mitmTls: r.mitmTls !== false,
    ...(sessionId ? { sessionId } : {})
  }
}

function rawHeadersToPairs(raw: string[]): Header[] {
  const out: Header[] = []
  for (let i = 0; i + 1 < raw.length; i += 2) out.push([raw[i], raw[i + 1]])
  return out
}

const PROXY_HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade'
])

function stripNodeHopByHop(headers: http.IncomingHttpHeaders): Record<string, string | string[]> {
  const connectionTokens = new Set<string>()
  const conn = headers.connection
  if (typeof conn === 'string') {
    for (const tok of conn.split(',')) {
      const clean = tok.trim().toLowerCase()
      if (clean) connectionTokens.add(clean)
    }
  }
  const out: Record<string, string | string[]> = Object.create(null)
  for (const [k, v] of Object.entries(headers)) {
    if (v === undefined) continue
    const lower = k.toLowerCase()
    if (PROXY_HOP_BY_HOP.has(lower) || connectionTokens.has(lower)) continue
    out[k] = v
  }
  return out
}

function pairsToNodeHeaders(headers: Header[]): Record<string, string | string[]> {
  const connectionTokens = new Set<string>()
  for (const [k, v] of headers) {
    if (k.toLowerCase() === 'connection') {
      for (const tok of v.split(',')) {
        const clean = tok.trim().toLowerCase()
        if (clean) connectionTokens.add(clean)
      }
    }
  }
  const out: Record<string, string | string[]> = Object.create(null)
  const keyByLower = new Map<string, string>()
  for (const [k, v] of headers) {
    const lower = k.toLowerCase()
    if (!k || PROXY_HOP_BY_HOP.has(lower) || connectionTokens.has(lower)) continue
    const canonical = keyByLower.get(lower) ?? k
    keyByLower.set(lower, canonical)
    const prev = out[canonical]
    out[canonical] = prev === undefined ? v : Array.isArray(prev) ? [...prev, v] : [prev, v]
  }
  return out
}

function inferResourceType(mimeType: string, acceptHeader = ''): NetworkRequest['resourceType'] {
  if (/json|xml|graphql/i.test(mimeType) || /json|graphql/i.test(acceptHeader)) return 'Fetch'
  if (/html/i.test(mimeType) || /text\/html/i.test(acceptHeader)) return 'Document'
  if (/javascript|ecmascript/i.test(mimeType)) return 'Script'
  if (/text\/css/i.test(mimeType)) return 'Stylesheet'
  if (/^image\//i.test(mimeType)) return 'Image'
  return 'Other'
}

async function exists(p: string): Promise<boolean> {
  try {
    await stat(p)
    return true
  } catch {
    return false
  }
}

export interface LocalProxyDeps {
  defaultSessionId: () => string
  resolveSessionId?: (configured?: string) => string
  isInScope: (url: string) => boolean
  ignoreTlsErrors: () => boolean
  upstreamProxy?: () => { proxy: string; bypass: string }
  clientTls?: () => ClientTlsCredentials | undefined
  interceptRequest?: (
    req: ReplayRequestSnapshot,
    meta: { resourceType: string; sessionId: string }
  ) => Promise<ProxyRequestDecision>
  wantsResponseHook?: (req: ReplayRequestSnapshot, resourceType: string) => boolean
  interceptResponse?: (
    req: ReplayRequestSnapshot,
    res: InterceptResponseSnapshot,
    meta: { resourceType: string; sessionId: string }
  ) => Promise<ProxyResponseDecision>
  onRequest: (req: NetworkRequest, body?: BodyResult) => void
  onWsFrame?: (frame: WsFrame) => void
  onStateChange: (state: LocalProxyState) => void
}

/**
 * Local HTTP/HTTPS/WebSocket developer proxy for capturing & intercepting external clients
 * (curl, mobile apps, SDKs, external browsers) into Wirestoat's Traffic, Intercept, Rules, and WebSockets stores.
 * Off by default; generates a local CA on demand via OpenSSL for HTTPS MITM.
 */
export class LocalProxyServer {
  private server: http.Server | null = null
  private config: LocalProxyConfig = { ...DEFAULT_LOCAL_PROXY_CONFIG }
  private caCertPem: string | null = null
  private caKeyPem: string | null = null
  private caInFlight: Promise<{ certPem: string; certPath: string }> | null = null
  private hostCerts = new Map<string, { cert: string; key: string }>()
  private hostCertInFlight = new Map<string, Promise<{ cert: string; key: string } | null>>()
  private lastError: string | null = null
  private caDir: string

  constructor(
    caDir: string,
    private deps: LocalProxyDeps
  ) {
    this.caDir = caDir
  }

  get caCertPath(): string {
    return join(this.caDir, 'wirestoat-local-ca.pem')
  }

  private get caKeyPath(): string {
    return join(this.caDir, 'wirestoat-local-ca.key')
  }

  private sessionId(): string {
    return this.deps.resolveSessionId ? this.deps.resolveSessionId(this.config.sessionId) : this.config.sessionId || this.deps.defaultSessionId()
  }

  private upstreamFor(destHost: string): URL | undefined {
    const cfg = this.deps.upstreamProxy?.()
    if (!cfg?.proxy?.trim()) return undefined
    if (shouldBypassProxy(destHost, cfg.bypass)) return undefined
    try {
      return new URL(cfg.proxy.trim())
    } catch {
      return undefined
    }
  }

  /** Drop a stale sessionId after switching projects without stopping the running proxy. */
  clearSessionIfNotIn(validIds: Set<string>): void {
    if (!this.config.sessionId || validIds.has(this.config.sessionId)) return
    this.config = { ...this.config, sessionId: undefined }
    this.deps.onStateChange(this.state())
  }

  state(): LocalProxyState {
    return {
      ...this.config,
      running: !!this.server?.listening,
      caPath: this.caCertPem ? this.caCertPath : undefined,
      error: this.lastError
    }
  }

  /** Ensure a local root CA exists in `caDir` and return its PEM string. */
  async ensureCa(): Promise<{ certPem: string; certPath: string }> {
    if (this.caCertPem && this.caKeyPem) return { certPem: this.caCertPem, certPath: this.caCertPath }
    if (this.caInFlight) return this.caInFlight
    this.caInFlight = (async () => {
      await mkdir(this.caDir, { recursive: true, mode: 0o700 })
      await chmod(this.caDir, 0o700).catch(() => {})
      if ((await exists(this.caCertPath)) && (await exists(this.caKeyPath))) {
        await chmod(this.caKeyPath, 0o600).catch(() => {})
        this.caCertPem = await readFile(this.caCertPath, 'utf8')
        this.caKeyPem = await readFile(this.caKeyPath, 'utf8')
        return { certPem: this.caCertPem, certPath: this.caCertPath }
      }
      await execFileAsync('openssl', [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-days',
        '825',
        '-keyout',
        this.caKeyPath,
        '-out',
        this.caCertPath,
        '-subj',
        '/CN=Wirestoat Local Dev CA/O=Wirestoat'
      ])
      await chmod(this.caKeyPath, 0o600).catch(() => {})
      this.caCertPem = await readFile(this.caCertPath, 'utf8')
      this.caKeyPem = await readFile(this.caKeyPath, 'utf8')
      return { certPem: this.caCertPem, certPath: this.caCertPath }
    })().finally(() => {
      this.caInFlight = null
    })
    return this.caInFlight
  }

  private cacheHostCert(host: string, pair: { cert: string; key: string }): void {
    if (this.hostCerts.size >= MAX_HOST_CERTS) {
      const oldest = this.hostCerts.keys().next().value
      if (oldest !== undefined) this.hostCerts.delete(oldest)
    }
    this.hostCerts.set(host, pair)
  }

  private async certForHost(hostname: string): Promise<{ cert: string; key: string } | null> {
    const clean = hostname.replace(/[^a-zA-Z0-9.:-]/g, '').slice(0, 120)
    if (!clean) return null
    const cached = this.hostCerts.get(clean)
    if (cached) return cached
    const pending = this.hostCertInFlight.get(clean)
    if (pending) return pending
    const task = (async (): Promise<{ cert: string; key: string } | null> => {
      const nonce = randomUUID().slice(0, 8)
      const safeFile = clean.replace(/[^a-zA-Z0-9.-]/g, '_')
      const keyPath = join(this.caDir, `leaf-${safeFile}-${nonce}.key`)
      const csrPath = join(this.caDir, `leaf-${safeFile}-${nonce}.csr`)
      const crtPath = join(this.caDir, `leaf-${safeFile}-${nonce}.pem`)
      const extPath = join(this.caDir, `leaf-${safeFile}-${nonce}.ext`)
      try {
        await this.ensureCa()
        const isIp = net.isIP(clean) !== 0
        const serial = `0x${randomBytes(16).toString('hex')}`
        await writeFile(extPath, `subjectAltName=${isIp ? 'IP' : 'DNS'}:${clean}\n`, 'utf8')
        await execFileAsync('openssl', ['req', '-newkey', 'rsa:2048', '-nodes', '-keyout', keyPath, '-out', csrPath, '-subj', `/CN=${clean}`])
        await chmod(keyPath, 0o600).catch(() => {})
        await execFileAsync('openssl', [
          'x509',
          '-req',
          '-in',
          csrPath,
          '-CA',
          this.caCertPath,
          '-CAkey',
          this.caKeyPath,
          '-set_serial',
          serial,
          '-out',
          crtPath,
          '-days',
          '365',
          '-extfile',
          extPath
        ])
        const pair = { cert: await readFile(crtPath, 'utf8'), key: await readFile(keyPath, 'utf8') }
        this.cacheHostCert(clean, pair)
        return pair
      } catch {
        return null
      } finally {
        await Promise.all([unlink(keyPath), unlink(csrPath), unlink(crtPath), unlink(extPath)].map((p) => p.catch(() => {})))
      }
    })().finally(() => {
      this.hostCertInFlight.delete(clean)
    })
    this.hostCertInFlight.set(clean, task)
    return task
  }

  async applyConfig(next: LocalProxyConfig): Promise<LocalProxyState> {
    const clean = sanitizeLocalProxyConfig(next)
    const needsRestart =
      this.server?.listening && (clean.host !== this.config.host || clean.port !== this.config.port || !clean.enabled)
    this.config = clean
    this.lastError = null
    if (needsRestart) await this.stop()
    if (clean.enabled && !this.server?.listening) {
      try {
        await this.start()
      } catch (err) {
        this.config = { ...this.config, enabled: false }
        this.lastError = err instanceof Error ? err.message : String(err)
        this.deps.onStateChange(this.state())
        throw err
      }
    }
    this.deps.onStateChange(this.state())
    return this.state()
  }

  async start(): Promise<void> {
    if (this.server?.listening) return
    if (this.config.mitmTls) {
      await this.ensureCa().catch(() => {
        /* fallback to CONNECT tunnel if openssl is unavailable */
      })
    }
    const srv = http.createServer((req, res) => {
      void this.handleHttp(req, res, false)
    })
    srv.on('connect', (req, clientSocket, head) => {
      void this.handleConnect(req, clientSocket as net.Socket, head)
    })
    srv.on('upgrade', (req, socket, head) => {
      void this.handleUpgrade(req, socket, head, false)
    })
    await new Promise<void>((resolve, reject) => {
      const onListenErr = (err: Error) => {
        this.lastError = err.message
        reject(err)
      }
      srv.once('error', onListenErr)
      srv.listen(this.config.port, this.config.host, () => {
        srv.removeListener('error', onListenErr)
        srv.on('error', (err) => {
          this.lastError = err.message
          this.deps.onStateChange(this.state())
        })
        this.server = srv
        this.lastError = null
        resolve()
      })
    })
  }

  async stop(): Promise<void> {
    const srv = this.server
    this.server = null
    if (!srv) return
    await new Promise<void>((resolve) => srv.close(() => resolve()))
    this.deps.onStateChange(this.state())
  }

  private async handleHttp(
    clientReq: http.IncomingMessage,
    clientRes: http.ServerResponse,
    isTls: boolean,
    fixedHost?: string,
    fixedPort?: number
  ): Promise<void> {
    const started = Date.now()
    const rawUrl = clientReq.url || '/'
    let target: URL
    const hostForUrl = (h: string, p?: number) => {
      const bare = h.includes(':') && !h.startsWith('[') ? `[${h}]` : h
      return p ? `${bare}:${p}` : bare
    }
    try {
      if (/^https?:\/\//i.test(rawUrl)) {
        target = new URL(rawUrl)
      } else {
        const hostHdr = fixedHost ? hostForUrl(fixedHost, fixedPort) : clientReq.headers.host || 'localhost'
        target = new URL(rawUrl, `${isTls ? 'https' : 'http'}://${hostHdr}`)
      }
    } catch {
      clientRes.writeHead(400)
      clientRes.end('Bad proxy request URL')
      return
    }

    clientReq.on('error', () => {
      if (!clientRes.writableEnded) clientRes.destroy()
    })
    clientRes.on('error', () => {})

    // Buffer incoming request body (bounded) so Intercept & Match/Replace rules can inspect/edit it cleanly.
    const reqChunks: Buffer[] = []
    let reqCaptured = 0
    let reqTotal = 0
    await new Promise<void>((resolve) => {
      clientReq.on('data', (c: Buffer) => {
        reqTotal += c.length
        if (reqCaptured < MAX_CAPTURE_BODY) {
          const take = c.subarray(0, MAX_CAPTURE_BODY - reqCaptured)
          reqChunks.push(take)
          reqCaptured += take.length
        }
      })
      clientReq.on('end', () => resolve())
      clientReq.on('close', () => resolve())
    })
    if (clientRes.destroyed) return

    const reqBufInitial = Buffer.concat(reqChunks)
    const initialHeaders = rawHeadersToPairs(clientReq.rawHeaders).filter(([k]) => {
      const lower = k.toLowerCase()
      return lower !== 'proxy-connection' && lower !== 'proxy-authorization' && lower !== 'proxy-authenticate'
    })
    const acceptHdr = String(clientReq.headers.accept ?? '')
    const reqTypeGuess = inferResourceType(String(clientReq.headers['content-type'] ?? ''), acceptHdr)
    const sessionId = this.sessionId()

    let effReq: ReplayRequestSnapshot = {
      method: clientReq.method || 'GET',
      url: target.href,
      headers: initialHeaders,
      body: reqBufInitial.length ? reqBufInitial.toString('utf8') : ''
    }
    let effReqBuf = reqBufInitial

    if (this.deps.interceptRequest) {
      let decision: ProxyRequestDecision
      try {
        decision = await this.deps.interceptRequest(effReq, { resourceType: reqTypeGuess, sessionId })
      } catch {
        decision = { action: 'forward', request: effReq }
      }
      if (clientRes.destroyed) return
      if (decision.action === 'drop') {
        if (!clientRes.headersSent) clientRes.writeHead(502)
        if (!clientRes.writableEnded) clientRes.end('Dropped by Wirestoat Intercept')
        return
      }
      if (decision.action === 'mock') {
        const mock = decision.response
        const mockBuf = mock.base64Encoded ? Buffer.from(mock.body, 'base64') : Buffer.from(mock.body, 'utf8')
        const mockHeaders: Record<string, string | string[]> = {}
        for (const [k, v] of mock.headers) {
          const lower = k.toLowerCase()
          if (lower === 'content-length' || lower === 'content-encoding' || lower === 'transfer-encoding') continue
          const prev = mockHeaders[k]
          mockHeaders[k] = prev === undefined ? v : Array.isArray(prev) ? [...prev, v] : [prev, v]
        }
        mockHeaders['Content-Length'] = String(mockBuf.length)
        if (!clientRes.headersSent) clientRes.writeHead(mock.status, mock.statusText, mockHeaders)
        if (!clientRes.writableEnded) clientRes.end(mockBuf)
        const id = randomUUID()
        const ct = mock.headers.find(([k]) => k.toLowerCase() === 'content-type')?.[1] ?? ''
        const mimeType = ct.split(';')[0]?.trim() || 'application/octet-stream'
        const record: NetworkRequest = {
          id,
          cdpId: `proxy:${id}`,
          tabId: 'proxy',
          sessionId,
          method: effReq.method,
          url: effReq.url,
          scheme: target.protocol.replace(':', ''),
          host: target.host,
          path: target.pathname || '/',
          query: target.search.replace(/^\?/, ''),
          headers: effReq.headers,
          postData: effReq.body || undefined,
          postDataTruncated: reqTotal > MAX_CAPTURE_BODY || undefined,
          hasPostData: effReqBuf.length > 0,
          resourceType: inferResourceType(mimeType, acceptHdr),
          initiator: { type: 'other' },
          timestamp: started,
          duration: Date.now() - started,
          finished: true,
          inScope: this.deps.isInScope(effReq.url),
          source: 'proxy',
          response: {
            status: mock.status,
            statusText: mock.statusText,
            protocol: 'HTTP/1.1',
            headers: mock.headers,
            mimeType,
            fromCache: false,
            size: mockBuf.length,
            bodySize: mockBuf.length
          }
        }
        this.deps.onRequest(record, { body: mock.body, base64Encoded: !!mock.base64Encoded, size: mockBuf.length, truncated: false })
        return
      }
      const nextReq = decision.request
      if (nextReq.body !== effReq.body || nextReq.bodyBase64) {
        effReqBuf = nextReq.bodyBase64 ? Buffer.from(nextReq.bodyBase64, 'base64') : Buffer.from(nextReq.body, 'utf8')
      }
      effReq = nextReq
      try {
        target = new URL(effReq.url)
      } catch {
        /* keep original target */
      }
    }

    // Build outgoing headers, adjusting Content-Length when body changed.
    const outHeaders = pairsToNodeHeaders(effReq.headers)
    for (const k of Object.keys(outHeaders)) {
      if (k.toLowerCase() === 'content-length') delete outHeaders[k]
    }
    if (effReqBuf.length > 0 || !['GET', 'HEAD', 'OPTIONS'].includes(effReq.method.toUpperCase())) {
      outHeaders['Content-Length'] = String(effReqBuf.length)
    }

    const destHost = target.hostname.replace(/^\[|\]$/g, '')
    const destPort = target.port ? Number(target.port) : target.protocol === 'https:' ? 443 : 80
    const upstreamProxyUrl = this.upstreamFor(destHost)
    let tunneledSocket: net.Socket | undefined
    if (upstreamProxyUrl) {
      try {
        tunneledSocket = await openProxyTunnel(upstreamProxyUrl, destHost, destPort, 15_000, undefined, this.deps.ignoreTlsErrors())
      } catch (err) {
        if (!clientRes.headersSent) clientRes.writeHead(502)
        if (!clientRes.writableEnded) clientRes.end(`Upstream proxy error: ${err instanceof Error ? err.message : String(err)}`)
        return
      }
    }

    const bufferForResponseHook = !!this.deps.interceptResponse && (this.deps.wantsResponseHook?.(effReq, reqTypeGuess) ?? false)
    const clientTls = target.protocol === 'https:' ? this.deps.clientTls?.() : undefined
    const clientTlsOpts = clientTls
      ? {
          ...(clientTls.pfx ? { pfx: clientTls.pfx } : {}),
          ...(clientTls.cert ? { cert: clientTls.cert } : {}),
          ...(clientTls.key ? { key: clientTls.key } : {}),
          ...(clientTls.passphrase ? { passphrase: clientTls.passphrase } : {})
        }
      : {}
    const mod = target.protocol === 'https:' ? https : http
    const up = mod.request(
      {
        protocol: target.protocol,
        hostname: destHost,
        port: destPort,
        path: `${target.pathname}${target.search}`,
        method: effReq.method,
        headers: outHeaders,
        ...(target.protocol === 'https:'
          ? {
              ...(this.deps.ignoreTlsErrors() ? { rejectUnauthorized: false } : {}),
              ...clientTlsOpts
            }
          : {}),
        ...(tunneledSocket
          ? {
              createConnection: () =>
                target.protocol === 'https:'
                  ? tls.connect({
                      socket: tunneledSocket!,
                      servername: net.isIP(destHost) ? undefined : destHost,
                      rejectUnauthorized: !this.deps.ignoreTlsErrors(),
                      ...clientTlsOpts
                    })
                  : tunneledSocket!
            }
          : {})
      },
      (upRes) => {
        const resChunks: Buffer[] = []
        let resSize = 0
        if (!bufferForResponseHook && !clientRes.headersSent) {
          clientRes.writeHead(upRes.statusCode ?? 200, upRes.statusMessage, stripNodeHopByHop(upRes.headers))
        }
        upRes.on('data', (chunk: Buffer) => {
          if (!bufferForResponseHook && !clientRes.writableEnded) clientRes.write(chunk)
          resSize += chunk.length
          if (resSize <= MAX_CAPTURE_BODY) resChunks.push(chunk)
        })
        upRes.on('end', () => {
          const rawBuf = Buffer.concat(resChunks)
          const truncatedWire = resSize > MAX_CAPTURE_BODY
          const enc = String(upRes.headers['content-encoding'] ?? '')
          void (truncatedWire ? Promise.resolve(rawBuf) : decompressCapture(rawBuf, enc)).then(async (buf) => {
            const ct = String(upRes.headers['content-type'] ?? '')
            const mimeType = ct.split(';')[0]?.trim() || 'application/octet-stream'
            const textual = /json|xml|html|text\/|javascript|css|graphql|x-www-form-urlencoded|svg/i.test(mimeType)
            const clipped = buf.length > MAX_CAPTURE_BODY ? buf.subarray(0, MAX_CAPTURE_BODY) : buf
            let finalStatus = upRes.statusCode ?? 200
            let finalStatusText = upRes.statusMessage ?? ''
            let finalHeaders = rawHeadersToPairs(upRes.rawHeaders)
            let finalBodyText = textual ? clipped.toString('utf8') : clipped.toString('base64')
            let finalBase64 = !textual
            let finalBodySize = buf.length
            let finalWireSize = resSize

            if (bufferForResponseHook && this.deps.interceptResponse) {
              const snap: InterceptResponseSnapshot = {
                status: finalStatus,
                statusText: finalStatusText,
                headers: finalHeaders,
                body: finalBodyText,
                base64Encoded: finalBase64
              }
              let resDec: ProxyResponseDecision
              try {
                resDec = await this.deps.interceptResponse(effReq, snap, { resourceType: inferResourceType(mimeType, acceptHdr), sessionId })
              } catch {
                resDec = { action: 'forward', response: snap, modified: false }
              }
              if (resDec.action === 'drop') {
                if (!clientRes.headersSent) clientRes.writeHead(502)
                if (!clientRes.writableEnded) clientRes.end('Response dropped by Wirestoat Intercept')
                return
              }
              if (resDec.modified) {
                const modRes = resDec.response
                finalStatus = modRes.status
                finalStatusText = modRes.statusText
                finalHeaders = modRes.headers
                finalBodyText = modRes.body
                finalBase64 = !!modRes.base64Encoded
                const outBuf = finalBase64 ? Buffer.from(finalBodyText, 'base64') : Buffer.from(finalBodyText, 'utf8')
                finalBodySize = outBuf.length
                finalWireSize = outBuf.length
                const sendHeaders: Record<string, string | string[]> = {}
                for (const [k, v] of finalHeaders) {
                  const lower = k.toLowerCase()
                  if (lower === 'content-length' || lower === 'content-encoding' || lower === 'transfer-encoding') continue
                  const prev = sendHeaders[k]
                  sendHeaders[k] = prev === undefined ? v : Array.isArray(prev) ? [...prev, v] : [prev, v]
                }
                sendHeaders['Content-Length'] = String(outBuf.length)
                if (!clientRes.headersSent) clientRes.writeHead(finalStatus, finalStatusText, sendHeaders)
                if (!clientRes.writableEnded) clientRes.end(outBuf)
              } else {
                if (!clientRes.headersSent) clientRes.writeHead(upRes.statusCode ?? 200, upRes.statusMessage, stripNodeHopByHop(upRes.headers))
                if (!clientRes.writableEnded) clientRes.end(rawBuf)
              }
            } else {
              if (!clientRes.writableEnded) clientRes.end()
            }

            const bodyResult: BodyResult = {
              body: finalBodyText,
              base64Encoded: finalBase64,
              size: finalBodySize,
              truncated: truncatedWire || buf.length > MAX_CAPTURE_BODY
            }
            const id = randomUUID()
            const record: NetworkRequest = {
              id,
              cdpId: `proxy:${id}`,
              tabId: 'proxy',
              sessionId,
              method: effReq.method,
              url: target.href,
              scheme: target.protocol.replace(':', ''),
              host: target.host,
              path: target.pathname || '/',
              query: target.search.replace(/^\?/, ''),
              headers: effReq.headers,
              postData: effReqBuf.length ? effReqBuf.toString('utf8') : undefined,
              postDataTruncated: reqTotal > MAX_CAPTURE_BODY || undefined,
              hasPostData: effReqBuf.length > 0,
              resourceType: inferResourceType(mimeType, acceptHdr),
              initiator: { type: 'other' },
              timestamp: started,
              duration: Date.now() - started,
              finished: true,
              inScope: this.deps.isInScope(target.href),
              source: 'proxy',
              response: {
                status: finalStatus,
                statusText: finalStatusText,
                protocol: `HTTP/${upRes.httpVersion}`,
                headers: finalHeaders,
                mimeType,
                fromCache: false,
                size: finalWireSize,
                bodySize: finalBodySize
              }
            }
            this.deps.onRequest(record, bodyResult)
          })
        })
      }
    )
    up.on('error', (err) => {
      if (!clientRes.headersSent) clientRes.writeHead(502)
      if (!clientRes.writableEnded) clientRes.end(`Proxy upstream error: ${err.message}`)
    })
    if (effReqBuf.length) up.write(effReqBuf)
    up.end()
  }

  /** Proxy & capture WebSocket upgrades (ws:// and MITM wss://) with bidirectional RFC 6455 frame inspection. */
  private async handleUpgrade(
    clientReq: http.IncomingMessage,
    clientSocket: Duplex,
    head: Buffer,
    isTls: boolean,
    fixedHost?: string,
    fixedPort?: number
  ): Promise<void> {
    clientSocket.on('error', () => {})
    const started = Date.now()
    const rawUrl = clientReq.url || '/'
    const hostForUrl = (h: string, p?: number) => {
      const bare = h.includes(':') && !h.startsWith('[') ? `[${h}]` : h
      return p ? `${bare}:${p}` : bare
    }
    const hostHdr = fixedHost ? hostForUrl(fixedHost, fixedPort) : clientReq.headers.host || 'localhost'
    let target: URL
    try {
      const base = `${isTls ? 'wss' : 'ws'}://${hostHdr}`
      target = /^wss?:\/\//i.test(rawUrl) ? new URL(rawUrl) : new URL(rawUrl, base)
    } catch {
      clientSocket.destroy()
      return
    }

    const destHost = target.hostname.replace(/^\[|\]$/g, '')
    const destPort = target.port ? Number(target.port) : isTls ? 443 : 80
    const upstreamProxyUrl = this.upstreamFor(destHost)
    let tunneled: net.Socket | undefined
    if (upstreamProxyUrl) {
      try {
        tunneled = await openProxyTunnel(upstreamProxyUrl, destHost, destPort, 15_000, undefined, this.deps.ignoreTlsErrors())
      } catch {
        clientSocket.destroy()
        return
      }
    }

    const wsClientTls = isTls ? this.deps.clientTls?.() : undefined
    const upstreamSocket: net.Socket | tls.TLSSocket = isTls
      ? tls.connect({
          ...(tunneled ? { socket: tunneled } : { host: destHost, port: destPort }),
          servername: net.isIP(destHost) ? undefined : destHost,
          rejectUnauthorized: !this.deps.ignoreTlsErrors(),
          ...(wsClientTls?.pfx ? { pfx: wsClientTls.pfx } : {}),
          ...(wsClientTls?.cert ? { cert: wsClientTls.cert } : {}),
          ...(wsClientTls?.key ? { key: wsClientTls.key } : {}),
          ...(wsClientTls?.passphrase ? { passphrase: wsClientTls.passphrase } : {})
        })
      : (tunneled ?? net.connect({ host: destHost, port: destPort }))

    upstreamSocket.on('error', () => clientSocket.destroy())
    clientSocket.on('close', () => upstreamSocket.destroy())

    const reqId = randomUUID()
    const sessionId = this.sessionId()
    const reqHeaders = rawHeadersToPairs(clientReq.rawHeaders).filter(([k]) => {
      const lower = k.toLowerCase()
      return lower !== 'proxy-connection' && lower !== 'proxy-authorization' && lower !== 'proxy-authenticate'
    })
    const wsRecord: NetworkRequest = {
      id: reqId,
      cdpId: `proxy:ws:${reqId}`,
      tabId: 'proxy',
      sessionId,
      method: 'GET',
      url: target.href,
      scheme: isTls ? 'wss' : 'ws',
      host: target.host,
      path: target.pathname || '/',
      query: target.search.replace(/^\?/, ''),
      headers: reqHeaders,
      hasPostData: false,
      resourceType: 'WebSocket',
      initiator: { type: 'other' },
      timestamp: started,
      finished: false,
      inScope: this.deps.isInScope(target.href.replace(/^ws/i, 'http')),
      source: 'proxy'
    }
    this.deps.onRequest({ ...wsRecord })

    const sendHandshake = () => {
      const lines = [`GET ${target.pathname}${target.search} HTTP/1.1`, ...reqHeaders.map(([k, v]) => `${k}: ${v}`)]
      upstreamSocket.write(`${lines.join('\r\n')}\r\n\r\n`)
      if (head.length) upstreamSocket.write(head)
    }
    if (isTls) upstreamSocket.once('secureConnect', sendHandshake)
    else if (tunneled) sendHandshake()
    else upstreamSocket.once('connect', sendHandshake)

    let seq = 0
    let handshakeDone = false
    let hsBuf: Buffer = Buffer.alloc(0)
    let clientBuf: Buffer = Buffer.alloc(0)
    let serverBuf: Buffer = Buffer.alloc(0)

    const tapFrames = (buf: Buffer, dir: 'sent' | 'received'): Buffer => {
      let cur = buf
      for (;;) {
        let f: ReturnType<typeof parseServerFrame>
        try {
          f = parseServerFrame(cur)
        } catch {
          return Buffer.alloc(0)
        }
        if (!f) break
        cur = cur.subarray(f.consumed)
        if (f.opcode === 0x1 || f.opcode === 0x2) {
          const truncated = f.payload.length > MAX_WS_FRAME_BYTES
          const slice = truncated ? f.payload.subarray(0, MAX_WS_FRAME_BYTES) : f.payload
          this.deps.onWsFrame?.({
            requestId: reqId,
            seq: ++seq,
            direction: dir,
            opcode: f.opcode,
            data: f.opcode === 2 ? slice.toString('base64') : slice.toString('utf8'),
            size: f.payload.length,
            truncated,
            timestamp: Date.now()
          })
        }
      }
      return cur.length > 2 * 1024 * 1024 ? Buffer.alloc(0) : cur
    }

    upstreamSocket.on('data', (chunk: Buffer) => {
      if (!clientSocket.destroyed) clientSocket.write(chunk)
      if (!handshakeDone) {
        hsBuf = Buffer.concat([hsBuf, chunk])
        const sep = hsBuf.indexOf('\r\n\r\n')
        if (sep !== -1) {
          handshakeDone = true
          const headText = hsBuf.subarray(0, sep).toString('latin1')
          const [first = '', ...rest] = headText.split(/\r?\n/)
          const sm = first.match(/^HTTP\/\S+\s+(\d{3})(?:\s+(.*))?$/i)
          const respHeaders: Header[] = []
          for (const line of rest) {
            const c = line.indexOf(':')
            if (c > 0) respHeaders.push([line.slice(0, c).trim(), line.slice(c + 1).trim()])
          }
          wsRecord.response = {
            status: sm ? Number(sm[1]) : 101,
            statusText: sm ? (sm[2] ?? '').trim() : 'Switching Protocols',
            protocol: 'websocket',
            headers: respHeaders,
            mimeType: 'websocket',
            fromCache: false
          }
          this.deps.onRequest({ ...wsRecord })
          const extra = hsBuf.subarray(sep + 4)
          hsBuf = Buffer.alloc(0)
          if (extra.length) serverBuf = tapFrames(extra, 'received')
        }
      } else {
        serverBuf = tapFrames(serverBuf.length ? Buffer.concat([serverBuf, chunk]) : chunk, 'received')
      }
    })

    clientSocket.on('data', (chunk: Buffer) => {
      if (!upstreamSocket.destroyed) upstreamSocket.write(chunk)
      if (handshakeDone) {
        clientBuf = tapFrames(clientBuf.length ? Buffer.concat([clientBuf, chunk]) : chunk, 'sent')
      }
    })

    upstreamSocket.on('close', () => {
      wsRecord.finished = true
      wsRecord.duration = Date.now() - started
      this.deps.onRequest({ ...wsRecord })
      if (!clientSocket.destroyed) clientSocket.destroy()
    })
  }

  private async handleConnect(req: http.IncomingMessage, clientSocket: net.Socket, head: Buffer): Promise<void> {
    clientSocket.on('error', () => {})
    const parsed = parseConnectTarget(req.url || '')
    if (!parsed) {
      clientSocket.destroy()
      return
    }
    const { hostname, port } = parsed

    const pair = this.config.mitmTls ? await this.certForHost(hostname) : null
    if (clientSocket.destroyed) return
    if (!pair) {
      // Transparent TCP tunnel fallback (honors upstream proxy when configured)
      const upstreamProxyUrl = this.upstreamFor(hostname)
      if (upstreamProxyUrl) {
        try {
          const tunneled = await openProxyTunnel(upstreamProxyUrl, hostname, port, 15_000, undefined, this.deps.ignoreTlsErrors())
          if (clientSocket.destroyed) {
            tunneled.destroy()
            return
          }
          clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
          if (head.length) tunneled.write(head)
          tunneled.pipe(clientSocket)
          clientSocket.pipe(tunneled)
          tunneled.on('error', () => clientSocket.destroy())
          clientSocket.on('error', () => tunneled.destroy())
        } catch {
          clientSocket.destroy()
        }
        return
      }
      const upstream = net.connect(port, hostname, () => {
        if (clientSocket.destroyed) {
          upstream.destroy()
          return
        }
        clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
        if (head.length) upstream.write(head)
        upstream.pipe(clientSocket)
        clientSocket.pipe(upstream)
      })
      upstream.on('error', () => clientSocket.destroy())
      clientSocket.on('error', () => upstream.destroy())
      return
    }

    clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
    if (head.length) clientSocket.unshift(head)
    const tlsSocket = new tls.TLSSocket(clientSocket, { isServer: true, key: pair.key, cert: pair.cert })
    const inner = http.createServer((innerReq, innerRes) => {
      void this.handleHttp(innerReq, innerRes, true, hostname, port === 443 ? undefined : port)
    })
    inner.on('upgrade', (innerReq, innerSocket, innerHead) => {
      void this.handleUpgrade(innerReq, innerSocket, innerHead, true, hostname, port === 443 ? undefined : port)
    })
    inner.emit('connection', tlsSocket)
    tlsSocket.on('error', () => tlsSocket.destroy())
  }
}
