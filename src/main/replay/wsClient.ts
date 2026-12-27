import http from 'node:http'
import https from 'node:https'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import type { Duplex } from 'node:stream'
import type { WsClientConnection, WsClientEvent, WsFrame } from '@shared/types'

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
const MAX_CLIENT_FRAMES = 1000
const MAX_FRAME_BYTES = 1024 * 1024

interface ActiveWs {
  conn: WsClientConnection
  socket: Duplex | null
  seq: number
  frames: WsFrame[]
  buffer: Buffer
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
export function parseServerFrame(buf: Buffer): { opcode: number; payload: Buffer; consumed: number } | null {
  if (buf.length < 2) return null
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
    len = Number(buf.readBigUInt64BE(2))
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
  return { opcode, payload, consumed: offset + maskLen + len }
}

/**
 * Standard standalone WebSocket client manager for testing in-scope `ws://` and `wss://` endpoints.
 * Supports text & binary messaging, automatic Ping/Pong handling, and clean lifecycle shutdown.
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

  connect(
    urlStr: string,
    opts?: { cookieHeader?: string; subprotocol?: string; ignoreTlsErrors?: boolean }
  ): Promise<WsClientConnection> {
    let parsed: URL
    try {
      parsed = new URL(urlStr)
    } catch {
      return Promise.reject(new Error('Invalid WebSocket URL'))
    }
    if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
      return Promise.reject(new Error('WebSocket URL must start with ws:// or wss://'))
    }

    const id = randomUUID()
    const conn: WsClientConnection = { id, url: parsed.href, status: 'connecting', createdAt: Date.now() }
    const active: ActiveWs = { conn, socket: null, seq: 0, frames: [], buffer: Buffer.alloc(0) }
    this.sessions.set(id, active)
    this.emit({ connectionId: id, connection: { ...conn } })

    const key = randomBytes(16).toString('base64')
    const expectedAccept = createHash('sha1').update(`${key}${WS_GUID}`).digest('base64')
    const isTls = parsed.protocol === 'wss:'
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
        hostname: parsed.hostname,
        port: parsed.port ? Number(parsed.port) : isTls ? 443 : 80,
        path: `${parsed.pathname}${parsed.search}`,
        method: 'GET',
        headers,
        timeout: 15_000,
        ...(isTls && opts?.ignoreTlsErrors ? { rejectUnauthorized: false } : {})
      })

      const fail = (message: string) => {
        conn.status = 'error'
        conn.error = message
        active.socket?.destroy()
        active.socket = null
        this.emit({ connectionId: id, connection: { ...conn } })
        if (!settled) {
          settled = true
          reject(new Error(message))
        }
      }

      req.on('upgrade', (res, socket, head) => {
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

        const onBytes = (chunk: Buffer) => {
          active.buffer = active.buffer.length ? Buffer.concat([active.buffer, chunk]) : chunk
          for (;;) {
            const parsedFrame = parseServerFrame(active.buffer)
            if (!parsedFrame) break
            active.buffer = active.buffer.subarray(parsedFrame.consumed)
            if (parsedFrame.opcode === 0x9) {
              // Ping -> reply with Pong
              socket.write(encodeClientFrame(0xA, parsedFrame.payload))
              continue
            }
            if (parsedFrame.opcode === 0x8) {
              // Close
              socket.end(encodeClientFrame(0x8, Buffer.alloc(0)))
              continue
            }
            if (parsedFrame.opcode === 0x1 || parsedFrame.opcode === 0x2) {
              const truncated = parsedFrame.payload.length > MAX_FRAME_BYTES
              const slice = truncated ? parsedFrame.payload.subarray(0, MAX_FRAME_BYTES) : parsedFrame.payload
              const frame: WsFrame = {
                requestId: id,
                seq: ++active.seq,
                direction: 'received',
                opcode: parsedFrame.opcode,
                data: parsedFrame.opcode === 0x2 ? slice.toString('base64') : slice.toString('utf8'),
                size: parsedFrame.payload.length,
                truncated,
                timestamp: Date.now()
              }
              this.recordFrame(active, frame)
            }
          }
        }

        if (head.length) onBytes(head)
        socket.on('data', onBytes)
        socket.on('error', (err) => fail(err.message))
        socket.on('close', () => {
          if (conn.status !== 'error') conn.status = 'closed'
          active.socket = null
          this.emit({ connectionId: id, connection: { ...conn } })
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

  close(connectionId: string): void {
    const active = this.sessions.get(connectionId)
    if (!active) return
    if (active.socket) {
      try {
        active.socket.end(encodeClientFrame(0x8, Buffer.alloc(0)))
      } catch {
        active.socket.destroy()
      }
      active.socket = null
    }
    active.conn.status = 'closed'
    this.emit({ connectionId, connection: { ...active.conn } })
  }

  closeAll(): void {
    for (const id of [...this.sessions.keys()]) this.close(id)
    this.sessions.clear()
  }

  private recordFrame(active: ActiveWs, frame: WsFrame): void {
    active.frames.push(frame)
    if (active.frames.length > MAX_CLIENT_FRAMES) active.frames.splice(0, active.frames.length - MAX_CLIENT_FRAMES)
    this.emit({ connectionId: active.conn.id, frame })
  }
}
