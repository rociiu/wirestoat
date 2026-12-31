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
import { deflate, deflateSync, gunzip, gunzipSync, gzip, gzipSync, inflate, inflateRaw, inflateRawSync, inflateSync } from 'node:zlib'
import { promisify } from 'node:util'
import { base64UrlDecode, base64UrlEncode, encodeJwtParts } from '@shared/jwt'
import { runSyncTransform, type TransformOp } from '@shared/decode'

const gzipAsync = promisify(gzip)
const gunzipAsync = promisify(gunzip)
const deflateAsync = promisify(deflate)
const inflateAsync = promisify(inflate)
const inflateRawAsync = promisify(inflateRaw)
const MAX_DECODER_INPUT_BYTES = 20 * 1024 * 1024
const MAX_DECODER_OUTPUT_BYTES = 20 * 1024 * 1024

export type JwtSignAlg = 'HS256' | 'HS384' | 'HS512' | 'RS256' | 'RS384' | 'RS512' | 'ES256' | 'ES384' | 'ES512' | 'PS256' | 'PS384' | 'PS512' | 'none'

export interface VerifyJwtOptions {
  allowedAlgs?: JwtSignAlg[]
  /** Explicitly opt in to using a PEM/JWK/JWKS string as an HMAC secret. */
  allowAsymmetricKeyAsHmacSecret?: boolean
}

const BASE64URL_RE = /^[A-Za-z0-9_-]*$/

const HMAC_HASH = new Map<string, string>([
  ['HS256', 'sha256'],
  ['HS384', 'sha384'],
  ['HS512', 'sha512']
])

type AsymSpec = { digest: string; pss?: boolean; ecdsa?: boolean; namedCurve?: string }

const ASYM_HASH = new Map<string, AsymSpec>([
  ['RS256', { digest: 'sha256' }],
  ['RS384', { digest: 'sha384' }],
  ['RS512', { digest: 'sha512' }],
  ['PS256', { digest: 'sha256', pss: true }],
  ['PS384', { digest: 'sha384', pss: true }],
  ['PS512', { digest: 'sha512', pss: true }],
  ['ES256', { digest: 'sha256', ecdsa: true, namedCurve: 'prime256v1' }],
  ['ES384', { digest: 'sha384', ecdsa: true, namedCurve: 'secp384r1' }],
  ['ES512', { digest: 'sha512', ecdsa: true, namedCurve: 'secp521r1' }]
])

function assertKeyMatchesAlg(key: KeyObject, alg: string, asym: AsymSpec): void {
  const kt = key.asymmetricKeyType
  if (asym.ecdsa) {
    const curve = key.asymmetricKeyDetails?.namedCurve
    if (kt !== 'ec' || curve !== asym.namedCurve) {
      throw new Error(`${alg} requires an EC key on curve ${asym.namedCurve} (got ${kt ?? 'unknown'}${curve ? `/${curve}` : ''})`)
    }
    return
  }
  if (asym.pss) {
    if (kt !== 'rsa' && kt !== 'rsa-pss') {
      throw new Error(`${alg} requires an RSA key (got ${kt ?? 'unknown'})`)
    }
    return
  }
  if (kt !== 'rsa') {
    throw new Error(`${alg} requires an RSA key (got ${kt ?? 'unknown'})`)
  }
}

function looksLikeAsymmetricKeyMaterial(input: string): boolean {
  const trimmed = input.trim()
  if (/-----BEGIN (?:PUBLIC KEY|RSA PUBLIC KEY|EC PUBLIC KEY|CERTIFICATE)-----/.test(trimmed)) return true
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as { keys?: unknown; kty?: unknown }
      if (Array.isArray(parsed.keys)) return true
      if (parsed.kty === 'RSA' || parsed.kty === 'EC' || parsed.kty === 'OKP') return true
    } catch {
      /* not JSON */
    }
  }
  return false
}

function checkInputLength(input: string): void {
  if (Buffer.byteLength(input, 'utf8') > MAX_DECODER_INPUT_BYTES) {
    throw new Error(`Input exceeds the ${MAX_DECODER_INPUT_BYTES / (1024 * 1024)} MB decoder limit`)
  }
}

/**
 * Execute any Decoder pipeline step synchronously (with bounded zlib decompression).
 */
