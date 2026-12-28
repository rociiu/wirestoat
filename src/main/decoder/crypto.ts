import {
  constants,
  createHash,
  createHmac,
  createPrivateKey,
  createPublicKey,
  sign as cryptoSign,
  timingSafeEqual,
  verify as cryptoVerify,
  type KeyObject
} from 'node:crypto'
import { deflate, deflateSync, gunzip, gunzipSync, gzip, gzipSync, inflate, inflateSync } from 'node:zlib'
import { promisify } from 'node:util'
import { base64UrlDecode, base64UrlEncode, encodeJwtParts } from '@shared/jwt'
import { runSyncTransform, type TransformOp } from '@shared/decode'

const gzipAsync = promisify(gzip)
const gunzipAsync = promisify(gunzip)
const deflateAsync = promisify(deflate)
const inflateAsync = promisify(inflate)
const MAX_DECODER_OUTPUT_BYTES = 20 * 1024 * 1024

export type JwtSignAlg = 'HS256' | 'HS384' | 'HS512' | 'RS256' | 'RS384' | 'RS512' | 'ES256' | 'ES384' | 'ES512' | 'PS256' | 'PS384' | 'PS512' | 'none'

const HMAC_HASH: Record<string, string> = { HS256: 'sha256', HS384: 'sha384', HS512: 'sha512' }
const ASYM_HASH: Record<string, { digest: string; pss?: boolean; ecdsa?: boolean }> = {
  RS256: { digest: 'sha256' },
  RS384: { digest: 'sha384' },
  RS512: { digest: 'sha512' },
  PS256: { digest: 'sha256', pss: true },
  PS384: { digest: 'sha384', pss: true },
  PS512: { digest: 'sha512', pss: true },
  ES256: { digest: 'sha256', ecdsa: true },
  ES384: { digest: 'sha384', ecdsa: true },
  ES512: { digest: 'sha512', ecdsa: true }
}

/**
 * Execute any Decoder pipeline step synchronously (with bounded zlib decompression).
 */
export function runDecoderStep(op: TransformOp, input: string, arg = ''): string {
  switch (op) {
    case 'md5':
      return createHash('md5').update(input, 'utf8').digest('hex')
    case 'sha1':
      return createHash('sha1').update(input, 'utf8').digest('hex')
    case 'sha256':
      return createHash('sha256').update(input, 'utf8').digest('hex')
    case 'sha512':
      return createHash('sha512').update(input, 'utf8').digest('hex')
    case 'hmacSha256':
      return createHmac('sha256', arg).update(input, 'utf8').digest('hex')
    case 'gzipBase64':
      return gzipSync(Buffer.from(input, 'utf8')).toString('base64')
    case 'gunzipBase64':
      return gunzipSync(Buffer.from(input.trim(), 'base64'), { maxOutputLength: MAX_DECODER_OUTPUT_BYTES }).toString('utf8')
    case 'deflateBase64':
      return deflateSync(Buffer.from(input, 'utf8')).toString('base64')
    case 'inflateBase64':
      return inflateSync(Buffer.from(input.trim(), 'base64'), { maxOutputLength: MAX_DECODER_OUTPUT_BYTES }).toString('utf8')
    default:
      return runSyncTransform(op, input)
  }
}

/**
 * Async version for IPC calls so large compression/decompression never blocks Electron's main thread.
 */
export async function runDecoderStepAsync(op: TransformOp, input: string, arg = ''): Promise<string> {
  switch (op) {
    case 'gzipBase64':
      return (await gzipAsync(Buffer.from(input, 'utf8'))).toString('base64')
    case 'gunzipBase64':
      return (await gunzipAsync(Buffer.from(input.trim(), 'base64'), { maxOutputLength: MAX_DECODER_OUTPUT_BYTES })).toString('utf8')
    case 'deflateBase64':
      return (await deflateAsync(Buffer.from(input, 'utf8'))).toString('base64')
    case 'inflateBase64':
      return (await inflateAsync(Buffer.from(input.trim(), 'base64'), { maxOutputLength: MAX_DECODER_OUTPUT_BYTES })).toString('utf8')
    default:
      return runDecoderStep(op, input, arg)
  }
}

