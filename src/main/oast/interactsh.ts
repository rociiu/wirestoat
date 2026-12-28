import { constants, createDecipheriv, generateKeyPairSync, privateDecrypt, randomBytes, randomUUID } from 'node:crypto'
import type { HttpEngine } from '../replay/engine'
import type { SendOptions } from '../replay/httpClient'

export interface InteractshSession {
  serverUrl: string
  serverHost: string
  correlationId: string
  secretKey: string
  publicKeyPem: string
  privateKeyPem: string
  registeredAt: number
}

const CORR_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789'

function randomAlphaNum(len: number): string {
  const bytes = randomBytes(len)
  let out = ''
  for (let i = 0; i < len; i++) out += CORR_CHARS[bytes[i] % CORR_CHARS.length]
  return out
}

export function normalizeInteractshServer(input: string): { serverUrl: string; serverHost: string } | null {
  const raw = input.trim().replace(/\/+$/, '')
  if (!raw) return null
  try {
    const u = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`)
    return { serverUrl: u.origin, serverHost: u.host }
  } catch {
    return null
  }
}

/**
 * Decrypt an Interactsh v2 `/poll` payload batch:
 * RSA-OAEP (SHA-256) decrypts `aes_key`, then AES-CFB decrypts each `[16-byte IV || ciphertext]` entry.
 */
export function decryptInteractshBatch(
  privateKeyPem: string,
  aesKeyB64: string,
  encryptedItems: string[]
): unknown[] {
  if (!aesKeyB64 || !encryptedItems.length) return []
  const aesKey = privateDecrypt(
    {
      key: privateKeyPem,
      padding: constants.RSA_PKCS1_OAEP_PADDING,
      oaepHash: 'sha256'
    },
    Buffer.from(aesKeyB64, 'base64')
  )
  const cipherAlg = aesKey.length === 16 ? 'aes-128-cfb' : aesKey.length === 24 ? 'aes-192-cfb' : 'aes-256-cfb'
  const decoded: unknown[] = []
  for (const item of encryptedItems) {
    if (typeof item !== 'string' || !item) continue
    try {
      const raw = Buffer.from(item, 'base64')
      if (raw.length <= 16) continue
      const iv = raw.subarray(0, 16)
      const ciphertext = raw.subarray(16)
      const decipher = createDecipheriv(cipherAlg, aesKey, iv)
      const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8')
      decoded.push(JSON.parse(plain))
    } catch {
      /* skip malformed individual interaction entry */
    }
  }
  return decoded
}

/**
 * Native Interactsh v2 client (register RSA keypair -> generate correlated subdomains -> poll & decrypt -> deregister).
 */
export class InteractshClient {
  private session: InteractshSession | null = null

  current(): InteractshSession | null {
    return this.session
  }

  /** Build a valid Interactsh callback hostname carrying both the 20-char correlationId and a per-payload tag. */
  buildHostname(tag: string): string {
    if (!this.session) return ''
    const cleanTag = tag.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 13).padEnd(13, '0')
    return `${this.session.correlationId}${cleanTag}.${this.session.serverHost}`
  }

  async ensureRegistered(
    serverInput: string,
    authToken: string,
    engine: HttpEngine,
    transportOpts: SendOptions
  ): Promise<InteractshSession> {
    const norm = normalizeInteractshServer(serverInput)
    if (!norm) throw new Error('Enter a valid Interactsh server domain (e.g. oast.pro or https://oast.internal).')
    if (this.session && this.session.serverUrl === norm.serverUrl) return this.session

    const { publicKey, privateKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
    })
    const correlationId = randomAlphaNum(20)
    const secretKey = randomUUID()
    const headers: Array<[string, string]> = [
      ['Content-Type', 'application/json'],
      ['Accept', 'application/json']
    ]
    if (authToken.trim()) headers.push(['Authorization', authToken.trim()])
    const body = JSON.stringify({
      'public-key': Buffer.from(publicKey, 'utf8').toString('base64'),
      'secret-key': secretKey,
      'correlation-id': correlationId
    })
    const res = await engine.send(
      { method: 'POST', url: `${norm.serverUrl}/register`, headers, body },
      { ...transportOpts, timeoutMs: 12_000 }
    )
    if (res.error || !res.response) throw new Error(res.error ?? 'Interactsh registration failed')
    if (res.response.status >= 400) {
      throw new Error(`Interactsh /register returned HTTP ${res.response.status}: ${res.response.body.slice(0, 120)}`)
    }
    this.session = {
      serverUrl: norm.serverUrl,
      serverHost: norm.serverHost,
      correlationId,
      secretKey,
      publicKeyPem: publicKey,
      privateKeyPem: privateKey,
      registeredAt: Date.now()
    }
    return this.session
  }

  async poll(
    serverInput: string,
    authToken: string,
    engine: HttpEngine,
    transportOpts: SendOptions
  ): Promise<unknown[]> {
    const sess = await this.ensureRegistered(serverInput, authToken, engine, transportOpts)
    const headers: Array<[string, string]> = [['Accept', 'application/json']]
    if (authToken.trim()) headers.push(['Authorization', authToken.trim()])
    const pollUrl = `${sess.serverUrl}/poll?id=${encodeURIComponent(sess.correlationId)}&secret=${encodeURIComponent(sess.secretKey)}`
    const res = await engine.send({ method: 'GET', url: pollUrl, headers, body: '' }, { ...transportOpts, timeoutMs: 12_000 })
    if (res.error || !res.response) throw new Error(res.error ?? 'Interactsh poll failed')
    if (res.response.status >= 400) throw new Error(`Interactsh /poll returned HTTP ${res.response.status}`)
    const parsed = JSON.parse(res.response.body) as { aes_key?: string; data?: string[]; extra?: string[] }
    const decrypted = Array.isArray(parsed.data) && parsed.aes_key ? decryptInteractshBatch(sess.privateKeyPem, parsed.aes_key, parsed.data) : []
    const extra: unknown[] = []
    if (Array.isArray(parsed.extra)) {
      for (const raw of parsed.extra) {
        if (typeof raw === 'string') {
          try {
            extra.push(JSON.parse(raw))
          } catch {
            /* ignore */
          }
        } else if (raw && typeof raw === 'object') {
          extra.push(raw)
        }
      }
    }
    return [...decrypted, ...extra]
  }

  async deregister(authToken: string, engine: HttpEngine, transportOpts: SendOptions): Promise<void> {
    const sess = this.session
    this.session = null
    if (!sess) return
    const headers: Array<[string, string]> = [['Content-Type', 'application/json']]
    if (authToken.trim()) headers.push(['Authorization', authToken.trim()])
    await engine
      .send(
        {
          method: 'POST',
          url: `${sess.serverUrl}/deregister`,
          headers,
          body: JSON.stringify({ 'correlation-id': sess.correlationId, 'secret-key': sess.secretKey })
        },
        { ...transportOpts, timeoutMs: 5_000 }
      )
      .catch(() => {})
  }

  reset(): void {
    this.session = null
  }
}
