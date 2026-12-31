import { constants, createDecipheriv, createHash, generateKeyPair, privateDecrypt, randomBytes, randomUUID } from 'node:crypto'
import { promisify } from 'node:util'
import type { HttpEngine } from '../replay/engine'
import type { SendOptions } from '../replay/httpClient'

const generateKeyPairAsync = promisify(generateKeyPair)
const MAX_INTERACTSH_BATCH = 500
const MAX_INTERACTSH_ITEM_CHARS = 512 * 1024

export interface InteractshSession {
  serverUrl: string
  serverHost: string
  correlationId: string
  secretKey: string
  publicKeyPem: string
  privateKeyPem: string
  authFingerprint: string
  registeredAt: number
}

const CORR_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789'

function randomAlphaNum(len: number): string {
  let out = ''
  // Rejection sampling (< 252 = 7 * 36) eliminates modulo bias.
  while (out.length < len) {
    const bytes = randomBytes(len * 2)
    for (let i = 0; i < bytes.length && out.length < len; i++) {
      if (bytes[i] < 252) out += CORR_CHARS[bytes[i] % CORR_CHARS.length]
    }
  }
  return out
}

function hashToken(token: string): string {
  return createHash('sha256').update(token.trim(), 'utf8').digest('hex')
}

export function normalizeInteractshServer(input: string): { serverUrl: string; serverHost: string } | null {
  const raw = input.trim().replace(/\/+$/, '')
  if (!raw) return null
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw) && !/^https?:\/\//i.test(raw)) return null
  try {
    const u = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
    const serverHost = u.hostname.replace(/^\[|\]$/g, '').toLowerCase()
    if (!serverHost) return null
    return { serverUrl: u.origin, serverHost }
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
  let cipherAlg: 'aes-128-cfb' | 'aes-192-cfb' | 'aes-256-cfb'
  if (aesKey.length === 16) cipherAlg = 'aes-128-cfb'
  else if (aesKey.length === 24) cipherAlg = 'aes-192-cfb'
  else if (aesKey.length === 32) cipherAlg = 'aes-256-cfb'
  else throw new Error(`Invalid Interactsh AES key length (${aesKey.length} bytes)`)

  const decoded: unknown[] = []
  for (const item of encryptedItems.slice(0, MAX_INTERACTSH_BATCH)) {
    if (typeof item !== 'string' || !item || item.length > MAX_INTERACTSH_ITEM_CHARS) continue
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
  private generation = 0
  private registerInFlight: { key: string; gen: number; promise: Promise<InteractshSession> } | null = null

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
    const authFingerprint = hashToken(authToken)
    if (this.session && this.session.serverUrl === norm.serverUrl && this.session.authFingerprint === authFingerprint) {
      return this.session
    }
    const regKey = `${norm.serverUrl}|${authFingerprint}`
    if (this.registerInFlight && this.registerInFlight.key === regKey && this.registerInFlight.gen === this.generation) {
      return this.registerInFlight.promise
    }
    const gen = this.generation
    const promise = (async (): Promise<InteractshSession> => {
      const { publicKey, privateKey } = await generateKeyPairAsync('rsa', {
        modulusLength: 2048,
        publicKeyEncoding: { type: 'spki', format: 'pem' },
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
      })
      if (this.generation !== gen) throw new Error('Interactsh session was reset during registration')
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
        { ...transportOpts, followRedirects: false, rawWire: false, timeoutMs: 12_000 }
      )
      if (this.generation !== gen) throw new Error('Interactsh session was reset during registration')
      if (res.error || !res.response) throw new Error(res.error ?? 'Interactsh registration failed')
      if (res.response.status >= 400) {
        throw new Error(`Interactsh /register returned HTTP ${res.response.status}: ${res.response.body.slice(0, 120)}`)
      }
      const sess: InteractshSession = {
        serverUrl: norm.serverUrl,
        serverHost: norm.serverHost,
        correlationId,
        secretKey,
        publicKeyPem: publicKey,
        privateKeyPem: privateKey,
        authFingerprint,
        registeredAt: Date.now()
      }
      this.session = sess
      return sess
    })().finally(() => {
      if (this.registerInFlight?.promise === promise) this.registerInFlight = null
    })
    this.registerInFlight = { key: regKey, gen, promise }
    return promise
  }

  async poll(
    serverInput: string,
    authToken: string,
    engine: HttpEngine,
    transportOpts: SendOptions
  ): Promise<unknown[]> {
    const gen = this.generation
    const sess = await this.ensureRegistered(serverInput, authToken, engine, transportOpts)
    const headers: Array<[string, string]> = [['Accept', 'application/json']]
    if (authToken.trim()) headers.push(['Authorization', authToken.trim()])
    const pollUrl = `${sess.serverUrl}/poll?id=${encodeURIComponent(sess.correlationId)}&secret=${encodeURIComponent(sess.secretKey)}`
    const res = await engine.send(
      { method: 'GET', url: pollUrl, headers, body: '' },
      { ...transportOpts, followRedirects: false, rawWire: false, timeoutMs: 12_000 }
    )
    if (this.generation !== gen) return []
    if (res.error || !res.response) throw new Error(res.error ?? 'Interactsh poll failed')
    if (res.response.status >= 400) {
      if (res.response.status === 400 || res.response.status === 401 || res.response.status === 404) {
        if (this.session === sess) this.session = null
      }
      throw new Error(`Interactsh /poll returned HTTP ${res.response.status}`)
    }
    if (res.response.truncated) {
      throw new Error('Interactsh /poll response was truncated')
    }
    let parsed: { aes_key?: string; data?: string[]; extra?: unknown[] }
    try {
      parsed = JSON.parse(res.response.body) as { aes_key?: string; data?: string[]; extra?: unknown[] }
    } catch {
      throw new Error('Interactsh /poll did not return valid JSON')
    }
    let decrypted: unknown[] = []
    if (Array.isArray(parsed.data) && parsed.aes_key) {
      try {
        decrypted = decryptInteractshBatch(sess.privateKeyPem, parsed.aes_key, parsed.data)
      } catch (e) {
        if (this.session === sess) this.session = null
        throw new Error(`Interactsh decryption failed: ${e instanceof Error ? e.message : String(e)}`)
      }
    }
    const extra: unknown[] = []
    if (Array.isArray(parsed.extra)) {
      for (const raw of parsed.extra.slice(0, MAX_INTERACTSH_BATCH)) {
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
    this.generation++
    this.registerInFlight = null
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
        { ...transportOpts, followRedirects: false, rawWire: false, timeoutMs: 5_000 }
      )
      .catch(() => {})
  }

  reset(): void {
    this.generation++
    this.registerInFlight = null
    this.session = null
  }
}
