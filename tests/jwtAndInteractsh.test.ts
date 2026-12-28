import { constants, createCipheriv, generateKeyPairSync, publicEncrypt, randomBytes } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { signJwt, verifyJwt } from '../src/main/decoder/crypto'
import { decryptInteractshBatch, InteractshClient } from '../src/main/oast/interactsh'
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
})