function parsePrivateKeyInput(keyInput: string): KeyObject {
  const trimmed = keyInput.trim()
  if (trimmed.startsWith('{')) {
    const jwk = JSON.parse(trimmed)
    return createPrivateKey({ key: jwk, format: 'jwk' })
  }
  return createPrivateKey(trimmed)
}

function parsePublicKeyCandidates(keyInput: string, kid?: string): KeyObject[] {
  const trimmed = keyInput.trim()
  if (trimmed.startsWith('{')) {
    const parsed = JSON.parse(trimmed) as { keys?: Array<Record<string, unknown>>; kty?: string }
    if (Array.isArray(parsed.keys)) {
      const list = kid ? parsed.keys.filter((k) => k.kid === kid) : parsed.keys
      const ordered = list.length ? list : parsed.keys
      const out: KeyObject[] = []
      for (const jwk of ordered) {
        try {
          out.push(createPublicKey({ key: jwk as never, format: 'jwk' }))
        } catch {
          /* skip incompatible key entry */
        }
      }
      if (!out.length) throw new Error('No usable public keys found in JWKS JSON')
      return out
    }
    return [createPublicKey({ key: parsed as never, format: 'jwk' })]
  }
  return [createPublicKey(trimmed)]
}

/**
 * Sign a JWT using HS256/384/512, RS256/384/512, ES256/384/512, PS256/384/512, or unsigned `none`.
 */
export function signJwt(headerJson: string, payloadJson: string, key: string, alg: JwtSignAlg = 'HS256'): string {
  let parsedHeader: Record<string, unknown>
  try {
    const h = JSON.parse(headerJson)
    if (!h || typeof h !== 'object' || Array.isArray(h)) throw new Error('Header must be a JSON object')
    parsedHeader = { ...h, alg, typ: typeof h.typ === 'string' ? h.typ : 'JWT' }
  } catch (e) {
    throw new Error(e instanceof Error ? e.message : 'Header is not valid JSON')
  }
  const { signingInput } = encodeJwtParts(JSON.stringify(parsedHeader), payloadJson)

  if (alg === 'none') return `${signingInput}.`

  const hmacDigest = HMAC_HASH[alg]
  if (hmacDigest) {
    if (!key) throw new Error(`Enter a signing secret for ${alg}.`)
    const sig = createHmac(hmacDigest, key).update(signingInput, 'utf8').digest()
    return `${signingInput}.${base64UrlEncode(new Uint8Array(sig))}`
  }

  const asym = ASYM_HASH[alg]
  if (asym) {
    if (!key.trim()) throw new Error(`Enter a PEM or JWK private key for ${alg}.`)
    let priv: KeyObject
    try {
      priv = parsePrivateKeyInput(key)
    } catch (e) {
      throw new Error(`Invalid private key: ${e instanceof Error ? e.message : String(e)}`)
    }
    const sig = cryptoSign(
      asym.digest,
      Buffer.from(signingInput, 'utf8'),
      asym.pss
        ? { key: priv, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: constants.RSA_PSS_SALTLEN_DIGEST }
        : asym.ecdsa
          ? { key: priv, dsaEncoding: 'ieee-p1363' }
          : priv
    )
    return `${signingInput}.${base64UrlEncode(new Uint8Array(sig))}`
  }
  throw new Error(`Unsupported JWT algorithm: ${alg}`)
}

/**
 * Verify a JWT signature against a user-supplied HMAC secret, PEM public key/cert, or JWK/JWKS JSON.
 */
