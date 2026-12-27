import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { deflate, deflateSync, gunzip, gunzipSync, gzip, gzipSync, inflate, inflateSync } from 'node:zlib'
import { promisify } from 'node:util'
import { base64UrlDecode, base64UrlEncode, encodeJwtParts } from '@shared/jwt'
import { runSyncTransform, type TransformOp } from '@shared/decode'

const gzipAsync = promisify(gzip)
const gunzipAsync = promisify(gunzip)
const deflateAsync = promisify(deflate)
const inflateAsync = promisify(inflate)
const MAX_DECODER_OUTPUT_BYTES = 20 * 1024 * 1024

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

/**
 * Sign a JWT with standard HMAC-SHA256 (`alg: "HS256"`) using a user-supplied secret.
 */
export function signJwtHs256(headerJson: string, payloadJson: string, secret: string): string {
  if (!secret) throw new Error('Enter a signing secret for HS256.')
  let parsedHeader: Record<string, unknown>
  try {
    const h = JSON.parse(headerJson)
    if (!h || typeof h !== 'object' || Array.isArray(h)) throw new Error('Header must be a JSON object')
    parsedHeader = { ...h, alg: 'HS256', typ: typeof h.typ === 'string' ? h.typ : 'JWT' }
  } catch (e) {
    throw new Error(e instanceof Error ? e.message : 'Header is not valid JSON')
  }
  const { signingInput } = encodeJwtParts(JSON.stringify(parsedHeader), payloadJson)
  const sig = createHmac('sha256', secret).update(signingInput, 'utf8').digest()
  return `${signingInput}.${base64UrlEncode(new Uint8Array(sig))}`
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
  const expected = createHmac('sha256', secret).update(`${parts[0]}.${parts[1]}`, 'utf8').digest()
  let actual: Buffer
  try {
    actual = Buffer.from(base64UrlDecode(parts[2]))
  } catch {
    return { valid: false, reason: 'Signature is not valid base64url' }
  }
  if (actual.length !== expected.length) return { valid: false, reason: 'Invalid signature' }
  const valid = timingSafeEqual(actual, expected)
  return valid ? { valid: true, reason: 'Valid HS256 signature' } : { valid: false, reason: 'Invalid signature' }
}
