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
const fatalDec = new TextDecoder('utf-8', { fatal: true })

function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/\s+/g, '')
  try {
    const bin = atob(clean)
    const out = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
    return out
  } catch {
    return new Uint8Array(0)
  }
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

function indexOfBytes(haystack: Uint8Array, needle: Uint8Array, from = 0): number {
  if (!needle.length) return from
  const limit = haystack.length - needle.length
  outer: for (let i = Math.max(0, from); i <= limit; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer
    }
    return i
  }
  return -1
}

function findHeaderSplit(bytes: Uint8Array): { idx: number; len: number } | null {
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === 0x0d && bytes[i + 1] === 0x0a && bytes[i + 2] === 0x0d && bytes[i + 3] === 0x0a) {
      return { idx: i, len: 4 }
    }
    if (bytes[i] === 0x0a && bytes[i + 1] === 0x0a) {
      return { idx: i, len: 2 }
    }
  }
  return null
}

function isBinaryPayload(valBytes: Uint8Array, filename: string | undefined, ct: string | undefined): boolean {
  if (!valBytes.length) return false
  if (valBytes.includes(0)) return true
  try {
    fatalDec.decode(valBytes)
  } catch {
    return true
  }
  if (filename !== undefined && (!ct || !/^(text\/)|json|xml|javascript|ecmascript|html|css|svg/i.test(ct))) {
    return true
  }
  return false
}

export function extractBoundary(contentType: string | undefined): string | null {
  if (!contentType) return null
  const m = contentType.match(/boundary=(?:"([^"]+)"|([^;\s]+))/i)
  return (m?.[1] ?? m?.[2] ?? '').trim() || null
}

/**
 * Byte-accurate `multipart/form-data` parser. Anchors delimiters to line starts and
 * preserves raw binary part bytes as `base64` when `preserveBinary` is true.
 */
export function parseMultipartBytes(
  bytes: Uint8Array,
  contentType: string | undefined,
  opts?: { preserveBinary?: boolean }
): MultipartPart[] {
  const boundary = extractBoundary(contentType)
  if (!boundary || !bytes.length) return []
  const delim = enc.encode(`--${boundary}`)

  // Locate all line-anchored occurrences of `--boundary` followed by CRLF, LF, or `--`.
  const positions: Array<{ start: number; afterDelim: number; closing: boolean }> = []
  let search = 0
  while (search <= bytes.length - delim.length) {
    const idx = indexOfBytes(bytes, delim, search)
    if (idx === -1) break
    const atLineStart = idx === 0 || bytes[idx - 1] === 0x0a
    const after = idx + delim.length
    const isClose = bytes[after] === 0x2d && bytes[after + 1] === 0x2d
    const isLineEnd =
      after === bytes.length ||
      bytes[after] === 0x0a ||
      (bytes[after] === 0x0d && bytes[after + 1] === 0x0a)
    if (atLineStart && (isClose || isLineEnd)) {
      positions.push({ start: idx, afterDelim: after, closing: isClose })
      if (isClose) break
      search = after
    } else {
      search = idx + 1
    }
  }

  const parts: MultipartPart[] = []
  for (let i = 0; i < positions.length; i++) {
    const cur = positions[i]
    if (cur.closing) break
    const next = positions[i + 1]
    let partStart = cur.afterDelim
    if (bytes[partStart] === 0x0d && bytes[partStart + 1] === 0x0a) partStart += 2
    else if (bytes[partStart] === 0x0a) partStart += 1

    let partEnd = next ? next.start : bytes.length
    if (partEnd >= partStart + 2 && bytes[partEnd - 2] === 0x0d && bytes[partEnd - 1] === 0x0a) partEnd -= 2
    else if (partEnd >= partStart + 1 && bytes[partEnd - 1] === 0x0a) partEnd -= 1
    if (partEnd < partStart) continue

    const seg = bytes.subarray(partStart, partEnd)
    const split = findHeaderSplit(seg)
    if (!split) continue
    const head = dec.decode(seg.subarray(0, split.idx))
    const valBytes = seg.subarray(split.idx + split.len)

    let name = ''
    let filename: string | undefined
    let ct: string | undefined
    for (const line of head.split(/\r?\n/)) {
      const colon = line.indexOf(':')
      if (colon <= 0) continue
      const k = line.slice(0, colon).trim().toLowerCase()
      const v = line.slice(colon + 1).trim()
      if (k === 'content-disposition') {
        const nm = v.match(/\bname=(?:"([^"]*)"|([^;\s]+))/i)
        const fn = v.match(/\bfilename=(?:"([^"]*)"|([^;\s]+))/i)
        if (nm) name = nm[1] ?? nm[2] ?? ''
        if (fn) filename = fn[1] ?? fn[2] ?? ''
      } else if (k === 'content-type') {
        ct = v
      }
    }

    const keepBase64 = opts?.preserveBinary === true && isBinaryPayload(valBytes, filename, ct)
    parts.push({
      id: `part-${i + 1}`,
      name,
      value: keepBase64 ? '' : dec.decode(valBytes),
      ...(keepBase64 ? { base64: bytesToBase64(valBytes) } : {}),
      ...(filename !== undefined ? { filename } : {}),
      ...(ct ? { contentType: ct } : {})
    })
  }
  return parts
}

