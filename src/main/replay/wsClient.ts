import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import tls from 'node:tls'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import type { Duplex } from 'node:stream'
import type { Header, WsClientConnection, WsClientEvent, WsFrame } from '@shared/types'
import { openProxyTunnel, shouldBypassProxy, type ClientTlsCredentials } from './httpClient'

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
const MAX_CLIENT_FRAMES = 1000
const MAX_FRAME_BYTES = 1024 * 1024
const MAX_SEND_BYTES = 10 * 1024 * 1024
const MAX_BUFFER_BYTES = 4 * 1024 * 1024
const MAX_SESSIONS = 50

interface ActiveWs {
  conn: WsClientConnection
  req: http.ClientRequest | null
  socket: Duplex | null
  abort: AbortController
  closed: boolean
  seq: number
  frames: WsFrame[]
  buffer: Buffer
  fragOpcode: number | null
  fragChunks: Buffer[]
  fragBytes: number
}

/** Encode an RFC 6455 client-to-server WebSocket frame (masked per spec). */
export function encodeClientFrame(opcode: number, payload: Buffer): Buffer {
  const mask = randomBytes(4)
  const len = payload.length
  let headerLen = 2
  if (len >= 126 && len < 65536) headerLen += 2
  else if (len >= 65536) headerLen += 8
  const out = Buffer.allocUnsafe(headerLen + 4 + len)
  out[0] = 0x80 | (opcode & 0x0f)
  let offset = 2
  if (len < 126) {
    out[1] = 0x80 | len
  } else if (len < 65536) {
    out[1] = 0x80 | 126
    out.writeUInt16BE(len, 2)
    offset = 4
  } else {
    out[1] = 0x80 | 127
    out.writeBigUInt64BE(BigInt(len), 2)
    offset = 10
  }
  mask.copy(out, offset)
  offset += 4
  for (let i = 0; i < len; i++) out[offset + i] = payload[i] ^ mask[i & 3]
  return out
}

/** Parse one complete RFC 6455 frame from `buf`, or return null if more bytes are needed. */
export function parseServerFrame(
  buf: Buffer
): { fin: boolean; rsv: number; opcode: number; masked: boolean; payload: Buffer; consumed: number } | null {
  if (buf.length < 2) return null
  const fin = (buf[0] & 0x80) !== 0
  const rsv = (buf[0] >> 4) & 0x07
  const opcode = buf[0] & 0x0f
  const masked = (buf[1] & 0x80) !== 0
  let len = buf[1] & 0x7f
  let offset = 2
  if (len === 126) {
    if (buf.length < 4) return null
    len = buf.readUInt16BE(2)
    offset = 4
  } else if (len === 127) {
    if (buf.length < 10) return null
    const bigLen = buf.readBigUInt64BE(2)
    if (bigLen > BigInt(MAX_BUFFER_BYTES)) throw new Error('WebSocket frame exceeds maximum buffer size')
    len = Number(bigLen)
    offset = 10
  }
  const maskLen = masked ? 4 : 0
  if (buf.length < offset + maskLen + len) return null
  let payload = buf.subarray(offset + maskLen, offset + maskLen + len)
  if (masked) {
    const mask = buf.subarray(offset, offset + 4)
    const unmasked = Buffer.allocUnsafe(len)
    for (let i = 0; i < len; i++) unmasked[i] = payload[i] ^ mask[i & 3]
    payload = unmasked
  } else {
    payload = Buffer.from(payload)
  }
  return { fin, rsv, opcode, masked, payload, consumed: offset + maskLen + len }
}

function stripCrlf(value: string): string {
  return value.replace(/[\r\n]+/g, '')
}

function stripUrlCredentials(u: URL): string {
  if (!u.username && !u.password) return u.href
  const clean = new URL(u.href)
  clean.username = ''
  clean.password = ''
  return clean.href
}

/**
 * Standard standalone WebSocket client manager for testing in-scope `ws://` and `wss://` endpoints.
 * Supports text & binary messaging, RFC 6455 fragmented frames, automatic Ping/Pong handling,
 * optional upstream proxy tunneling, and clean lifecycle shutdown.
 */
