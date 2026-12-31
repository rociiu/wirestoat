import { base64UrlDecode, base64UrlEncode, looksLikeJwt } from './jwt'

export type DecodeKind = 'jwt' | 'base64' | 'url' | 'hex'

export interface DecodeResult {
  kind: DecodeKind
  label: string
  /** Decoded text, or null when the input is not valid for this kind. */
  output: string | null
}

/** Supported transform operations in the Decoder Pipeline. */
export type TransformOp =
  | 'urlEncode'
  | 'urlDecode'
  | 'doubleUrlEncode'
  | 'doubleUrlDecode'
  | 'base64Encode'
  | 'base64Decode'
  | 'base64UrlEncode'
  | 'base64UrlDecode'
  | 'htmlEncode'
  | 'htmlDecode'
  | 'hexEncode'
  | 'hexDecode'
  | 'unicodeEncode'
  | 'unicodeDecode'
  | 'jsonEscape'
  | 'jsonUnescape'
  | 'gzipBase64'
  | 'gunzipBase64'
  | 'deflateBase64'
  | 'inflateBase64'
  | 'md5'
  | 'sha1'
  | 'sha256'
  | 'sha512'
  | 'hmacSha256'

export interface TransformStep {
  id: string
  op: TransformOp
  /** Optional parameter (e.g. secret key for HMAC-SHA256). */
  arg?: string
}

export const ASYNC_OPS = new Set<TransformOp>([
  'gzipBase64',
  'gunzipBase64',
  'deflateBase64',
  'inflateBase64',
  'md5',
  'sha1',
  'sha256',
  'sha512',
  'hmacSha256'
])

export const TRANSFORM_GROUPS: Array<{ label: string; ops: Array<{ op: TransformOp; label: string; needsArg?: string }> }> = [
  {
    label: 'Encode / Decode',
    ops: [
      { op: 'urlEncode', label: 'URL Encode' },
      { op: 'urlDecode', label: 'URL Decode' },
      { op: 'doubleUrlEncode', label: 'Double URL Encode' },
      { op: 'doubleUrlDecode', label: 'Double URL Decode' },
      { op: 'base64Encode', label: 'Base64 Encode' },
      { op: 'base64Decode', label: 'Base64 Decode' },
      { op: 'base64UrlEncode', label: 'Base64URL Encode' },
      { op: 'base64UrlDecode', label: 'Base64URL Decode' },
      { op: 'htmlEncode', label: 'HTML Entities Encode' },
      { op: 'htmlDecode', label: 'HTML Entities Decode' },
      { op: 'hexEncode', label: 'Hex Encode' },
      { op: 'hexDecode', label: 'Hex Decode' },
      { op: 'unicodeEncode', label: 'Unicode \\uXXXX Encode' },
      { op: 'unicodeDecode', label: 'Unicode \\uXXXX Decode' },
      { op: 'jsonEscape', label: 'JSON Escape' },
      { op: 'jsonUnescape', label: 'JSON Unescape' }
    ]
  },
  {
    label: 'Compression',
    ops: [
      { op: 'gzipBase64', label: 'Gzip → Base64' },
      { op: 'gunzipBase64', label: 'Base64 → Gunzip' },
      { op: 'deflateBase64', label: 'Deflate → Base64' },
      { op: 'inflateBase64', label: 'Base64 → Inflate' }
    ]
  },
  {
    label: 'Hash / MAC',
    ops: [
      { op: 'sha256', label: 'SHA-256' },
      { op: 'sha512', label: 'SHA-512' },
      { op: 'sha1', label: 'SHA-1' },
      { op: 'md5', label: 'MD5' },
      { op: 'hmacSha256', label: 'HMAC-SHA256', needsArg: 'Secret key' }
    ]
  }
]

const printable = (s: string) => !/[\u0000-\u0008\u000e-\u001f]/.test(s)

/** Decode `text` as base64 / base64url, returning null unless the result is printable text. */
export function tryBase64(text: string): string | null {
  const t = text.trim()
  if (t.length < 4 || t.length % 4 === 1 || !/^[A-Za-z0-9_\-+/]+={0,2}$/.test(t)) return null
  try {
    const out = new TextDecoder('utf-8', { fatal: true }).decode(base64UrlDecode(t.replace(/=+$/, '')))
    return printable(out) && out !== t ? out : null
  } catch {
    return null
  }
}

/** Percent-decode, returning null when nothing was encoded or the input is malformed. */
export function tryUrl(text: string): string | null {
  if (!/%[0-9a-fA-F]{2}|\+/.test(text)) return null
  try {
    const out = decodeURIComponent(text.replace(/\+/g, ' '))
    return out === text ? null : out
  } catch {
    return null
  }
}