/** Parse a `multipart/form-data` request body, using raw `bodyBase64` bytes when available to preserve binary attachments. */
export function parseMultipartBody(body: string, contentType: string | undefined, bodyBase64?: string): MultipartPart[] {
  if (bodyBase64) {
    const raw = base64ToBytes(bodyBase64)
    if (raw.length) return parseMultipartBytes(raw, contentType, { preserveBinary: true })
  }
  return parseMultipartBytes(enc.encode(body), contentType, { preserveBinary: false })
}

/** Parse a UTF-8 `multipart/form-data` body into editable parts. */
export function parseMultipart(body: string, contentType: string | undefined): MultipartPart[] {
  return parseMultipartBytes(enc.encode(body), contentType, { preserveBinary: false })
}

const HTTP_TOKEN_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/

/** Build a valid RFC 7578 CRLF `multipart/form-data` body (supports binary file parts via `base64`). */
export function buildMultipart(
  parts: MultipartPart[],
  boundary = '----WirestoatFormBoundary7MA4YWxkTrZu0gW'
): { contentType: string; body: string; bodyBase64?: string } {
  const partPayloads: Array<{ bytes: Uint8Array; isBinary: boolean }> = parts.map((p) =>
    p.base64 ? { bytes: base64ToBytes(p.base64), isBinary: true } : { bytes: enc.encode(p.value), isBinary: false }
  )
  let safeBoundary = boundary.replace(/[\r\n]+/g, '').trim() || '----WirestoatFormBoundary7MA4YWxkTrZu0gW'
  // Ensure the boundary does not collide with any part payload bytes.
  let suffix = 1
  while (
    partPayloads.some(({ bytes }) => indexOfBytes(bytes, enc.encode(`--${safeBoundary}`)) !== -1) &&
    suffix < 1000
  ) {
    safeBoundary = `${safeBoundary.slice(0, 56)}_${suffix++}`
  }

  const chunks: Uint8Array[] = []
  let hasBinary = false
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]
    const payload = partPayloads[i]
    const safeName = p.name.replace(/["\r\n]/g, '')
    let disp = `Content-Disposition: form-data; name="${safeName}"`
    if (p.filename !== undefined) {
      disp += `; filename="${p.filename.replace(/["\r\n]/g, '')}"`
    }
    const headers = [`--${safeBoundary}`, disp]
    const cleanCt = p.contentType?.replace(/[\r\n]+/g, '').trim()
    if (cleanCt) headers.push(`Content-Type: ${cleanCt}`)
    chunks.push(enc.encode(`${headers.join('\r\n')}\r\n\r\n`))
    if (payload.isBinary) hasBinary = true
    chunks.push(payload.bytes)
    chunks.push(enc.encode('\r\n'))
  }
  chunks.push(enc.encode(`--${safeBoundary}--\r\n`))
  const bytes = concatBytes(chunks)
  const boundaryParam = HTTP_TOKEN_RE.test(safeBoundary)
    ? safeBoundary
    : `"${safeBoundary.replace(/[\\"]/g, '\\$&')}"`
  const contentType = `multipart/form-data; boundary=${boundaryParam}`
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
