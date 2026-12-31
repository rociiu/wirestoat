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

const execFileAsync = promisify(execFile)
const MAX_CAPTURE_BODY = 2 * 1024 * 1024
const MAX_FORWARD_BODY = 20 * 1024 * 1024
const MAX_DECOMPRESSED_BODY = 8 * 1024 * 1024
const MAX_WS_FRAME_BYTES = 64 * 1024
const MAX_HOST_CERTS = 500
const UPSTREAM_TIMEOUT_MS = 30_000
const MAX_OPENSSL_CONCURRENCY = 4
const OPENSSL_TIMEOUT_MS = 15_000

export type ProxyRequestDecision =
  | { action: 'forward'; request: ReplayRequestSnapshot }
  | { action: 'drop' }
  | { action: 'mock'; response: InterceptResponseSnapshot }

export type ProxyResponseDecision =
  | { action: 'forward'; response: InterceptResponseSnapshot; modified: boolean }
  | { action: 'drop' }

function decompressCapture(buf: Buffer, encoding: string | undefined): Promise<{ buf: Buffer; decompressed: boolean }> {
  const enc = (encoding ?? '').toLowerCase().trim()
  if (!buf.length || !['gzip', 'x-gzip', 'deflate', 'br'].includes(enc)) return Promise.resolve({ buf, decompressed: !enc || enc === 'identity' })
  return new Promise((resolve) => {
    const cb = (err: Error | null, out: Buffer) => resolve(err ? { buf, decompressed: false } : { buf: out, decompressed: true })
    if (enc === 'br') zlib.brotliDecompress(buf, { maxOutputLength: MAX_DECOMPRESSED_BODY }, cb)
    else if (enc === 'deflate') zlib.inflate(buf, { maxOutputLength: MAX_DECOMPRESSED_BODY }, cb)
    else zlib.gunzip(buf, { maxOutputLength: MAX_DECOMPRESSED_BODY }, cb)
  })
}

/**
 * Safely resolve a proxy request target without allowing origin-form double-slash paths (`//evil.com/x`)
 * to hijack the host via protocol-relative URL parsing, and strictly validating allowed schemes.
 */
export function parseProxyTargetUrl(
  rawUrl: string,
  scheme: 'http' | 'https' | 'ws' | 'wss',
  hostHdr: string,
  allowedProtocols: readonly string[]
): URL | null {
  try {
    let target: URL
    if (rawUrl.startsWith('/')) {
      target = new URL(`${scheme}://${hostHdr}`)
      const qIdx = rawUrl.indexOf('?')
      target.pathname = qIdx >= 0 ? rawUrl.slice(0, qIdx) : rawUrl
      target.search = qIdx >= 0 ? rawUrl.slice(qIdx) : ''
    } else {
      target = new URL(rawUrl)
    }
    if (!allowedProtocols.includes(target.protocol)) return null
    return target
  } catch {
    return null
  }
}

