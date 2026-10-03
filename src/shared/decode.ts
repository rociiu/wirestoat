import { base64UrlDecode, looksLikeJwt } from './jwt'

export type DecodeKind = 'jwt' | 'base64' | 'url' | 'hex'

export interface DecodeResult {
  kind: DecodeKind
  label: string
  /** Decoded text, or null when the input is not valid for this kind. */
  output: string | null
}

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
