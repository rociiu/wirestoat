export interface DecodedJwt {
  header: unknown
  payload: unknown
  headerRaw: string
  payloadRaw: string
  signature: string
  signatureBytes: number
  /** claim -> ISO string for iat / nbf / exp when they are numeric. */
  times: Array<{ claim: string; iso: string; relative: string }>
  notes: string[]
}

const JWT_RE = /^[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{2,}\.[A-Za-z0-9_-]*$/

export function looksLikeJwt(value: string): boolean {
  const v = value.trim()
  if (!JWT_RE.test(v)) return false
  return v.startsWith('eyJ')
}

/** Extract the first JWT-looking token from arbitrary text (e.g. an Authorization header). */
export function findJwt(text: string): string | null {
  const m = text.match(/eyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{2,}\.[A-Za-z0-9_-]*/)
  return m ? m[0] : null
}

export function base64UrlDecode(input: string): Uint8Array {
  let s = input.replace(/-/g, '+').replace(/_/g, '/')
  while (s.length % 4) s += '='
  const bin = atob(s)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

export function base64UrlEncode(bytes: Uint8Array): string {
  let bin = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) bin += String.fromCharCode(...bytes.subarray(i, i + chunk))
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** Validate and base64url-encode header & payload JSON into a JWT signing input (`header.payload`). */
export function encodeJwtParts(headerJson: string, payloadJson: string): { header: Record<string, unknown>; payload: Record<string, unknown>; headerB64: string; payloadB64: string; signingInput: string } {
  let header: unknown
  let payload: unknown
  try {
    header = JSON.parse(headerJson)
  } catch {
    throw new Error('Header is not valid JSON')
  }
  try {
    payload = JSON.parse(payloadJson)
  } catch {
    throw new Error('Payload is not valid JSON')
  }
  if (!header || typeof header !== 'object' || Array.isArray(header)) throw new Error('Header must be a JSON object')
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('Payload must be a JSON object')
  const enc = new TextEncoder()
  const headerB64 = base64UrlEncode(enc.encode(JSON.stringify(header)))
  const payloadB64 = base64UrlEncode(enc.encode(JSON.stringify(payload)))
  return {
    header: header as Record<string, unknown>,
    payload: payload as Record<string, unknown>,
    headerB64,
    payloadB64,
    signingInput: `${headerB64}.${payloadB64}`
  }
}

function decodeSegment(seg: string): { raw: string; value: unknown } {
  const raw = new TextDecoder('utf-8').decode(base64UrlDecode(seg))
  return { raw, value: JSON.parse(raw) }
}

export function relativeTime(target: number, now: number): string {
  const diff = Math.round((target - now) / 1000)
  const abs = Math.abs(diff)
  const units: Array<[number, string]> = [
    [86400, 'day'],
    [3600, 'hour'],
    [60, 'minute']
  ]
  let text = `${abs} second${abs === 1 ? '' : 's'}`
  for (const [size, name] of units) {
    if (abs >= size) {
      const n = Math.floor(abs / size)
      text = `${n} ${name}${n === 1 ? '' : 's'}`
      break
    }
  }
  return diff >= 0 ? `in ${text}` : `${text} ago`
}

/**
 * Decode (NOT verify) a JWT. Throws if the token is structurally invalid.
 * Signature verification is deliberately out of scope.
 */
export function decodeJwt(token: string, now = Date.now()): DecodedJwt {
  const parts = token.trim().split('.')
  if (parts.length !== 3) throw new Error('A JWT must have three dot-separated segments')
  let header: { raw: string; value: unknown }
  let payload: { raw: string; value: unknown }
  try {
    header = decodeSegment(parts[0])
  } catch {
    throw new Error('Header is not valid base64url-encoded JSON')
  }
  try {
    payload = decodeSegment(parts[1])
  } catch {
    throw new Error('Payload is not valid base64url-encoded JSON')
  }
  const times: DecodedJwt['times'] = []
  const notes: string[] = []
  const claims = payload.value as Record<string, unknown>
  if (claims && typeof claims === 'object') {
    for (const claim of ['iat', 'nbf', 'exp']) {
      const v = claims[claim]
      if (typeof v === 'number' && Number.isFinite(v)) {
        const ms = v * 1000
        if (Math.abs(ms) <= 8.64e15) {
          times.push({ claim, iso: new Date(ms).toISOString(), relative: relativeTime(ms, now) })
          if (claim === 'exp' && ms < now) notes.push('Token has expired')
          if (claim === 'nbf' && ms > now) notes.push('Token is not valid yet (nbf in the future)')
        } else {
          notes.push(`Claim "${claim}" timestamp is out of range`)
        }
      }
    }
  }
  const alg = (header.value as Record<string, unknown> | null)?.alg
  if (typeof alg === 'string' && alg.toLowerCase() === 'none') notes.push('alg is "none": the token is unsigned')
  let sigBytes = 0
  if (parts[2]) {
    try {
      sigBytes = base64UrlDecode(parts[2]).length
    } catch {
      notes.push('Signature is not valid base64url')
    }
  }
  return {
    header: header.value,
    payload: payload.value,
    headerRaw: header.raw,
    payloadRaw: payload.raw,
    signature: parts[2],
    signatureBytes: sigBytes,
    times,
    notes
  }
}