export function parseConnectTarget(raw: string): { hostname: string; port: number } | null {
  const s = (raw || '').trim()
  if (!s || /[\s/\\]/.test(s)) return null
  if (s.startsWith('[')) {
    const end = s.indexOf(']')
    if (end <= 1) return null
    const hostname = s.slice(1, end)
    if (!hostname || net.isIP(hostname) !== 6) return null
    const rest = s.slice(end + 1)
    if (!rest) return { hostname, port: 443 }
    if (!/^:\d+$/.test(rest)) return null
    const port = Number(rest.slice(1))
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null
    return { hostname, port }
  }
  const firstColon = s.indexOf(':')
  const lastColon = s.lastIndexOf(':')
  // Bare IPv6 without brackets is invalid in CONNECT authority-form.
  if (firstColon !== lastColon) return null
  if (lastColon > 0) {
    const hostname = s.slice(0, lastColon)
    const portRaw = s.slice(lastColon + 1)
    if (!hostname || !/^\d+$/.test(portRaw)) return null
    const port = Number(portRaw)
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null
    return { hostname, port }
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

function pairsToNodeHeaders(
  headers: Header[],
  extraStrip?: ReadonlySet<string>
): Record<string, string | string[]> {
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
    if (!k || PROXY_HOP_BY_HOP.has(lower) || connectionTokens.has(lower) || extraStrip?.has(lower)) continue
    const canonical = keyByLower.get(lower) ?? k
    keyByLower.set(lower, canonical)
    const prev = out[canonical]
    out[canonical] = prev === undefined ? v : Array.isArray(prev) ? [...prev, v] : [prev, v]
  }
  return out
}

function responseAllowsBody(method: string, status: number): boolean {
  if (method.toUpperCase() === 'HEAD') return false
  if ((status >= 100 && status < 200) || status === 204 || status === 304) return false
  return true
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
  projectId?: () => string
  defaultSessionId: () => string
  resolveSessionId?: (configured?: string) => string
  isInScope: (url: string) => boolean
  ignoreTlsErrors: () => boolean
  upstreamProxy?: () => { proxy: string; bypass: string }
  clientTls?: () => ClientTlsCredentials | undefined
  interceptRequest?: (
    req: ReplayRequestSnapshot,
    meta: { resourceType: string; sessionId: string; projectId?: string; signal?: AbortSignal }
  ) => Promise<ProxyRequestDecision>
  wantsResponseHook?: (req: ReplayRequestSnapshot, resourceType: string) => boolean
  interceptResponse?: (
    req: ReplayRequestSnapshot,
    res: InterceptResponseSnapshot,
    meta: { resourceType: string; sessionId: string; projectId?: string; signal?: AbortSignal }
  ) => Promise<ProxyResponseDecision>
  onRequest: (req: NetworkRequest, body?: BodyResult, projectId?: string) => void
  onWsFrame?: (frame: WsFrame, projectId?: string) => void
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
  private opensslActive = 0
  private opensslWaiters: Array<() => void> = []
  private lastError: string | null = null
  private caDir: string

  constructor(
    caDir: string,
    private deps: LocalProxyDeps
  ) {
    this.caDir = caDir
  }

  private async runOpenssl(args: string[]): Promise<void> {
    if (this.opensslActive >= MAX_OPENSSL_CONCURRENCY) {
      await new Promise<void>((resolve) => this.opensslWaiters.push(resolve))
    }
    this.opensslActive++
    try {
      await execFileAsync('openssl', args, { timeout: OPENSSL_TIMEOUT_MS, maxBuffer: 1024 * 1024 })
    } finally {
      this.opensslActive--
      const next = this.opensslWaiters.shift()
      if (next) next()
    }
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
      const caConfPath = join(this.caDir, `ca-${randomUUID().slice(0, 8)}.cnf`)
      const caConf = [
        '[req]',
        'distinguished_name = dn',
        'x509_extensions = v3_ca',
        'prompt = no',
        '',
        '[dn]',
        'CN = Wirestoat Local Dev CA',
        'O = Wirestoat',
        '',
        '[v3_ca]',
        'basicConstraints = critical,CA:TRUE',
        'keyUsage = critical,keyCertSign,cRLSign',
        'subjectKeyIdentifier = hash',
        'authorityKeyIdentifier = keyid:always,issuer',
        ''
      ].join('\n')
      try {
        await writeFile(caConfPath, caConf, { encoding: 'utf8', mode: 0o600 })
        // Pre-create private key file with 0o600 before OpenSSL writes to avoid any world-readable window.
        await writeFile(this.caKeyPath, '', { encoding: 'utf8', mode: 0o600 })
        await chmod(this.caKeyPath, 0o600).catch(() => {})
        await this.runOpenssl([
          'req',
          '-x509',
          '-newkey',
          'rsa:2048',
          '-nodes',
          '-days',
          '825',
          '-config',
          caConfPath,
          '-extensions',
          'v3_ca',
          '-keyout',
          this.caKeyPath,
          '-out',
          this.caCertPath
        ])
        await chmod(this.caKeyPath, 0o600).catch(() => {})
      } finally {
        await unlink(caConfPath).catch(() => {})
      }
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
    const clean = hostname.replace(/[^a-zA-Z0-9.:-]/g, '').slice(0, 253)
    if (!clean) return null
    const cached = this.hostCerts.get(clean)
    if (cached) return cached
    const pending = this.hostCertInFlight.get(clean)
    if (pending) return pending
    const task = (async (): Promise<{ cert: string; key: string } | null> => {
      const nonce = randomUUID().slice(0, 8)
      const safeFile = clean.replace(/[^a-zA-Z0-9.-]/g, '_').slice(0, 64)
      const keyPath = join(this.caDir, `leaf-${safeFile}-${nonce}.key`)
      const csrPath = join(this.caDir, `leaf-${safeFile}-${nonce}.csr`)
      const crtPath = join(this.caDir, `leaf-${safeFile}-${nonce}.pem`)
      const extPath = join(this.caDir, `leaf-${safeFile}-${nonce}.ext`)
      try {
        await this.ensureCa()
        const isIp = net.isIP(clean) !== 0
        const serial = `0x${randomBytes(16).toString('hex')}`
        const ext = [
          'basicConstraints=critical,CA:FALSE',
          'keyUsage=critical,digitalSignature,keyEncipherment',
          'extendedKeyUsage=serverAuth',
          `subjectAltName=${isIp ? 'IP' : 'DNS'}:${clean}`,
          ''
        ].join('\n')
        await writeFile(extPath, ext, { encoding: 'utf8', mode: 0o600 })
        await writeFile(keyPath, '', { encoding: 'utf8', mode: 0o600 })
        await chmod(keyPath, 0o600).catch(() => {})
        // RFC 5280 limits CN to 64 characters; for longer hostnames omit CN and rely on SAN.
        const subj = clean.length <= 64 ? `/CN=${clean}` : '/O=Wirestoat'
        await this.runOpenssl(['req', '-newkey', 'rsa:2048', '-nodes', '-keyout', keyPath, '-out', csrPath, '-subj', subj])
        await chmod(keyPath, 0o600).catch(() => {})
        await this.runOpenssl([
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
    await new Promise<void>((resolve) => {
      srv.close(() => resolve())
      srv.closeAllConnections?.()
    })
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
    const hostForUrl = (h: string, p?: number) => {
      const bare = h.includes(':') && !h.startsWith('[') ? `[${h}]` : h
      return p ? `${bare}:${p}` : bare
    }
    const hostHdr = fixedHost ? hostForUrl(fixedHost, fixedPort) : clientReq.headers.host || 'localhost'
    let target = parseProxyTargetUrl(rawUrl, isTls ? 'https' : 'http', hostHdr, ['http:', 'https:'])
    if (!target) {
      clientRes.writeHead(400)
      clientRes.end('Bad proxy request URL')
      return
    }

    clientReq.on('error', () => {
      if (!clientRes.writableEnded) clientRes.destroy()
    })
    clientRes.on('error', () => {})

    // Buffer incoming request body up to MAX_FORWARD_BODY so uploads >2 MiB are never silently truncated.
    const reqChunks: Buffer[] = []
    let reqTotal = 0
    let reqTooLarge = false
    await new Promise<void>((resolve) => {
      clientReq.on('data', (c: Buffer) => {
        reqTotal += c.length
        if (reqTotal > MAX_FORWARD_BODY) {
          reqTooLarge = true
          resolve()
          return
        }
        reqChunks.push(c)
      })
      clientReq.on('end', () => resolve())
      clientReq.on('close', () => resolve())
    })
    if (reqTooLarge) {
      if (!clientRes.headersSent) clientRes.writeHead(413)
      if (!clientRes.writableEnded) clientRes.end('Request body exceeds 20 MiB proxy limit')
      return
    }
    if (clientRes.destroyed || !clientReq.complete) return

    const reqBufInitial = Buffer.concat(reqChunks)
    const initialHeaders = rawHeadersToPairs(clientReq.rawHeaders).filter(([k]) => {
      const lower = k.toLowerCase()
      return lower !== 'proxy-connection' && lower !== 'proxy-authorization' && lower !== 'proxy-authenticate'
    })
    const acceptHdr = String(clientReq.headers.accept ?? '')
    const reqCt = String(clientReq.headers['content-type'] ?? '')
    const reqTypeGuess = inferResourceType(reqCt, acceptHdr)
    const sessionId = this.sessionId()
    const projectId = this.deps.projectId?.()
    const reqPreviewBuf = reqBufInitial.length > MAX_CAPTURE_BODY ? reqBufInitial.subarray(0, MAX_CAPTURE_BODY) : reqBufInitial
    const reqIsBinary =
      reqBufInitial.length > 0 &&
      (/^(image|audio|video|font)\/|octet-stream|zip|pdf|wasm|protobuf|multipart\/form-data/i.test(reqCt) ||
        reqPreviewBuf.includes(0))

    let effReq: ReplayRequestSnapshot = {
      method: clientReq.method || 'GET',
      url: target.href,
      headers: initialHeaders,
      body: reqPreviewBuf.length ? reqPreviewBuf.toString('utf8') : '',
      ...(reqIsBinary && reqBufInitial.length <= MAX_CAPTURE_BODY ? { bodyBase64: reqBufInitial.toString('base64') } : {})
    }
    let effReqBuf = reqBufInitial

    if (this.deps.interceptRequest) {
      const reqAbort = new AbortController()
      const onClientClose = () => reqAbort.abort()
      if (clientRes.destroyed) reqAbort.abort()
      else clientRes.once('close', onClientClose)
      let decision: ProxyRequestDecision
      try {
        decision = await this.deps.interceptRequest(effReq, { resourceType: reqTypeGuess, sessionId, projectId, signal: reqAbort.signal })
      } catch {
        decision = { action: 'forward', request: effReq }
      } finally {
        clientRes.off('close', onClientClose)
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
        const mockHeaders = pairsToNodeHeaders(mock.headers, new Set(['content-length', 'content-encoding']))
        if (responseAllowsBody(effReq.method, mock.status)) {
          mockHeaders['Content-Length'] = String(mockBuf.length)
        }
        if (!clientRes.headersSent) clientRes.writeHead(mock.status, mock.statusText, mockHeaders)
        if (!clientRes.writableEnded) clientRes.end(responseAllowsBody(effReq.method, mock.status) ? mockBuf : undefined)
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
        this.deps.onRequest(record, { body: mock.body, base64Encoded: !!mock.base64Encoded, size: mockBuf.length, truncated: false }, projectId)
        return
      }
      const nextReq = decision.request
      if (nextReq.bodyBase64 && nextReq.bodyBase64 !== effReq.bodyBase64) {
        effReqBuf = Buffer.from(nextReq.bodyBase64, 'base64')
      } else if (nextReq.body !== effReq.body) {
        effReqBuf = Buffer.from(nextReq.body, 'utf8')
      }
      effReq = nextReq
      try {
        const edited = new URL(effReq.url)
        if (edited.protocol === 'http:' || edited.protocol === 'https:') target = edited
      } catch {
        /* keep original target */
      }
    }

    // Build outgoing headers, adjusting Content-Length when body changed.
    const outHeaders = pairsToNodeHeaders(effReq.headers, new Set(['content-length']))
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
      if (clientRes.destroyed) {
        tunneledSocket.destroy()
        return
      }
    }

    let bufferForResponseHook = !!this.deps.interceptResponse && (this.deps.wantsResponseHook?.(effReq, reqTypeGuess) ?? false)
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
    let up: http.ClientRequest
    try {
      up = mod.request(
        {
          protocol: target.protocol,
          hostname: destHost,
          port: destPort,
          path: `${target.pathname}${target.search}`,
          method: effReq.method,
          headers: outHeaders,
          timeout: UPSTREAM_TIMEOUT_MS,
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
          const captureChunks: Buffer[] = []
          const wireChunks: Buffer[] = []
          let captureSize = 0
          let resSize = 0
          let finalized = false
          const abortClient = () => {
            if (finalized) return
            finalized = true
            if (!clientRes.headersSent) {
              clientRes.writeHead(502)
              clientRes.end('Upstream response aborted')
            } else if (!clientRes.writableEnded) {
              clientRes.destroy()
            }
          }
          upRes.on('error', abortClient)
          upRes.on('aborted', abortClient)
          upRes.on('close', () => {
            if (!finalized && !upRes.complete) abortClient()
          })
          if (!bufferForResponseHook && !clientRes.headersSent) {
            clientRes.writeHead(upRes.statusCode ?? 200, upRes.statusMessage, stripNodeHopByHop(upRes.headers))
          }
          upRes.on('data', (chunk: Buffer) => {
            resSize += chunk.length
            if (captureSize < MAX_CAPTURE_BODY) {
              const take = chunk.subarray(0, MAX_CAPTURE_BODY - captureSize)
              captureChunks.push(take)
              captureSize += take.length
            }
            if (bufferForResponseHook) {
              if (resSize <= MAX_FORWARD_BODY) {
                wireChunks.push(chunk)
              } else {
                // Exceeded response-hook buffer cap: switch seamlessly to streaming so the client never gets truncated.
                bufferForResponseHook = false
                if (!clientRes.headersSent) {
                  clientRes.writeHead(upRes.statusCode ?? 200, upRes.statusMessage, stripNodeHopByHop(upRes.headers))
                }
                for (const prev of wireChunks) {
                  if (!clientRes.writableEnded) clientRes.write(prev)
                }
                wireChunks.length = 0
                if (!clientRes.writableEnded && !clientRes.write(chunk)) {
                  upRes.pause()
                  clientRes.once('drain', () => upRes.resume())
                }
              }
            } else if (!clientRes.writableEnded && !clientRes.write(chunk)) {
              upRes.pause()
              clientRes.once('drain', () => upRes.resume())
            }
          })
          upRes.on('end', () => {
            if (finalized) return
            finalized = true
            const rawCaptureBuf = Buffer.concat(captureChunks)
            const rawWireBuf = bufferForResponseHook ? Buffer.concat(wireChunks) : rawCaptureBuf
            const truncatedWire = resSize > MAX_CAPTURE_BODY
            const enc = String(upRes.headers['content-encoding'] ?? '')
            void (truncatedWire ? Promise.resolve({ buf: rawCaptureBuf, decompressed: !enc || enc === 'identity' }) : decompressCapture(rawCaptureBuf, enc)).then(async ({ buf, decompressed }) => {
              const ct = String(upRes.headers['content-type'] ?? '')
              const mimeType = ct.split(';')[0]?.trim() || 'application/octet-stream'
              const textual = /json|xml|html|text\/|javascript|css|graphql|x-www-form-urlencoded|svg/i.test(mimeType)
              const clipped = buf.length > MAX_CAPTURE_BODY ? buf.subarray(0, MAX_CAPTURE_BODY) : buf
              let finalStatus = upRes.statusCode ?? 200
              let finalStatusText = upRes.statusMessage ?? ''
              let finalHeaders = rawHeadersToPairs(upRes.rawHeaders)
              let finalBodyText = textual && decompressed ? clipped.toString('utf8') : clipped.toString('base64')
              let finalBase64 = !(textual && decompressed)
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
                const resAbort = new AbortController()
                const onClientClose = () => resAbort.abort()
                if (clientRes.destroyed) resAbort.abort()
                else clientRes.once('close', onClientClose)
                let resDec: ProxyResponseDecision
                try {
                  resDec = await this.deps.interceptResponse(effReq, snap, {
                    resourceType: inferResourceType(mimeType, acceptHdr),
                    sessionId,
                    projectId,
                    signal: resAbort.signal
                  })
                } catch {
                  resDec = { action: 'forward', response: snap, modified: false }
                } finally {
                  clientRes.off('close', onClientClose)
                }
                if (clientRes.destroyed) return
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
                  const bodyChanged = modRes.body !== snap.body || !!modRes.base64Encoded !== !!snap.base64Encoded
                  const allowBody = responseAllowsBody(effReq.method, finalStatus)
                  if (bodyChanged && allowBody) {
                    finalBodyText = modRes.body
                    finalBase64 = !!modRes.base64Encoded
                    const outBuf = finalBase64 ? Buffer.from(finalBodyText, 'base64') : Buffer.from(finalBodyText, 'utf8')
                    finalBodySize = outBuf.length
                    finalWireSize = outBuf.length
                    const sendHeaders = pairsToNodeHeaders(finalHeaders, new Set(['content-length', 'content-encoding']))
                    sendHeaders['Content-Length'] = String(outBuf.length)
                    if (!clientRes.headersSent) clientRes.writeHead(finalStatus, finalStatusText, sendHeaders)
                    if (!clientRes.writableEnded) clientRes.end(outBuf)
                  } else {
                    // Header-only modification or bodyless response (HEAD/204/304): preserve original wire body & Content-Encoding.
                    const sendHeaders = pairsToNodeHeaders(finalHeaders)
                    if (!clientRes.headersSent) clientRes.writeHead(finalStatus, finalStatusText, sendHeaders)
                    if (!clientRes.writableEnded) clientRes.end(allowBody ? rawWireBuf : undefined)
                  }
                } else {
                  if (!clientRes.headersSent) clientRes.writeHead(upRes.statusCode ?? 200, upRes.statusMessage, stripNodeHopByHop(upRes.headers))
                  if (!clientRes.writableEnded) clientRes.end(responseAllowsBody(effReq.method, upRes.statusCode ?? 200) ? rawWireBuf : undefined)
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
                postData: reqPreviewBuf.length ? (effReq.body || reqPreviewBuf.toString('utf8')) : undefined,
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
              this.deps.onRequest(record, bodyResult, projectId)
            })
          })
        }
      )
    } catch (err) {
      tunneledSocket?.destroy()
      if (!clientRes.headersSent) clientRes.writeHead(502)
      if (!clientRes.writableEnded) clientRes.end(`Proxy upstream error: ${err instanceof Error ? err.message : String(err)}`)
      return
    }
    clientRes.on('close', () => {
      if (!clientRes.writableEnded) up.destroy()
    })
    up.on('timeout', () => up.destroy(new Error('Upstream timed out')))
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
    clientSocket.pause()
    const started = Date.now()
    const rawUrl = clientReq.url || '/'
    const hostForUrl = (h: string, p?: number) => {
      const bare = h.includes(':') && !h.startsWith('[') ? `[${h}]` : h
      return p ? `${bare}:${p}` : bare
    }
    const hostHdr = fixedHost ? hostForUrl(fixedHost, fixedPort) : clientReq.headers.host || 'localhost'
    const parsedTarget = parseProxyTargetUrl(rawUrl, isTls ? 'wss' : 'ws', hostHdr, ['ws:', 'wss:', 'http:', 'https:'])
    if (!parsedTarget) {
      clientSocket.destroy()
      return
    }
    const effectiveTls = isTls || parsedTarget.protocol === 'wss:' || parsedTarget.protocol === 'https:'
    const target = new URL(parsedTarget.href.replace(/^http/i, 'ws'))

    const destHost = target.hostname.replace(/^\[|\]$/g, '')
    const destPort = target.port ? Number(target.port) : effectiveTls ? 443 : 80
    const upstreamProxyUrl = this.upstreamFor(destHost)
    let tunneled: net.Socket | undefined
    if (upstreamProxyUrl) {
      try {
        tunneled = await openProxyTunnel(upstreamProxyUrl, destHost, destPort, 15_000, undefined, this.deps.ignoreTlsErrors())
      } catch {
        clientSocket.destroy()
        return
      }
      if (clientSocket.destroyed) {
        tunneled.destroy()
        return
      }
    }

    const wsClientTls = effectiveTls ? this.deps.clientTls?.() : undefined
    let upstreamSocket: net.Socket | tls.TLSSocket
    try {
      upstreamSocket = effectiveTls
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
    } catch {
      tunneled?.destroy()
      clientSocket.destroy()
      return
    }

    upstreamSocket.setTimeout(15_000)
    upstreamSocket.once('timeout', () => upstreamSocket.destroy())
    upstreamSocket.on('error', () => clientSocket.destroy())
    clientSocket.on('close', () => upstreamSocket.destroy())

    const reqId = randomUUID()
    const sessionId = this.sessionId()
    const projectId = this.deps.projectId?.()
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
      scheme: effectiveTls ? 'wss' : 'ws',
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
    this.deps.onRequest({ ...wsRecord }, undefined, projectId)

    let seq = 0
    let handshakeDone = false
    let wsUpgraded = false
    let hsOverflow = false
    const MAX_WS_HANDSHAKE_BYTES = 64 * 1024
    let hsBuf: Buffer = Buffer.alloc(0)
    let pendingClientHead: Buffer = head.length ? Buffer.from(head) : Buffer.alloc(0)

    // Stateful RFC 6455 frame tapper that handles masking, fragmentation, and arbitrarily large frames without desyncing.
    const createTapper = (dir: 'sent' | 'received') => {
      let headerBuf: Buffer = Buffer.alloc(0)
      let inPayload = false
      let payloadRemaining = 0
      let payloadOffset = 0
      let maskKey: Buffer | null = null
      let curOpcode = 0
      let curFin = true
      let curTotal = 0
      let curPreview: Buffer[] = []
      let curPreviewLen = 0
      let fragOpcode: number | null = null
      let fragTotal = 0
      let fragPreview: Buffer[] = []
      let fragPreviewLen = 0

      const emitFrame = (opcode: number, chunks: Buffer[], totalBytes: number) => {
        const buf = Buffer.concat(chunks)
        const truncated = totalBytes > MAX_WS_FRAME_BYTES || buf.length > MAX_WS_FRAME_BYTES
        const slice = buf.length > MAX_WS_FRAME_BYTES ? buf.subarray(0, MAX_WS_FRAME_BYTES) : buf
        this.deps.onWsFrame?.(
          {
            requestId: reqId,
            seq: ++seq,
            direction: dir,
            opcode,
            data: opcode === 0x2 ? slice.toString('base64') : slice.toString('utf8'),
            size: totalBytes,
            truncated,
            timestamp: Date.now()
          },
          projectId
        )
      }

      const finishPayload = () => {
        inPayload = false
        const chunks = curPreview
        const total = curTotal
        curPreview = []
        curPreviewLen = 0
        if (curOpcode === 0x1 || curOpcode === 0x2) {
          if (curFin) {
            fragOpcode = null
            fragPreview = []
            fragPreviewLen = 0
            fragTotal = 0
            emitFrame(curOpcode, chunks, total)
          } else {
            fragOpcode = curOpcode
            fragPreview = chunks
            fragPreviewLen = chunks.reduce((n, b) => n + b.length, 0)
            fragTotal = total
          }
        } else if (curOpcode === 0x0 && fragOpcode !== null) {
          for (const c of chunks) {
            if (fragPreviewLen < MAX_WS_FRAME_BYTES) {
              const take = c.subarray(0, MAX_WS_FRAME_BYTES - fragPreviewLen)
              fragPreview.push(take)
              fragPreviewLen += take.length
            }
          }
          fragTotal += total
          if (curFin) {
            const op = fragOpcode
            const all = fragPreview
            const tot = fragTotal
            fragOpcode = null
            fragPreview = []
            fragPreviewLen = 0
            fragTotal = 0
            emitFrame(op, all, tot)
          }
        }
      }

      return (chunk: Buffer) => {
        let off = 0
        while (off < chunk.length) {
          if (inPayload) {
            const takeLen = Math.min(payloadRemaining, chunk.length - off)
            const isData = curOpcode === 0x0 || curOpcode === 0x1 || curOpcode === 0x2
            if (isData && curPreviewLen < MAX_WS_FRAME_BYTES) {
              const keep = Math.min(takeLen, MAX_WS_FRAME_BYTES - curPreviewLen)
              const copy = Buffer.from(chunk.subarray(off, off + keep))
              if (maskKey) {
                for (let i = 0; i < copy.length; i++) copy[i] ^= maskKey[(payloadOffset + i) & 3]
              }
              curPreview.push(copy)
              curPreviewLen += copy.length
            }
            payloadOffset += takeLen
            payloadRemaining -= takeLen
            off += takeLen
            if (payloadRemaining === 0) finishPayload()
            continue
          }

          // Parse 2..14 byte RFC 6455 frame header
          const avail = headerBuf.length ? Buffer.concat([headerBuf, chunk.subarray(off)]) : chunk.subarray(off)
          if (avail.length < 2) {
            headerBuf = Buffer.from(avail)
            return
          }
          const b0 = avail[0]
          const b1 = avail[1]
          const fin = (b0 & 0x80) !== 0
          const opcode = b0 & 0x0f
          const masked = (b1 & 0x80) !== 0
          let len = b1 & 0x7f
          let hdrLen = 2
          if (len === 126) {
            if (avail.length < 4) {
              headerBuf = Buffer.from(avail)
              return
            }
            len = avail.readUInt16BE(2)
            hdrLen = 4
          } else if (len === 127) {
            if (avail.length < 10) {
              headerBuf = Buffer.from(avail)
              return
            }
            const hi = avail.readUInt32BE(2)
            const lo = avail.readUInt32BE(6)
            len = hi * 0x100000000 + lo
            hdrLen = 10
          }
          const maskLen = masked ? 4 : 0
          if (avail.length < hdrLen + maskLen) {
            headerBuf = Buffer.from(avail)
            return
          }
          maskKey = masked ? Buffer.from(avail.subarray(hdrLen, hdrLen + 4)) : null
          const consumedFromChunk = hdrLen + maskLen - headerBuf.length
          headerBuf = Buffer.alloc(0)
          off += Math.max(0, consumedFromChunk)
          curFin = fin
          curOpcode = opcode
          curTotal = len
          curPreview = []
          curPreviewLen = 0
          payloadOffset = 0
          payloadRemaining = len
          if (len === 0) {
            inPayload = false
            finishPayload()
          } else {
            inPayload = true
          }
        }
      }
    }

    const tapServer = createTapper('received')
    const tapClient = createTapper('sent')

    const sendHandshake = () => {
      upstreamSocket.setTimeout(0)
      if (clientSocket.destroyed || upstreamSocket.destroyed) return
      const lines = [`GET ${target.pathname}${target.search} HTTP/1.1`, ...reqHeaders.map(([k, v]) => `${k}: ${v}`)]
      upstreamSocket.write(`${lines.join('\r\n')}\r\n\r\n`)
      if (pendingClientHead.length) {
        upstreamSocket.write(pendingClientHead)
      }
      clientSocket.resume()
    }
    if (effectiveTls) upstreamSocket.once('secureConnect', sendHandshake)
    else if (tunneled) sendHandshake()
    else upstreamSocket.once('connect', sendHandshake)

    upstreamSocket.on('data', (chunk: Buffer) => {
      if (!clientSocket.destroyed && !clientSocket.write(chunk)) {
        upstreamSocket.pause()
        clientSocket.once('drain', () => upstreamSocket.resume())
      }
      if (!handshakeDone) {
        if (hsOverflow) return
        if (hsBuf.length + chunk.length > MAX_WS_HANDSHAKE_BYTES) {
          hsOverflow = true
          hsBuf = Buffer.alloc(0)
          return
        }
        hsBuf = hsBuf.length ? Buffer.concat([hsBuf, chunk]) : Buffer.from(chunk)
        const sep = hsBuf.indexOf('\r\n\r\n')
        if (sep !== -1) {
          handshakeDone = true
          const headText = hsBuf.subarray(0, sep).toString('latin1')
          const [first = '', ...rest] = headText.split(/\r?\n/)
          const sm = first.match(/^HTTP\/\S+\s+(\d{3})(?:\s+(.*))?$/i)
          const status = sm ? Number(sm[1]) : 0
          const respHeaders: Header[] = []
          for (const line of rest) {
            const c = line.indexOf(':')
            if (c > 0) respHeaders.push([line.slice(0, c).trim(), line.slice(c + 1).trim()])
          }
          wsRecord.response = {
            status: status || 101,
            statusText: sm ? (sm[2] ?? '').trim() : '',
            protocol: status === 101 ? 'websocket' : 'HTTP/1.1',
            headers: respHeaders,
            mimeType: status === 101 ? 'websocket' : 'text/plain',
            fromCache: false
          }
          this.deps.onRequest({ ...wsRecord }, undefined, projectId)
          wsUpgraded = status === 101
          const extra = hsBuf.subarray(sep + 4)
          hsBuf = Buffer.alloc(0)
          if (wsUpgraded) {
            if (pendingClientHead.length) {
              tapClient(pendingClientHead)
              pendingClientHead = Buffer.alloc(0)
            }
            if (extra.length) tapServer(extra)
          }
        }
      } else if (wsUpgraded) {
        tapServer(chunk)
      }
    })

    clientSocket.on('data', (chunk: Buffer) => {
      if (!upstreamSocket.destroyed && !upstreamSocket.write(chunk)) {
        clientSocket.pause()
        upstreamSocket.once('drain', () => clientSocket.resume())
      }
      if (wsUpgraded) {
        tapClient(chunk)
      } else if (!handshakeDone && pendingClientHead.length < MAX_WS_HANDSHAKE_BYTES) {
        pendingClientHead = pendingClientHead.length ? Buffer.concat([pendingClientHead, chunk]) : Buffer.from(chunk)
      }
    })

    upstreamSocket.on('end', () => {
      if (!clientSocket.writableEnded) clientSocket.end()
    })
    clientSocket.on('end', () => {
      if (!upstreamSocket.writableEnded) upstreamSocket.end()
    })
    upstreamSocket.on('close', () => {
      wsRecord.finished = true
      wsRecord.duration = Date.now() - started
      this.deps.onRequest({ ...wsRecord }, undefined, projectId)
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
