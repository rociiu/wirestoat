import { constants, createCipheriv, generateKeyPairSync, publicEncrypt, randomBytes } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { signJwt, verifyJwt } from '../src/main/decoder/crypto'
import { decryptInteractshBatch, InteractshClient, normalizeInteractshServer } from '../src/main/oast/interactsh'
import { WirestoatDb } from '../src/main/db/database'
import { Controller } from '../src/main/controller'
import type { HttpEngine } from '../src/main/replay/engine'

vi.mock('electron', () => ({
  session: { fromPartition: () => ({ cookies: { get: async () => [] }, setProxy: async () => {} }) },
  dialog: {},
  BaseWindow: class {},
  BrowserWindow: class {},
  WebContentsView: class {},
  Menu: {},
  clipboard: {}
}))

describe('Expanded JWT Workbench (HS/RS/ES/PS/none & JWK/JWKS)', () => {
  it('signs and verifies HS384, HS512, and unsigned none tokens', () => {
    const t384 = signJwt('{"typ":"JWT"}', '{"sub":"alice","role":"user"}', 'my-secret', 'HS384')
    expect(verifyJwt(t384, 'my-secret')).toMatchObject({ valid: true, alg: 'HS384' })
    expect(verifyJwt(t384, 'wrong').valid).toBe(false)

    const t512 = signJwt('{"typ":"JWT"}', '{"sub":"alice"}', 'my-secret', 'HS512')
    expect(verifyJwt(t512, 'my-secret')).toMatchObject({ valid: true, alg: 'HS512' })

    const tNone = signJwt('{"typ":"JWT"}', '{"sub":"alice"}', '', 'none')
    expect(tNone.endsWith('.')).toBe(true)
    expect(verifyJwt(tNone, 'any').valid).toBe(false)
  })

  it('signs and verifies RS256 and PS256 using PEM and JWKS JSON', () => {
    const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
    const privPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
    const pubPem = publicKey.export({ type: 'spki', format: 'pem' }).toString()
    const pubJwk = { ...(publicKey.export({ format: 'jwk' }) as Record<string, unknown>), kid: 'key-1', use: 'sig' }
    const jwks = JSON.stringify({ keys: [{ kty: 'RSA', kid: 'other' }, pubJwk] })

    const rsTok = signJwt('{"typ":"JWT","kid":"key-1"}', '{"admin":true}', privPem, 'RS256')
    expect(verifyJwt(rsTok, pubPem)).toMatchObject({ valid: true, alg: 'RS256' })
    expect(verifyJwt(rsTok, jwks)).toMatchObject({ valid: true, alg: 'RS256' })

    const psTok = signJwt('{"typ":"JWT"}', '{"scope":"write"}', privPem, 'PS256')
    expect(verifyJwt(psTok, pubPem)).toMatchObject({ valid: true, alg: 'PS256' })
  })

  it('signs and verifies ES256 (ECDSA P-256 IEEE P1363)', () => {
    const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
    const privPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
    const pubPem = publicKey.export({ type: 'spki', format: 'pem' }).toString()

    const esTok = signJwt('{"typ":"JWT"}', '{"sub":"ec-user"}', privPem, 'ES256')
    expect(verifyJwt(esTok, pubPem)).toMatchObject({ valid: true, alg: 'ES256' })
  })

  it('prevents alg confusion, key-type/curve mismatches, prototype lookup crashes, and strict JWKS/crit checks', () => {
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 })
    const rsaPriv = rsa.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
    const rsaPub = rsa.publicKey.export({ type: 'spki', format: 'pem' }).toString()
    const ec384 = generateKeyPairSync('ec', { namedCurve: 'P-384' })
    const ec384Priv = ec384.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
    const ec384Pub = ec384.publicKey.export({ type: 'spki', format: 'pem' }).toString()

    // 1. HS256 forged with RSA PEM public key must be rejected by verifyJwt
    const forgedHs = signJwt('{"typ":"JWT"}', '{"admin":true}', rsaPub, 'HS256')
    expect(verifyJwt(forgedHs, rsaPub).valid).toBe(false)

    // 2. Key-type & EC curve mismatches rejected in signJwt and verifyJwt
    expect(() => signJwt('{"typ":"JWT"}', '{"sub":"x"}', rsaPriv, 'ES256')).toThrow(/EC key/)
    expect(() => signJwt('{"typ":"JWT"}', '{"sub":"x"}', ec384Priv, 'ES256')).toThrow(/prime256v1/)
    expect(() => signJwt('{"typ":"JWT"}', '{"sub":"x"}', ec384Priv, 'RS256')).toThrow(/RSA key/)

    const rsTok = signJwt('{"typ":"JWT"}', '{"sub":"x"}', rsaPriv, 'RS256')
    expect(verifyJwt(rsTok, ec384Pub).valid).toBe(false)
    const es384Tok = signJwt('{"typ":"JWT"}', '{"sub":"x"}', ec384Priv, 'ES384')
    expect(verifyJwt(es384Tok, ec384Pub).valid).toBe(true)

    // 3. Prototype property alg must not crash verifyJwt
    const protoHdr = Buffer.from(JSON.stringify({ alg: 'toString', typ: 'JWT' })).toString('base64url')
    const protoPay = Buffer.from('{}').toString('base64url')
    expect(verifyJwt(`${protoHdr}.${protoPay}.sig`, 'secret')).toMatchObject({ valid: false })

    // 4. Unmatched kid in JWKS and use:'enc' key must not verify
    const pubJwk = rsa.publicKey.export({ format: 'jwk' }) as Record<string, unknown>
    const encJwks = JSON.stringify({ keys: [{ ...pubJwk, kid: 'k1', use: 'enc' }] })
    expect(verifyJwt(rsTok, encJwks).valid).toBe(false)
    const sigJwks = JSON.stringify({ keys: [{ ...pubJwk, kid: 'k1', use: 'sig' }] })
    const wrongKidTok = signJwt('{"typ":"JWT","kid":"missing"}', '{"sub":"x"}', rsaPriv, 'RS256')
    expect(verifyJwt(wrongKidTok, sigJwks).valid).toBe(false)

    // 5. Critical header extensions rejected; whitespace-only HMAC secret works consistently
    const critTok = signJwt('{"typ":"JWT","crit":["b64"]}', '{"sub":"x"}', 'sec', 'HS256')
    expect(verifyJwt(critTok, 'sec').valid).toBe(false)
    const wsTok = signJwt('{"typ":"JWT"}', '{"sub":"x"}', '   ', 'HS256')
    expect(verifyJwt(wsTok, '   ').valid).toBe(true)
  })
})