/** Decode a hex string (optionally space-separated) to printable text. */
export function tryHex(text: string): string | null {
  const t = text.trim().replace(/\s+/g, '')
  if (t.length < 4 || t.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(t)) return null
  const bytes = new Uint8Array(t.length / 2)
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(t.slice(i * 2, i * 2 + 2), 16)
  try {
    const out = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    return printable(out) ? out : null
  } catch {
    return null
  }
}

/**
 * Every decoding that plausibly applies to `text`, most specific first. The UI uses this to offer
 * only the actions that would actually produce something (JWT, Base64, URL, Hex).
 */
export function decodings(text: string): DecodeResult[] {
  const t = text.trim()
  const out: DecodeResult[] = []
  if (looksLikeJwt(t)) out.push({ kind: 'jwt', label: 'Decode JWT', output: t })
  const url = tryUrl(t)
  if (url) out.push({ kind: 'url', label: 'URL-decode', output: url })
  const b64 = tryBase64(t)
  if (b64) out.push({ kind: 'base64', label: 'Base64-decode', output: b64 })
  const hex = tryHex(t)
  if (hex) out.push({ kind: 'hex', label: 'Hex-decode', output: hex })
  return out
}

/** True when `text` is short enough and looks like a value worth offering to decode. */
export function isDecodable(text: string): boolean {
  const t = text.trim()
  if (t.length < 4 || t.length > 8192 || /\s{2,}|\n/.test(t)) return false
  return decodings(t).length > 0
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) bin += String.fromCharCode(...bytes.subarray(i, i + chunk))
  return btoa(bin)
}

function htmlEncode(s: string): string {
  return s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch] ?? ch)
}

const HTML_NAMED_ENTITIES: ReadonlyMap<string, string> = new Map([
  ['amp', '&'],
  ['lt', '<'],
  ['gt', '>'],
  ['quot', '"'],
  ['apos', "'"],
  ['nbsp', '\u00a0']
])

function htmlDecode(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (full, ent: string) => {
    if (ent.startsWith('#x') || ent.startsWith('#X')) {
      const cp = parseInt(ent.slice(2), 16)
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : full
    }
    if (ent.startsWith('#')) {
      const cp = parseInt(ent.slice(1), 10)
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : full
    }
    return HTML_NAMED_ENTITIES.get(ent) ?? full
  })
}

/** Run a pure synchronous transform step. Throws with a clear message on invalid input. */
export function runSyncTransform(op: TransformOp, input: string): string {
  switch (op) {
    case 'urlEncode':
      return encodeURIComponent(input)
    case 'urlDecode':
      return decodeURIComponent(input.replace(/\+/g, ' '))
    case 'doubleUrlEncode':
      return encodeURIComponent(encodeURIComponent(input))
    case 'doubleUrlDecode':
      return decodeURIComponent(decodeURIComponent(input.replace(/\+/g, ' ')))
    case 'base64Encode':
      return bytesToBase64(new TextEncoder().encode(input))
    case 'base64Decode':
      return new TextDecoder('utf-8').decode(base64UrlDecode(input.trim().replace(/=+$/, '')))
    case 'base64UrlEncode':
      return base64UrlEncode(new TextEncoder().encode(input))
    case 'base64UrlDecode':
      return new TextDecoder('utf-8').decode(base64UrlDecode(input.trim().replace(/=+$/, '')))
    case 'htmlEncode':
      return htmlEncode(input)
    case 'htmlDecode':
      return htmlDecode(input)
    case 'hexEncode':
      return [...new TextEncoder().encode(input)].map((b) => b.toString(16).padStart(2, '0')).join('')
    case 'hexDecode': {
      const clean = input.trim().replace(/\s+/g, '')
      if (clean.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(clean)) throw new Error('Input is not valid hex')
      const bytes = new Uint8Array(clean.length / 2)
      for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16)
      return new TextDecoder('utf-8').decode(bytes)
    }
    case 'unicodeEncode': {
      let out = ''
      for (let i = 0; i < input.length; i++) out += `\\u${input.charCodeAt(i).toString(16).padStart(4, '0')}`
      return out
    }
    case 'unicodeDecode':
      return input.replace(/\\u([0-9a-fA-F]{4})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)))
    case 'jsonEscape':
      return JSON.stringify(input).slice(1, -1)
    case 'jsonUnescape': {
      const escaped = input.replace(/(\\*)(")/g, (_m, bs: string, q: string) => (bs.length % 2 === 0 ? `${bs}\\${q}` : `${bs}${q}`))
      return JSON.parse(`"${escaped}"`)
    }
    default:
      throw new Error(`Transform "${op}" requires async execution`)
  }
}
