/**
 * Pure multipart/form-data parser & builder, hex dump formatter, and offline HTML preview wrapper.
 * Works identically in Electron main process, browser renderer, and Node tests.
 */

export interface MultipartPart {
  id: string
  name: string
  value: string
  filename?: string
  contentType?: string
  /** When set, part content is binary bytes encoded as base64 rather than UTF-8 `value`. */
  base64?: string
}

const enc = new TextEncoder()
const dec = new TextDecoder('utf-8')

function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/\s+/g, '')
  const bin = atob(clean)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) bin += String.fromCharCode(...bytes.subarray(i, i + chunk))
  return btoa(bin)
}

function concatBytes(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((n, c) => n + c.length, 0)
  const out = new Uint8Array(total)
  let off = 0
  for (const c of chunks) {
    out.set(c, off)
    off += c.length
  }
  return out
}

export function extractBoundary(contentType: string | undefined): string | null {
  if (!contentType) return null
  const m = contentType.match(/boundary=(?:"([^"]+)"|([^;\s]+))/i)
  return (m?.[1] ?? m?.[2] ?? '').trim() || null
}

/** Parse a UTF-8 `multipart/form-data` body into editable parts. */
export function parseMultipart(body: string, contentType: string | undefined): MultipartPart[] {
  const boundary = extractBoundary(contentType)
  if (!boundary || !body) return []
  const delim = `--${boundary}`
  const segments = body.split(delim)
  const parts: MultipartPart[] = []
  for (let i = 1; i < segments.length; i++) {
    let seg = segments[i]
    if (seg.startsWith('--')) break // closing delimiter
    if (seg.startsWith('\r\n')) seg = seg.slice(2)
    else if (seg.startsWith('\n')) seg = seg.slice(1)
    if (seg.endsWith('\r\n')) seg = seg.slice(0, -2)
    else if (seg.endsWith('\n')) seg = seg.slice(0, -1)

    const sep = seg.match(/\r?\n\r?\n/)
    if (!sep || sep.index === undefined) continue
    const head = seg.slice(0, sep.index)
    const val = seg.slice(sep.index + sep[0].length)
    let name = ''
    let filename: string | undefined
    let ct: string | undefined
    for (const line of head.split(/\r?\n/)) {
      const colon = line.indexOf(':')
      if (colon <= 0) continue
      const k = line.slice(0, colon).trim().toLowerCase()
      const v = line.slice(colon + 1).trim()
      if (k === 'content-disposition') {
        const nm = v.match(/\bname="([^"]*)"/i)
        const fn = v.match(/\bfilename="([^"]*)"/i)
        if (nm) name = nm[1]
        if (fn) filename = fn[1]
      } else if (k === 'content-type') {
        ct = v
      }
    }
    parts.push({
      id: `part-${i}`,
      name,
      value: val,
      ...(filename !== undefined ? { filename } : {}),
      ...(ct ? { contentType: ct } : {})
    })
  }
  return parts
}

/** Build a valid RFC 7578 CRLF `multipart/form-data` body (supports binary file parts via `base64`). */
export function buildMultipart(
  parts: MultipartPart[],
  boundary = '----WirestoatFormBoundary7MA4YWxkTrZu0gW'
): { contentType: string; body: string; bodyBase64?: string } {
  const chunks: Uint8Array[] = []
  let hasBinary = false
  for (const p of parts) {
    const safeName = p.name.replace(/["\r\n]/g, '')
    let disp = `Content-Disposition: form-data; name="${safeName}"`
    if (p.filename !== undefined && p.filename !== '') {
      disp += `; filename="${p.filename.replace(/["\r\n]/g, '')}"`
    }
    const headers = [`--${boundary}`, disp]
    if (p.contentType?.trim()) headers.push(`Content-Type: ${p.contentType.trim()}`)
    chunks.push(enc.encode(`${headers.join('\r\n')}\r\n\r\n`))
    if (p.base64) {
      hasBinary = true
      chunks.push(base64ToBytes(p.base64))
    } else {
      chunks.push(enc.encode(p.value))
    }
    chunks.push(enc.encode('\r\n'))
  }
  chunks.push(enc.encode(`--${boundary}--\r\n`))
  const bytes = concatBytes(chunks)
  const contentType = `multipart/form-data; boundary=${boundary}`
  if (hasBinary) {
    return {
      contentType,
      body: dec.decode(bytes),
      bodyBase64: bytesToBase64(bytes)
    }
  }
  return { contentType, body: dec.decode(bytes) }
}

/** Canonical 16-byte-per-line hex + ASCII dump for inspecting binary or raw wire payloads. */
export function formatHexDump(
  input: string | Uint8Array,
  opts?: { base64?: boolean; maxBytes?: number }
): { dump: string; totalBytes: number; truncated: boolean } {
  const maxBytes = opts?.maxBytes ?? 65_536
  let bytes: Uint8Array
  if (input instanceof Uint8Array) {
    bytes = input
  } else if (opts?.base64) {
    try {
      bytes = base64ToBytes(input)
    } catch {
      bytes = enc.encode(input)
    }
  } else {
    bytes = enc.encode(input)
  }
  const totalBytes = bytes.length
  const truncated = totalBytes > maxBytes
  const slice = truncated ? bytes.subarray(0, maxBytes) : bytes
  const lines: string[] = []
  for (let off = 0; off < slice.length; off += 16) {
    const row = slice.subarray(off, Math.min(off + 16, slice.length))
    const addr = off.toString(16).padStart(8, '0')
    let hexLeft = ''
    let hexRight = ''
    let ascii = ''
    for (let i = 0; i < 16; i++) {
      if (i < row.length) {
        const b = row[i]
        const h = b.toString(16).padStart(2, '0')
        if (i < 8) hexLeft += `${h} `
        else hexRight += `${h} `
        ascii += b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : '.'
      } else {
        if (i < 8) hexLeft += '   '
        else hexRight += '   '
      }
    }
    lines.push(`${addr}  ${hexLeft} ${hexRight} |${ascii}|`)
  }
  return { dump: lines.join('\n'), totalBytes, truncated }
}

/**
 * Wrap untrusted HTML with an offline-only CSP meta tag for rendering inside `<iframe sandbox="">`.
 * Scripts, forms, popups, same-origin access, meta-refresh redirects, and external network fetches are disabled.
 * Emits the CSP `<meta>` ahead of all untrusted bytes so HTML comments (`<!--<head>-->`) or raw-text
 * tags cannot trap or suppress the policy.
 */
export function sandboxHtmlPreview(html: string): string {
  const cspMeta = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; frame-src 'none'; base-uri 'none'; form-action 'none';">`
  // Neutralize <meta http-equiv="refresh"> and <base> tags, which CSP default-src does not block on self-navigation.
  const body = html
    .replace(/^\uFEFF?\s*<!doctype[^>]*>/i, '')
    .replace(/<meta\b[^>]*http-equiv\s*=\s*(?:"[^"]*refresh[^"]*"|'[^']*refresh[^']*'|[^\s>]*refresh[^\s>]*)[^>]*>/gi, '')
    .replace(/<base\b[^>]*>/gi, '')
  return `<!doctype html><meta charset="utf-8">${cspMeta}${body}`
}