export function verifyJwt(token: string, keyOrSecret: string): { valid: boolean; reason: string; alg?: string } {
  const parts = token.trim().split('.')
  if (parts.length !== 3) return { valid: false, reason: 'JWT must have 3 dot-separated parts' }
  let header: Record<string, unknown>
  try {
    header = JSON.parse(Buffer.from(base64UrlDecode(parts[0])).toString('utf8')) as Record<string, unknown>
  } catch {
    return { valid: false, reason: 'Header is not valid base64url JSON' }
  }
  const alg = typeof header?.alg === 'string' ? header.alg : ''
  const kid = typeof header?.kid === 'string' ? header.kid : undefined
  if (!alg || alg.toLowerCase() === 'none') {
    return { valid: false, reason: 'Unsigned token (alg is "none")', alg: alg || 'none' }
  }
  if (!keyOrSecret.trim()) return { valid: false, reason: `Enter a secret or public key to verify ${alg}`, alg }

  let actual: Buffer
  try {
    actual = Buffer.from(base64UrlDecode(parts[2]))
  } catch {
    return { valid: false, reason: 'Signature is not valid base64url', alg }
  }
  const signingInput = `${parts[0]}.${parts[1]}`

  const hmacDigest = HMAC_HASH[alg]
  if (hmacDigest) {
    const expected = createHmac(hmacDigest, keyOrSecret).update(signingInput, 'utf8').digest()
    if (actual.length !== expected.length) return { valid: false, reason: `Invalid ${alg} signature`, alg }
    const valid = timingSafeEqual(actual, expected)
    return valid ? { valid: true, reason: `Valid ${alg} signature`, alg } : { valid: false, reason: `Invalid ${alg} signature`, alg }
  }

  const asym = ASYM_HASH[alg]
  if (asym) {
    let keys: KeyObject[]
    try {
      keys = parsePublicKeyCandidates(keyOrSecret, kid)
    } catch (e) {
      return { valid: false, reason: `Invalid public key / JWKS: ${e instanceof Error ? e.message : String(e)}`, alg }
    }
    for (const pub of keys) {
      try {
        const ok = cryptoVerify(
          asym.digest,
          Buffer.from(signingInput, 'utf8'),
          asym.pss
            ? { key: pub, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: constants.RSA_PSS_SALTLEN_DIGEST }
            : asym.ecdsa
              ? { key: pub, dsaEncoding: 'ieee-p1363' }
              : pub,
          actual
        )
        if (ok) return { valid: true, reason: `Valid ${alg} signature${kid ? ` (kid: ${kid})` : ''}`, alg }
      } catch {
        /* try next key in JWKS */
      }
    }
    return { valid: false, reason: `Invalid ${alg} signature`, alg }
  }

  return { valid: false, reason: `Unsupported JWT algorithm "${alg}"`, alg }
}

/**
 * Sign a JWT with standard HMAC-SHA256 (`alg: "HS256"`) using a user-supplied secret.
 */
export function signJwtHs256(headerJson: string, payloadJson: string, secret: string): string {
  return signJwt(headerJson, payloadJson, secret, 'HS256')
}

/**
 * Verify a standard HS256 JWT signature with a user-supplied secret using constant-time comparison.
 */
export function verifyJwtHs256(token: string, secret: string): { valid: boolean; reason: string } {
  const parts = token.trim().split('.')
  if (parts.length !== 3) return { valid: false, reason: 'JWT must have 3 dot-separated parts' }
  let alg: unknown
  try {
    const header = JSON.parse(Buffer.from(base64UrlDecode(parts[0])).toString('utf8')) as Record<string, unknown>
    alg = header?.alg
  } catch {
    return { valid: false, reason: 'Header is not valid base64url JSON' }
  }
  if (alg !== 'HS256') return { valid: false, reason: `Expected alg "HS256" (token uses "${String(alg ?? 'none')}")` }
  if (!secret) return { valid: false, reason: 'Enter a secret to verify the signature' }
  const res = verifyJwt(token, secret)
  return { valid: res.valid, reason: res.valid ? 'Valid HS256 signature' : 'Invalid signature' }
}