export class WsClientManager {
  private sessions = new Map<string, ActiveWs>()

  constructor(private emit: (event: WsClientEvent) => void) {}

  list(): WsClientConnection[] {
    return [...this.sessions.values()].map((s) => s.conn).sort((a, b) => b.createdAt - a.createdAt)
  }

  frames(connectionId: string): WsFrame[] {
    return [...(this.sessions.get(connectionId)?.frames ?? [])]
  }

  private pruneClosedSessions(): void {
    if (this.sessions.size <= MAX_SESSIONS) return
    const closed = [...this.sessions.entries()]
      .filter(([, s]) => s.conn.status === 'closed' || s.conn.status === 'error')
      .sort((a, b) => a[1].conn.createdAt - b[1].conn.createdAt)
    while (this.sessions.size > MAX_SESSIONS && closed.length) {
      const [oldId] = closed.shift()!
      this.sessions.delete(oldId)
    }
  }

  async connect(
    urlStr: string,
    opts?: {
      cookieHeader?: string
      subprotocol?: string
      ignoreTlsErrors?: boolean
      upstreamProxy?: string
      proxyBypass?: string
      clientTls?: ClientTlsCredentials
      defaultUserAgent?: string
      extraHeaders?: Header[]
    }
  ): Promise<WsClientConnection> {
    let parsed: URL
    try {
      parsed = new URL(urlStr)
    } catch {
      throw new Error('Invalid WebSocket URL')
    }
    if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
      throw new Error('WebSocket URL must start with ws:// or wss://')
    }

    const id = randomUUID()
    const conn: WsClientConnection = { id, url: stripUrlCredentials(parsed), status: 'connecting', createdAt: Date.now() }
    const active: ActiveWs = {
      conn,
      req: null,
      socket: null,
      abort: new AbortController(),
      closed: false,
      seq: 0,
      frames: [],
      buffer: Buffer.alloc(0),
      fragOpcode: null,
      fragChunks: [],
      fragBytes: 0
    }
    this.sessions.set(id, active)
    this.pruneClosedSessions()
    this.emit({ connectionId: id, connection: { ...conn } })

    const isTls = parsed.protocol === 'wss:'
    const destHost = parsed.hostname.replace(/^\[|\]$/g, '')
    const destPort = parsed.port ? Number(parsed.port) : isTls ? 443 : 80

    let tunneledSocket: net.Socket | undefined
    if (opts?.upstreamProxy?.trim() && !shouldBypassProxy(destHost, opts.proxyBypass)) {
      let proxyUrl: URL
      try {
        proxyUrl = new URL(opts.upstreamProxy.trim())
      } catch {
        active.closed = true
        conn.status = 'error'
        conn.error = `Invalid upstream proxy URL: ${opts.upstreamProxy}`
        this.emit({ connectionId: id, connection: { ...conn } })
        throw new Error(conn.error)
      }
      try {
        tunneledSocket = await openProxyTunnel(proxyUrl, destHost, destPort, 15_000, active.abort.signal, !!opts.ignoreTlsErrors)
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        if (!active.closed) {
          active.closed = true
          conn.status = 'error'
          conn.error = msg
          this.emit({ connectionId: id, connection: { ...conn } })
        }
        throw new Error(msg)
      }
      if (active.closed) {
        tunneledSocket.destroy()
        throw new Error('WebSocket connection closed')
      }
    }

    const key = randomBytes(16).toString('base64')
    const expectedAccept = createHash('sha1').update(`${key}${WS_GUID}`).digest('base64')
    const headers: Record<string, string> = {
      Connection: 'Upgrade',
      Upgrade: 'websocket',
      'Sec-WebSocket-Version': '13',
      'Sec-WebSocket-Key': key
    }
    if (opts?.defaultUserAgent?.trim()) headers['User-Agent'] = stripCrlf(opts.defaultUserAgent.trim())
    if (opts?.extraHeaders?.length) {
      for (const [hk, hv] of opts.extraHeaders) {
        const cleanK = stripCrlf(hk).trim()
        const lower = cleanK.toLowerCase()
        if (!cleanK || lower === 'connection' || lower === 'upgrade' || lower.startsWith('sec-websocket-')) continue
        headers[cleanK] = stripCrlf(hv)
      }
    }
    if (opts?.cookieHeader) headers.Cookie = stripCrlf(opts.cookieHeader)
    const requestedSubprotocols = opts?.subprotocol?.trim()
      ? opts.subprotocol
          .split(',')
          .map((s) => stripCrlf(s).trim())
          .filter(Boolean)
      : []
    if (requestedSubprotocols.length) headers['Sec-WebSocket-Protocol'] = requestedSubprotocols.join(', ')