describe('Native Interactsh v2 OAST client & Controller integration', () => {
  it('registers RSA-2048 keypair, generates correlated hostnames, and decrypts RSA-OAEP + AES-CFB callbacks', async () => {
    let registeredPubKeyPem = ''
    let registeredCorrId = ''
    let generatedTag = ''

    const mockEngine: HttpEngine = {
      name: 'mock-interactsh',
      async send(req) {
        if (req.url.endsWith('/register')) {
          const payload = JSON.parse(req.body) as { 'public-key': string; 'correlation-id': string; 'secret-key': string }
          registeredPubKeyPem = Buffer.from(payload['public-key'], 'base64').toString('utf8')
          registeredCorrId = payload['correlation-id']
          return {
            durationMs: 5,
            response: { status: 200, statusText: 'OK', httpVersion: 'HTTP/1.1', headers: [], body: '{"message":"registration successful"}', truncated: false, size: 37, mimeType: 'application/json' }
          }
        }
        if (req.url.includes('/poll?')) {
          const aesKey = randomBytes(32)
          const iv = randomBytes(16)
          const interaction = JSON.stringify({
            protocol: 'http',
            'unique-id': `${registeredCorrId}${generatedTag}`,
            'full-id': `${registeredCorrId}${generatedTag}.oast.pro`,
            'raw-request': 'GET /ssrf-check HTTP/1.1\r\nHost: test\r\n\r\n',
            'remote-address': '203.0.113.42',
            timestamp: new Date().toISOString()
          })
          const cipher = createCipheriv('aes-256-cfb', aesKey, iv)
          const encrypted = Buffer.concat([iv, cipher.update(interaction, 'utf8'), cipher.final()]).toString('base64')
          const encAesKey = publicEncrypt(
            { key: registeredPubKeyPem, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
            aesKey
          ).toString('base64')
          const body = JSON.stringify({ aes_key: encAesKey, data: [encrypted] })
          return {
            durationMs: 5,
            response: { status: 200, statusText: 'OK', httpVersion: 'HTTP/1.1', headers: [], body, truncated: false, size: body.length, mimeType: 'application/json' }
          }
        }
        return {
          durationMs: 2,
          response: { status: 200, statusText: 'OK', httpVersion: 'HTTP/1.1', headers: [], body: '{}', truncated: false, size: 2, mimeType: 'application/json' }
        }
      }
    }

    const db = new WirestoatDb(':memory:')
    try {
      const fakeUi: any = { isDestroyed: () => false, webContents: { isDestroyed: () => false, send: vi.fn(), isFocused: () => true, focus: () => {} } }
      const ctrl = new Controller(db, fakeUi, mockEngine)
      ctrl.setOastConfig({ mode: 'interactsh', baseDomain: 'oast.pro', pollUrl: '', enabled: false })

      const rec = await ctrl.generateOastPayload('SSRF probe', 'https://api.example.com/fetch')
      generatedTag = rec.tag
      expect(rec.payload).toContain('.oast.pro')
      expect(rec.payload).toContain(registeredCorrId)
      expect(ctrl.oastState().interactshDomain).toBe(`${registeredCorrId}.oast.pro`)

      const state = await ctrl.pollOast()
      expect(state.lastError).toBeNull()
      expect(state.callbacks).toHaveLength(1)
      expect(state.callbacks[0].protocol).toBe('http')
      expect(state.callbacks[0].remoteAddress).toBe('203.0.113.42')
      expect(state.callbacks[0].matchedPayloadId).toBe(rec.id)
      expect(state.callbacks[0].matchedLabel).toBe('SSRF probe')
      expect(state.callbacks[0].rawRequest).toContain('/ssrf-check')

      // Direct helper check
      const client = new InteractshClient()
      expect(client.current()).toBeNull()
      expect(decryptInteractshBatch('', '', [])).toEqual([])
    } finally {
      db.close()
    }
  })

  it('deduplicates concurrent registrations, recovers from server eviction, strips DNS port, and rejects bad AES key lengths', async () => {
    expect(normalizeInteractshServer('https://oast.internal:8443')).toEqual({
      serverUrl: 'https://oast.internal:8443',
      serverHost: 'oast.internal'
    })
    expect(normalizeInteractshServer('file:///etc/passwd')).toBeNull()

    const kp = generateKeyPairSync('rsa', { modulusLength: 2048 })
    const badAesKey = publicEncrypt(
      { key: kp.publicKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
      Buffer.alloc(10, 1)
    ).toString('base64')
    expect(() =>
      decryptInteractshBatch(kp.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), badAesKey, ['AAAA'])
    ).toThrow(/AES key length/)

    let registerCount = 0
    let evicted = false
    const engine: HttpEngine = {
      name: 'mock',
      async send(req, opts) {
        expect(opts?.followRedirects).toBe(false)
        if (req.url.endsWith('/register')) {
          registerCount++
          await new Promise((r) => setTimeout(r, 15))
          return {
            durationMs: 1,
            response: { status: 200, statusText: 'OK', httpVersion: 'HTTP/1.1', headers: [], body: '{}', truncated: false, size: 2, mimeType: 'application/json' }
          }
        }
        if (!evicted) {
          evicted = true
          return {
            durationMs: 1,
            response: { status: 400, statusText: 'Bad Request', httpVersion: 'HTTP/1.1', headers: [], body: 'evicted', truncated: false, size: 7, mimeType: 'text/plain' }
          }
        }
        return {
          durationMs: 1,
          response: { status: 200, statusText: 'OK', httpVersion: 'HTTP/1.1', headers: [], body: '{"data":[]}', truncated: false, size: 11, mimeType: 'application/json' }
        }
      }
    }

    const client = new InteractshClient()
    const [s1, s2] = await Promise.all([
      client.ensureRegistered('https://oast.internal:8443', 'tok1', engine, { followRedirects: true }),
      client.ensureRegistered('https://oast.internal:8443', 'tok1', engine, { followRedirects: true })
    ])
    expect(registerCount).toBe(1)
    expect(s1.correlationId).toBe(s2.correlationId)
    expect(client.buildHostname('tag1')).toMatch(/\.oast\.internal$/)

    // Evicted session clears and re-registers on next poll
    await expect(client.poll('https://oast.internal:8443', 'tok1', engine, {})).rejects.toThrow(/400/)
    expect(client.current()).toBeNull()
    await client.poll('https://oast.internal:8443', 'tok1', engine, {})
    expect(registerCount).toBe(2)

    // Changing auth token triggers re-registration; reset() prevents stale resurrection
    await client.ensureRegistered('https://oast.internal:8443', 'tok2', engine, {})
    expect(registerCount).toBe(3)
    const inflight = client.ensureRegistered('https://oast.internal:8443', 'tok3', engine, {})
    client.reset()
    await expect(inflight).rejects.toThrow(/reset/)
    expect(client.current()).toBeNull()
  })
})
