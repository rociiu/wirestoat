import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import tls from 'node:tls'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import type { Duplex } from 'node:stream'
import type { WsClientConnection, WsClientEvent, WsFrame } from '@shared/types'
import { openProxyTunnel, shouldBypassProxy } from './httpClient'

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
const MAX_CLIENT_FRAMES = 1000
const MAX_FRAME_BYTES = 1024 * 1024
const MAX_BUFFER_BYTES = 4 * 1024 * 1024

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
export function parseServerFrame(buf: Buffer): { fin: boolean; opcode: number; payload: Buffer; consumed: number } | null {
  if (buf.length < 2) return null
  const fin = (buf[0] & 0x80) !== 0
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
  return { fin, opcode, payload, consumed: offset + maskLen + len }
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
    return this.sessions.get(connectionId)?.frames ?? []
  }

  async connect(
    urlStr: string,
    opts?: { cookieHeader?: string; subprotocol?: string; ignoreTlsErrors?: boolean; upstreamProxy?: string; proxyBypass?: string }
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
    const conn: WsClientConnection = { id, url: parsed.href, status: 'connecting', createdAt: Date.now() }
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
    if (opts?.cookieHeader) headers.Cookie = opts.cookieHeader
    if (opts?.subprotocol?.trim()) headers['Sec-WebSocket-Protocol'] = opts.subprotocol.trim()

    return new Promise((resolve, reject) => {
      let settled = false
      const req = (isTls ? https : http).request({
        protocol: isTls ? 'https:' : 'http:',
        hostname: destHost,
        port: destPort,
        path: `${parsed.pathname}${parsed.search}`,
        method: 'GET',
        headers,
        timeout: 15_000,
        ...(isTls && opts?.ignoreTlsErrors ? { rejectUnauthorized: false } : {}),
        ...(tunneledSocket
          ? {
              createConnection: () =>
                isTls
                  ? tls.connect({
                      socket: tunneledSocket!,
                      servername: net.isIP(destHost) ? undefined : destHost,
                      rejectUnauthorized: !opts?.ignoreTlsErrors
                    })
                  : tunneledSocket!
            }
          : {})
      })
      active.req = req

      const fail = (message: string) => {
        active.req = null
        active.socket?.destroy()
        active.socket = null
        if (!active.closed) {
          conn.status = 'error'
          conn.error = message
          this.emit({ connectionId: id, connection: { ...conn } })
        }
        if (!settled) {
          settled = true
          reject(new Error(message))
        }
      }

      req.on('upgrade', (res, socket, head) => {
        active.req = null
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
            let parsedFrame: ReturnType<typeof parseServerFrame>
            try {
              parsedFrame = parseServerFrame(active.buffer)
            } catch (e) {
              fail(e instanceof Error ? e.message : String(e))
              return
            }
            if (!parsedFrame) break
            active.buffer = active.buffer.subarray(parsedFrame.consumed)
            if (parsedFrame.opcode === 0x9) {
              // Ping -> reply with Pong
              socket.write(encodeClientFrame(0xA, parsedFrame.payload))
              continue
            }
            if (parsedFrame.opcode === 0xA) continue // Pong
            if (parsedFrame.opcode === 0x8) {
              // Close
              socket.end(encodeClientFrame(0x8, Buffer.alloc(0)))
              continue
            }
            if (parsedFrame.opcode === 0x1 || parsedFrame.opcode === 0x2) {
              if (parsedFrame.fin) {
                active.fragOpcode = null
                active.fragChunks = []
                active.fragBytes = 0
                emitDataFrame(parsedFrame.opcode, parsedFrame.payload, parsedFrame.payload.length)
              } else {
                active.fragOpcode = parsedFrame.opcode
                active.fragBytes = parsedFrame.payload.length
                active.fragChunks = [parsedFrame.payload.subarray(0, MAX_FRAME_BYTES)]
              }
            } else if (parsedFrame.opcode === 0x0 && active.fragOpcode !== null) {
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
            }
          }
        }

        if (head.length) onBytes(head)
        socket.on('data', onBytes)
        socket.on('error', (err) => fail(err.message))
        socket.on('close', () => {
          if (conn.status !== 'error') conn.status = 'closed'
          active.socket = null
          if (!active.closed) this.emit({ connectionId: id, connection: { ...conn } })
        })
      })

      req.on('response', (res) => {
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
    if (!active || !active.socket || active.conn.status !== 'open') {
      throw new Error('WebSocket connection is not open')
    }
    const payload = binary ? Buffer.from(data.trim(), 'base64') : Buffer.from(data, 'utf8')
    const opcode = binary ? 0x2 : 0x1
    active.socket.write(encodeClientFrame(opcode, payload))
    const frame: WsFrame = {
      requestId: connectionId,
      seq: ++active.seq,
      direction: 'sent',
      opcode,
      data: binary ? payload.toString('base64') : data,
      size: payload.length,
      truncated: false,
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
    if (active.req) {
      active.req.destroy(new Error('WebSocket connection closed'))
      active.req = null
    }
    if (active.socket) {
      try {
        active.socket.end(encodeClientFrame(0x8, Buffer.alloc(0)))
      } catch {
        active.socket.destroy()
      }
      active.socket = null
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