    const clientTlsOpts = opts?.clientTls
      ? {
          ...(opts.clientTls.pfx ? { pfx: opts.clientTls.pfx } : {}),
          ...(opts.clientTls.cert ? { cert: opts.clientTls.cert } : {}),
          ...(opts.clientTls.key ? { key: opts.clientTls.key } : {}),
          ...(opts.clientTls.passphrase ? { passphrase: opts.clientTls.passphrase } : {})
        }
      : {}

    return new Promise((resolve, reject) => {
      let settled = false

      const clearBuffers = () => {
        active.buffer = Buffer.alloc(0)
        active.fragOpcode = null
        active.fragChunks = []
        active.fragBytes = 0
      }

      const fail = (message: string) => {
        const alreadyClosed = active.closed
        active.closed = true
        if (active.req) {
          active.req.destroy()
          active.req = null
        }
        if (active.socket) {
          active.socket.destroy()
          active.socket = null
        }
        clearBuffers()
        if (!alreadyClosed) {
          conn.status = 'error'
          conn.error = message
          this.emit({ connectionId: id, connection: { ...conn } })
        }
        if (!settled) {
          settled = true
          reject(new Error(message))
        }
      }

      let req: http.ClientRequest
      try {
        req = (isTls ? https : http).request({
          protocol: isTls ? 'https:' : 'http:',
          hostname: destHost,
          port: destPort,
          path: `${parsed.pathname}${parsed.search}`,
          method: 'GET',
          headers,
          timeout: 15_000,
          ...(isTls
            ? {
                ...(opts?.ignoreTlsErrors ? { rejectUnauthorized: false } : {}),
                ...(!net.isIP(destHost) ? { servername: destHost } : {}),
                ...clientTlsOpts
              }
            : {}),
          ...(tunneledSocket
            ? {
                createConnection: () =>
                  isTls
                    ? tls.connect({
                        socket: tunneledSocket!,
                        servername: net.isIP(destHost) ? undefined : destHost,
                        rejectUnauthorized: !opts?.ignoreTlsErrors,
                        ...clientTlsOpts
                      })
                    : tunneledSocket!
              }
            : {})
        })
      } catch (e) {
        tunneledSocket?.destroy()
        fail(e instanceof Error ? e.message : String(e))
        return
      }
      active.req = req

      req.on('upgrade', (res, socket, head) => {
        active.req = null
        socket.setTimeout(0)
        if (active.closed) {
          socket.destroy()
          if (!settled) {
            settled = true
            reject(new Error('WebSocket connection closed'))
          }
          return
        }
        const accept = res.headers['sec-websocket-accept']
        if (accept !== expectedAccept) {
          socket.destroy()
          return fail('Server returned an invalid Sec-WebSocket-Accept header')
        }
        const serverSubproto = typeof res.headers['sec-websocket-protocol'] === 'string' ? res.headers['sec-websocket-protocol'].trim() : ''
        if (serverSubproto && requestedSubprotocols.length && !requestedSubprotocols.includes(serverSubproto)) {
          socket.destroy()
          return fail(`Server selected unexpected subprotocol "${serverSubproto}"`)
        }
        active.socket = socket
        conn.status = 'open'
        this.emit({ connectionId: id, connection: { ...conn } })
        if (!settled) {
          settled = true
          resolve({ ...conn })
        }

        const emitDataFrame = (opcode: number, payload: Buffer, totalBytes: number) => {
          const truncated = totalBytes > MAX_FRAME_BYTES || payload.length > MAX_FRAME_BYTES
          const slice = payload.length > MAX_FRAME_BYTES ? payload.subarray(0, MAX_FRAME_BYTES) : payload
          const frame: WsFrame = {
            requestId: id,
            seq: ++active.seq,
            direction: 'received',
            opcode,
            data: opcode === 0x2 ? slice.toString('base64') : slice.toString('utf8'),
            size: totalBytes,
            truncated,
            timestamp: Date.now()
          }
          this.recordFrame(active, frame)
        }

        const onBytes = (chunk: Buffer) => {
          if (active.closed) return
          if (active.buffer.length + chunk.length > MAX_BUFFER_BYTES) {
            fail('WebSocket frame exceeded maximum buffer size')
            return
          }
          active.buffer = active.buffer.length ? Buffer.concat([active.buffer, chunk]) : chunk
          for (;;) {
            if (active.closed) return
            let parsedFrame: ReturnType<typeof parseServerFrame>
            try {
              parsedFrame = parseServerFrame(active.buffer)
            } catch (e) {
              fail(e instanceof Error ? e.message : String(e))
              return
            }
            if (!parsedFrame) break
            // Avoid pinning large original slab backing buffers once consumed.
            if (parsedFrame.consumed >= active.buffer.length) {
              active.buffer = Buffer.alloc(0)
            } else {
              const tail = active.buffer.subarray(parsedFrame.consumed)
              active.buffer = active.buffer.buffer.byteLength > 64 * 1024 && tail.length < 16 * 1024 ? Buffer.from(tail) : tail
            }

            if (parsedFrame.masked) {
              fail('Protocol error: server sent a masked WebSocket frame')
              return
            }
            if (parsedFrame.rsv !== 0) {
              fail('Protocol error: server set non-zero RSV bits without negotiated extension')
              return
            }

            const isControl = parsedFrame.opcode >= 0x8
            if (isControl && (!parsedFrame.fin || parsedFrame.payload.length > 125)) {
              fail('Protocol error: invalid WebSocket control frame')
              return
            }

            if (parsedFrame.opcode === 0x9) {
              // Ping -> reply with Pong (bounded <= 125 bytes per RFC 6455 §5.5)
              if (!socket.destroyed && !socket.writableEnded) {
                socket.write(encodeClientFrame(0xa, parsedFrame.payload))
              }
              continue
            }
            if (parsedFrame.opcode === 0xa) continue // Pong
            if (parsedFrame.opcode === 0x8) {
              // Close handshake: echo valid 2-byte status code if present, stop processing immediately.
              const closePayload = parsedFrame.payload.length >= 2 ? parsedFrame.payload.subarray(0, 2) : Buffer.alloc(0)
              active.closed = true
              clearBuffers()
              conn.status = 'closed'
              active.socket = null
              try {
                if (!socket.destroyed && !socket.writableEnded) {
                  socket.end(encodeClientFrame(0x8, closePayload))
                }
              } catch {
                socket.destroy()
              }
              const forceDestroy = setTimeout(() => socket.destroy(), 2000)
              forceDestroy.unref?.()
              socket.once('close', () => clearTimeout(forceDestroy))
              this.emit({ connectionId: id, connection: { ...conn } })
              return
            }
            if (parsedFrame.opcode === 0x1 || parsedFrame.opcode === 0x2) {
              if (active.fragOpcode !== null) {
                fail('Protocol error: new data frame received before fragmented message completed')
                return
              }
              if (parsedFrame.fin) {
                emitDataFrame(parsedFrame.opcode, parsedFrame.payload, parsedFrame.payload.length)
              } else {
                active.fragOpcode = parsedFrame.opcode
                active.fragBytes = parsedFrame.payload.length
                active.fragChunks = [parsedFrame.payload.subarray(0, MAX_FRAME_BYTES)]
              }
            } else if (parsedFrame.opcode === 0x0) {
              if (active.fragOpcode === null) {
                fail('Protocol error: unexpected continuation frame')
                return
              }
              const kept = active.fragChunks.reduce((n, b) => n + b.length, 0)
              if (kept < MAX_FRAME_BYTES) {
                active.fragChunks.push(parsedFrame.payload.subarray(0, MAX_FRAME_BYTES - kept))
              }
              active.fragBytes += parsedFrame.payload.length
              if (parsedFrame.fin) {
                const opcode = active.fragOpcode
                const payload = Buffer.concat(active.fragChunks)
                const total = active.fragBytes
                active.fragOpcode = null
                active.fragChunks = []
                active.fragBytes = 0
                emitDataFrame(opcode, payload, total)
              }
            } else {
              fail(`Protocol error: unsupported WebSocket opcode 0x${parsedFrame.opcode.toString(16)}`)
              return
            }
          }
        }

        if (head.length) onBytes(head)
        socket.on('data', onBytes)
        socket.on('error', (err) => fail(err.message))
        socket.on('close', () => {
          clearBuffers()
          active.socket = null
          if (!active.closed) {
            active.closed = true
            if (conn.status !== 'error') conn.status = 'closed'
            this.emit({ connectionId: id, connection: { ...conn } })
          }
        })
      })

      req.on('response', (res) => {
        res.destroy()
        fail(`Server responded HTTP ${res.statusCode ?? 0} instead of 101 Switching Protocols`)
      })
      req.on('timeout', () => {
        req.destroy()
        fail('WebSocket handshake timed out')
      })
      req.on('error', (err) => fail(err.message))
      req.on('close', () => {
        if (!settled) fail('WebSocket connection closed')
      })
      req.end()
    })
  }

  send(connectionId: string, data: string, binary = false): WsFrame {
    const active = this.sessions.get(connectionId)
    if (!active || !active.socket || active.closed || active.conn.status !== 'open' || active.socket.destroyed || active.socket.writableEnded) {
      throw new Error('WebSocket connection is not open')
    }
    const payload = binary ? Buffer.from(data.trim(), 'base64') : Buffer.from(data, 'utf8')
    if (payload.length > MAX_SEND_BYTES) {
      throw new Error(`WebSocket message exceeds the ${MAX_SEND_BYTES / (1024 * 1024)} MB send limit`)
    }
    const opcode = binary ? 0x2 : 0x1
    active.socket.write(encodeClientFrame(opcode, payload))
    const truncated = payload.length > MAX_FRAME_BYTES
    const previewSlice = truncated ? payload.subarray(0, MAX_FRAME_BYTES) : payload
    const frame: WsFrame = {
      requestId: connectionId,
      seq: ++active.seq,
      direction: 'sent',
      opcode,
      data: binary ? previewSlice.toString('base64') : truncated ? previewSlice.toString('utf8') : data,
      size: payload.length,
      truncated,
      timestamp: Date.now()
    }
    this.recordFrame(active, frame)
    return frame
  }

  close(connectionId: string, silent = false): void {
    const active = this.sessions.get(connectionId)
    if (!active) return
    active.closed = true
    active.abort.abort()
    active.buffer = Buffer.alloc(0)
    active.fragOpcode = null
    active.fragChunks = []
    active.fragBytes = 0
    if (active.req) {
      active.req.destroy(new Error('WebSocket connection closed'))
      active.req = null
    }
    if (active.socket) {
      const sock = active.socket
      active.socket = null
      try {
        if (!sock.destroyed && !sock.writableEnded) {
          sock.end(encodeClientFrame(0x8, Buffer.alloc(0)))
        }
      } catch {
        sock.destroy()
      }
      const forceDestroy = setTimeout(() => sock.destroy(), 2000)
      forceDestroy.unref?.()
      sock.once('close', () => clearTimeout(forceDestroy))
    }
    active.conn.status = 'closed'
    if (!silent) this.emit({ connectionId, connection: { ...active.conn } })
  }

  closeAll(): void {
    for (const id of [...this.sessions.keys()]) this.close(id, true)
    this.sessions.clear()
  }

  private recordFrame(active: ActiveWs, frame: WsFrame): void {
    active.frames.push(frame)
    if (active.frames.length > MAX_CLIENT_FRAMES) active.frames.splice(0, active.frames.length - MAX_CLIENT_FRAMES)
    this.emit({ connectionId: active.conn.id, frame })
  }
}
