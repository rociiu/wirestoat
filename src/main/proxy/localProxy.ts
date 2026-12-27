import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import tls from 'node:tls'
import zlib from 'node:zlib'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdir, readFile, stat, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'
import type { BodyResult, Header, LocalProxyConfig, LocalProxyState, NetworkRequest } from '@shared/types'

const execFileAsync = promisify(execFile)
const MAX_CAPTURE_BODY = 2 * 1024 * 1024
const MAX_DECOMPRESSED_BODY = 8 * 1024 * 1024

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
  return {
    enabled: r.enabled === true,
    host,
    port: Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : 8080,
    mitmTls: r.mitmTls !== false
  }
}

function rawHeadersToPairs(raw: string[]): Header[] {
  const out: Header[] = []
  for (let i = 0; i + 1 < raw.length; i += 2) out.push([raw[i], raw[i + 1]])
  return out
}

async function exists(p: string): Promise<boolean> {
  try {
    await stat(p)
    return true
  } catch {
    return false
  }
}

/**
 * Optional local HTTP/HTTPS developer proxy for capturing external clients (curl, mobile apps, SDKs)
 * into Tracebit's Traffic store. Off by default; generates a local CA on demand via OpenSSL for HTTPS MITM.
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
    private deps: {
      defaultSessionId: () => string
      isInScope: (url: string) => boolean
      ignoreTlsErrors: () => boolean
      onRequest: (req: NetworkRequest, body?: BodyResult) => void
      onStateChange: (state: LocalProxyState) => void
    }
  ) {
    this.caDir = caDir
  }

  get caCertPath(): string {
    return join(this.caDir, 'tracebit-local-ca.pem')
  }

  private get caKeyPath(): string {
    return join(this.caDir, 'tracebit-local-ca.key')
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
      await mkdir(this.caDir, { recursive: true })
      if ((await exists(this.caCertPath)) && (await exists(this.caKeyPath))) {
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
        '/CN=Tracebit Local Dev CA/O=Tracebit'
      ])
      this.caCertPem = await readFile(this.caCertPath, 'utf8')
      this.caKeyPem = await readFile(this.caKeyPath, 'utf8')
      return { certPem: this.caCertPem, certPath: this.caCertPath }
    })().finally(() => {
      this.caInFlight = null
    })
    return this.caInFlight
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
        this.hostCerts.set(clean, pair)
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
    const srv = http.createServer((req, res) => this.handleHttp(req, res, false))
    srv.on('connect', (req, clientSocket, head) => {
      void this.handleConnect(req, clientSocket as net.Socket, head)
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

  private handleHttp(clientReq: http.IncomingMessage, clientRes: http.ServerResponse, isTls: boolean, fixedHost?: string, fixedPort?: number): void {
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

    const reqChunks: Buffer[] = []
    let reqCaptured = 0
    let reqTotal = 0
    const outHeaders: Record<string, string | string[]> = {}
    for (const [k, v] of Object.entries(clientReq.headers)) {
      if (v !== undefined && k.toLowerCase() !== 'proxy-connection') outHeaders[k] = v
    }
    const mod = target.protocol === 'https:' ? https : http
    const up = mod.request(
      {
        protocol: target.protocol,
        hostname: target.hostname.replace(/^\[|\]$/g, ''),
        port: target.port ? Number(target.port) : target.protocol === 'https:' ? 443 : 80,
        path: `${target.pathname}${target.search}`,
        method: clientReq.method || 'GET',
        headers: outHeaders,
        ...(target.protocol === 'https:' && this.deps.ignoreTlsErrors() ? { rejectUnauthorized: false } : {})
      },
      (upRes) => {
        const resChunks: Buffer[] = []
        let resSize = 0
        if (!clientRes.headersSent) clientRes.writeHead(upRes.statusCode ?? 200, upRes.statusMessage, upRes.headers)
        upRes.on('data', (chunk: Buffer) => {
          if (!clientRes.writableEnded) clientRes.write(chunk)
          resSize += chunk.length
          if (resSize <= MAX_CAPTURE_BODY) resChunks.push(chunk)
        })
        upRes.on('end', () => {
          if (!clientRes.writableEnded) clientRes.end()
          const rawBuf = Buffer.concat(resChunks)
          const truncatedWire = resSize > MAX_CAPTURE_BODY
          const enc = String(upRes.headers['content-encoding'] ?? '')
          void (truncatedWire ? Promise.resolve(rawBuf) : decompressCapture(rawBuf, enc)).then((buf) => {
            const ct = String(upRes.headers['content-type'] ?? '')
            const mimeType = ct.split(';')[0]?.trim() || 'application/octet-stream'
            const textual = /json|xml|html|text\/|javascript|css|graphql|x-www-form-urlencoded|svg/i.test(mimeType)
            const clipped = buf.length > MAX_CAPTURE_BODY ? buf.subarray(0, MAX_CAPTURE_BODY) : buf
            const bodyResult: BodyResult = {
              body: textual ? clipped.toString('utf8') : clipped.toString('base64'),
              base64Encoded: !textual,
              size: buf.length,
              truncated: truncatedWire || buf.length > MAX_CAPTURE_BODY
            }
            const reqBody = Buffer.concat(reqChunks)
            const id = randomUUID()
            const record: NetworkRequest = {
              id,
              cdpId: `proxy:${id}`,
              tabId: 'proxy',
              sessionId: this.deps.defaultSessionId(),
              method: clientReq.method || 'GET',
              url: target.href,
              scheme: target.protocol.replace(':', ''),
              host: target.host,
              path: target.pathname || '/',
              query: target.search.replace(/^\?/, ''),
              headers: rawHeadersToPairs(clientReq.rawHeaders),
              postData: reqBody.length ? reqBody.toString('utf8') : undefined,
              postDataTruncated: reqTotal > MAX_CAPTURE_BODY || undefined,
              hasPostData: reqTotal > 0,
              resourceType: /json|xml|graphql/i.test(mimeType) ? 'Fetch' : /html/i.test(mimeType) ? 'Document' : 'Other',
              initiator: { type: 'other' },
              timestamp: started,
              duration: Date.now() - started,
              finished: true,
              inScope: this.deps.isInScope(target.href),
              source: 'proxy',
              response: {
                status: upRes.statusCode ?? 200,
                statusText: upRes.statusMessage ?? '',
                protocol: `HTTP/${upRes.httpVersion}`,
                headers: rawHeadersToPairs(upRes.rawHeaders),
                mimeType,
                fromCache: false,
                size: resSize,
                bodySize: buf.length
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
    clientReq.on('data', (c: Buffer) => {
      reqTotal += c.length
      if (reqCaptured < MAX_CAPTURE_BODY) {
        const take = c.subarray(0, MAX_CAPTURE_BODY - reqCaptured)
        reqChunks.push(take)
        reqCaptured += take.length
      }
      up.write(c)
    })
    clientReq.on('end', () => up.end())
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
      // Transparent TCP tunnel fallback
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
    const inner = http.createServer((innerReq, innerRes) => this.handleHttp(innerReq, innerRes, true, hostname, port === 443 ? undefined : port))
    inner.emit('connection', tlsSocket)
    tlsSocket.on('error', () => tlsSocket.destroy())
  }
}