export function runDecoderStep(op: TransformOp, input: string, arg = ''): string {
  checkInputLength(input)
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
    case 'inflateBase64': {
      const buf = Buffer.from(input.trim(), 'base64')
      try {
        return inflateSync(buf, { maxOutputLength: MAX_DECODER_OUTPUT_BYTES }).toString('utf8')
      } catch {
        return inflateRawSync(buf, { maxOutputLength: MAX_DECODER_OUTPUT_BYTES }).toString('utf8')
      }
    }
    default:
      return runSyncTransform(op, input)
  }
}

/**
 * Async version for IPC calls so large compression/decompression never blocks Electron's main thread.
 */
export async function runDecoderStepAsync(op: TransformOp, input: string, arg = ''): Promise<string> {
  checkInputLength(input)
  switch (op) {
    case 'gzipBase64':
      return (await gzipAsync(Buffer.from(input, 'utf8'))).toString('base64')
    case 'gunzipBase64':
      return (await gunzipAsync(Buffer.from(input.trim(), 'base64'), { maxOutputLength: MAX_DECODER_OUTPUT_BYTES })).toString('utf8')
    case 'deflateBase64':
      return (await deflateAsync(Buffer.from(input, 'utf8'))).toString('base64')
    case 'inflateBase64': {
      const buf = Buffer.from(input.trim(), 'base64')
      try {
        return (await inflateAsync(buf, { maxOutputLength: MAX_DECODER_OUTPUT_BYTES })).toString('utf8')
      } catch {
        return (await inflateRawAsync(buf, { maxOutputLength: MAX_DECODER_OUTPUT_BYTES })).toString('utf8')
      }
    }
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

function jwkAllowedForVerify(jwk: Record<string, unknown>, alg: string): boolean {
  if (typeof jwk.use === 'string' && jwk.use && jwk.use !== 'sig') return false
  if (Array.isArray(jwk.key_ops) && !jwk.key_ops.includes('verify')) return false
  if (typeof jwk.alg === 'string' && jwk.alg && jwk.alg !== alg) return false
  return true
}

function parsePublicKeyCandidates(keyInput: string, alg: string, kid?: string): Array<{ key: KeyObject; kid?: string }> {
  const trimmed = keyInput.trim()
  if (trimmed.startsWith('{')) {
    const parsed = JSON.parse(trimmed) as { keys?: Array<Record<string, unknown>>; kty?: string; kid?: string }
    if (Array.isArray(parsed.keys)) {
      const validEntries = parsed.keys.filter((k): k is Record<string, unknown> => !!k && typeof k === 'object')
      const hasAnyKid = validEntries.some((k) => typeof k.kid === 'string' && k.kid.length > 0)
      const list = kid ? validEntries.filter((k) => k.kid === kid) : validEntries
      if (kid && hasAnyKid && !list.length) {
        throw new Error(`No key in JWKS matched kid "${kid}"`)
      }
      const candidates = list.length ? list : validEntries
      const out: Array<{ key: KeyObject; kid?: string }> = []
      for (const jwk of candidates) {
        if (!jwkAllowedForVerify(jwk, alg)) continue
        try {
          out.push({
            key: createPublicKey({ key: jwk as never, format: 'jwk' }),
            ...(typeof jwk.kid === 'string' ? { kid: jwk.kid } : {})
          })
        } catch {
          /* skip incompatible key entry */
        }
      }
      if (!out.length) throw new Error('No usable verification keys found in JWKS JSON')
      return out
    }
    if (!jwkAllowedForVerify(parsed as Record<string, unknown>, alg)) {
      throw new Error('JWK metadata (use/key_ops/alg) does not permit verification for this algorithm')
    }
    return [
      {
        key: createPublicKey({ key: parsed as never, format: 'jwk' }),
        ...(typeof parsed.kid === 'string' ? { kid: parsed.kid } : {})
      }
    ]
  }
  return [{ key: createPublicKey(trimmed) }]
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

  const hmacDigest = HMAC_HASH.get(alg)
  if (hmacDigest) {
    if (!key) throw new Error(`Enter a signing secret for ${alg}.`)
    const sig = createHmac(hmacDigest, key).update(signingInput, 'utf8').digest()
    return `${signingInput}.${base64UrlEncode(new Uint8Array(sig))}`
  }

  const asym = ASYM_HASH.get(alg)
  if (asym) {
    if (!key.trim()) throw new Error(`Enter a PEM or JWK private key for ${alg}.`)
    let priv: KeyObject
    try {
      priv = parsePrivateKeyInput(key)
      assertKeyMatchesAlg(priv, alg, asym)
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
export function verifyJwt(
  token: string,
  keyOrSecret: string,
  opts?: VerifyJwtOptions
): { valid: boolean; reason: string; alg?: string } {
  const parts = token.trim().split('.')
  if (parts.length !== 3) return { valid: false, reason: 'JWT must have 3 dot-separated parts' }
  if (!BASE64URL_RE.test(parts[0]) || !BASE64URL_RE.test(parts[1]) || !BASE64URL_RE.test(parts[2])) {
    return { valid: false, reason: 'JWT segments must use canonical base64url characters' }
  }
  let header: Record<string, unknown>
  try {
    const parsed = JSON.parse(Buffer.from(base64UrlDecode(parts[0])).toString('utf8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { valid: false, reason: 'Header must be a JSON object' }
    }
    header = parsed as Record<string, unknown>
  } catch {
    return { valid: false, reason: 'Header is not valid base64url JSON' }
  }
  try {
    base64UrlDecode(parts[1])
  } catch {
    return { valid: false, reason: 'Payload is not valid base64url' }
  }
  const alg = typeof header.alg === 'string' ? header.alg : ''
  const kid = typeof header.kid === 'string' ? header.kid : undefined
  if (!alg || alg.toLowerCase() === 'none') {
    return { valid: false, reason: 'Unsigned token (alg is "none")', alg: alg || 'none' }
  }
  if (Array.isArray(header.crit) && header.crit.length > 0) {
    return { valid: false, reason: `Unsupported critical JWT header extension(s): ${header.crit.join(', ')}`, alg }
  }
  if (opts?.allowedAlgs && !(opts.allowedAlgs as readonly string[]).includes(alg)) {
    return { valid: false, reason: `Algorithm "${alg}" is not in the allowed list`, alg }
  }

  let actual: Buffer
  try {
    actual = Buffer.from(base64UrlDecode(parts[2]))
  } catch {
    return { valid: false, reason: 'Signature is not valid base64url', alg }
  }
  const signingInput = `${parts[0]}.${parts[1]}`

  const hmacDigest = HMAC_HASH.get(alg)
  if (hmacDigest) {
    if (!keyOrSecret) return { valid: false, reason: `Enter a secret to verify ${alg}`, alg }
    if (!opts?.allowAsymmetricKeyAsHmacSecret && looksLikeAsymmetricKeyMaterial(keyOrSecret)) {
      return { valid: false, reason: `Refused ${alg} verification with an asymmetric public key or JWKS (algorithm confusion)`, alg }
    }
    const expected = createHmac(hmacDigest, keyOrSecret).update(signingInput, 'utf8').digest()
    if (actual.length !== expected.length) return { valid: false, reason: `Invalid ${alg} signature`, alg }
    const valid = timingSafeEqual(actual, expected)
    return valid ? { valid: true, reason: `Valid ${alg} signature`, alg } : { valid: false, reason: `Invalid ${alg} signature`, alg }
  }

  const asym = ASYM_HASH.get(alg)
  if (asym) {
    if (!keyOrSecret.trim()) return { valid: false, reason: `Enter a public key or JWKS to verify ${alg}`, alg }
    let keys: Array<{ key: KeyObject; kid?: string }>
    try {
      keys = parsePublicKeyCandidates(keyOrSecret, alg, kid)
    } catch (e) {
      return { valid: false, reason: `Invalid public key / JWKS: ${e instanceof Error ? e.message : String(e)}`, alg }
    }
    let keyMismatchReason: string | null = null
    for (const { key: pub, kid: matchedKid } of keys) {
      try {
        assertKeyMatchesAlg(pub, alg, asym)
      } catch (e) {
        keyMismatchReason = e instanceof Error ? e.message : String(e)
        continue
      }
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
        if (ok) {
          const suffix = matchedKid ? ` (kid: ${matchedKid})` : ''
          return { valid: true, reason: `Valid ${alg} signature${suffix}`, alg }
        }
      } catch {
        /* try next key in JWKS */
      }
    }
    return { valid: false, reason: keyMismatchReason ?? `Invalid ${alg} signature`, alg }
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
  const res = verifyJwt(token, secret, { allowedAlgs: ['HS256'] })
  return { valid: res.valid, reason: res.valid ? 'Valid HS256 signature' : res.reason }
}
