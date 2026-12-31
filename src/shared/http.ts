import type { Header, ReplayRequestSnapshot, RequestTarget } from './types'

export function getHeader(headers: Header[], name: string): string | undefined {
  const n = name.toLowerCase()
  for (const [k, v] of headers) if (k.toLowerCase() === n) return v
  return undefined
}

export function getHeaders(headers: Header[], name: string): string[] {
  const n = name.toLowerCase()
  return headers.filter(([k]) => k.toLowerCase() === n).map(([, v]) => v)
}

export function setHeader(headers: Header[], name: string, value: string | null): Header[] {
  const n = name.toLowerCase()
  const out: Header[] = []
  let replaced = false
  for (const h of headers) {
    if (h[0].toLowerCase() !== n) {
      out.push(h)
      continue
    }
    if (replaced || value === null) continue
    out.push([h[0], value])
    replaced = true
  }
  if (!replaced && value !== null) out.push([name, value])
  return out
}

/** Convert a CDP headers object (`{name: "a\nb"}`) to an ordered list, splitting multi-values. */
export function headersFromObject(obj: Record<string, string> | undefined): Header[] {
  const out: Header[] = []
  if (!obj) return out
  for (const [k, v] of Object.entries(obj)) {
    for (const line of String(v).split(/\r?\n/)) out.push([k, line])
  }
  return out
}

// ---- Query parameters -----------------------------------------------------

export type Param = [name: string, value: string]

export function parseQueryString(query: string): Param[] {
  const q = query.replace(/^\?/, '')
  if (!q) return []
  return q.split('&').map((pair) => {
    const i = pair.indexOf('=')
    const rawK = i === -1 ? pair : pair.slice(0, i)
    const rawV = i === -1 ? '' : pair.slice(i + 1)
    return [safeDecode(rawK), safeDecode(rawV)] as Param
  })
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s.replace(/\+/g, ' '))
  } catch {
    return s
  }
}

function encodeParamComponent(s: string): string {
  const parts = s.split(/(\{\{\s*[A-Za-z_][\w.-]*\s*\}\})/g)
  return parts.map((p, idx) => (idx % 2 === 1 ? p : encodeURIComponent(p))).join('')
}

export function buildQueryString(params: Param[]): string {
  return params
    .filter(([k]) => k !== '')
    .map(([k, v]) => `${encodeParamComponent(k)}=${encodeParamComponent(v)}`)
    .join('&')
}

/** Replace the query portion of `url` with `params`, preserving the fragment. */
export function withParams(url: string, params: Param[]): string {
  const hashIdx = url.indexOf('#')
  const hash = hashIdx === -1 ? '' : url.slice(hashIdx)
  const base = hashIdx === -1 ? url : url.slice(0, hashIdx)
  const qIdx = base.indexOf('?')
  const path = qIdx === -1 ? base : base.slice(0, qIdx)
  const qs = buildQueryString(params)
  return `${path}${qs ? `?${qs}` : ''}${hash}`
}

export function paramsOf(url: string): Param[] {
  const hashIdx = url.indexOf('#')
  const base = hashIdx === -1 ? url : url.slice(0, hashIdx)
  const qIdx = base.indexOf('?')
  return qIdx === -1 ? [] : parseQueryString(base.slice(qIdx + 1))
}

// ---- Cookies --------------------------------------------------------------

export function parseCookieHeader(value: string): Array<[string, string]> {
  return value
    .split(/;\s*/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((part) => {
      const i = part.indexOf('=')
      return i === -1 ? ([part.trim(), ''] as [string, string]) : ([part.slice(0, i).trim(), part.slice(i + 1).trim()] as [string, string])
    })
}

export function buildCookieHeader(cookies: Array<[string, string]>): string {
  return cookies.map(([k, v]) => `${k}=${v}`).join('; ')
}

export interface ParsedSetCookie {
  name: string
  value: string
  attributes: Array<[string, string]>
  raw: string
}

export function parseSetCookie(raw: string): ParsedSetCookie {
  const [pairRaw = '', ...attrs] = raw.split(/;\s*/)
  const pair = pairRaw.trim()
  const i = pair.indexOf('=')
  return {
    name: i === -1 ? pair : pair.slice(0, i).trim(),
    value: i === -1 ? '' : pair.slice(i + 1).trim(),
    attributes: attrs
      .map((a) => a.trim())
      .filter(Boolean)
      .map((a) => {
        const j = a.indexOf('=')
        return (j === -1 ? [a, ''] : [a.slice(0, j).trim(), a.slice(j + 1).trim()]) as [string, string]
      }),
    raw
  }
}

// ---- Raw request text -----------------------------------------------------

/** Extract the raw path+query slice from a URL string without `new URL()` collapsing `/../` segments. */
export function rawPathFromUrl(urlStr: string): string {
  const m = urlStr.match(/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*(.*)$/i)
  if (!m) return urlStr.startsWith('/') ? urlStr : '/'
  const rest = m[1].split('#')[0]
  if (!rest) return '/'
  return rest.startsWith('/') ? rest : `/${rest}`
}

export function formatRawRequest(req: ReplayRequestSnapshot, protocol = 'HTTP/1.1'): string {
  let path = req.rawPath || req.url
  let host = ''
  try {
    const u = new URL(req.url)
    if (!req.rawPath) path = `${u.pathname}${u.search}` || '/'
    host = u.host
  } catch {
    /* leave as-is */
  }
  const lines = [`${req.method} ${path} ${protocol}`]
  const hasHost = req.headers.some(([k]) => k.toLowerCase() === 'host')
  if (!hasHost && host) lines.push(`Host: ${host}`)
  for (const [k, v] of req.headers) lines.push(`${k}: ${v}`)
  return `${lines.join('\n')}\n\n${req.body}`
}

/**
 * Parse text produced by {@link formatRawRequest} back into a request.
 * By default the scheme and host come from the Host header (falling back to `baseUrl`).
 * When `opts.preserveTarget` is provided (or `opts.keepBaseOrigin` is true), the connection
 * destination stays pinned to that target/origin while the edited `Host` header is sent verbatim
 * (enabling Host-header injection and virtual-host testing).
 */
export function parseRawRequest(
  text: string,
  baseUrl: string,
  opts?: { preserveTarget?: RequestTarget; keepBaseOrigin?: boolean }
): ReplayRequestSnapshot {
  const separator = /\r?\n\r?\n/.exec(text)
  const head = (separator ? text.slice(0, separator.index) : text).replace(/\r\n/g, '\n')
  const body = separator ? text.slice(separator.index + separator[0].length) : ''
  const [requestLine, ...headerLines] = head.split('\n')
  const m = requestLine.trim().match(/^(\S+)\s+(.+?)(?:\s+HTTP\/[\d.]+)?$/i)
  const method = (m?.[1] ?? 'GET').toUpperCase()
  const target = (m?.[2] ?? '/').trim()
  const headers: Header[] = []
  for (const line of headerLines) {
    const i = line.indexOf(':')
    if (i <= 0) continue
    headers.push([line.slice(0, i).trim(), line.slice(i + 1).trim()])
  }
  let base: URL
  try {
    base = new URL(baseUrl)
  } catch {
    base = new URL('https://localhost/')
  }
  let url: string
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(target)) {
    url = target
  } else if (opts?.preserveTarget) {
    const t = opts.preserveTarget
    const portPart = t.port ? `:${t.port}` : ''
    url = `${t.protocol}//${t.host}${portPart}${target.startsWith('/') ? target : `/${target}`}`
  } else if (opts?.keepBaseOrigin) {
    url = `${base.protocol}//${base.host}${target.startsWith('/') ? target : `/${target}`}`
  } else {
    const host = getHeader(headers, 'host')?.trim() || base.host
    url = `${base.protocol}//${host}${target.startsWith('/') ? target : `/${target}`}`
  }
  // Preserve rawPath when the raw request target contains non-normalized sequences (e.g. /../ or raw escapes).
  let rawPath: string | undefined
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(target)) {
    const cleanTarget = target.startsWith('/') ? target : `/${target}`
    try {
      const normalized = new URL(url)
      if (`${normalized.pathname}${normalized.search}` !== cleanTarget) rawPath = cleanTarget
    } catch {
      rawPath = cleanTarget
    }
  }
  return {
    method,
    url,
    ...(rawPath ? { rawPath } : {}),
    headers,
    body,
    ...(opts?.preserveTarget ? { target: opts.preserveTarget } : {})
  }
}

/** Build the effective TCP/TLS destination URL for a request (honoring decoupled `target`). */
export function effectiveTargetUrl(req: Pick<ReplayRequestSnapshot, 'url' | 'target'>): string {
  if (!req.target) return req.url
  try {
    const u = new URL(req.url)
    const portPart = req.target.port ? `:${req.target.port}` : ''
    return `${req.target.protocol}//${req.target.host}${portPart}${u.pathname}${u.search}`
  } catch {
    const portPart = req.target.port ? `:${req.target.port}` : ''
    return `${req.target.protocol}//${req.target.host}${portPart}/`
  }
}

/** POSIX shell single-quote escaping. */
function shq(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`
}

const SAFE_SHELL_METHOD = /^[A-Za-z0-9_-]+$/

function shqMethod(method: string): string {
  const clean = method.trim() || 'GET'
  return SAFE_SHELL_METHOD.test(clean) ? clean : shq(clean)
}

export function toCurl(req: ReplayRequestSnapshot): string {
  const targetUrl = effectiveTargetUrl(req)
  const lines = [`curl -i -s -g -X ${shqMethod(req.method)} ${shq(targetUrl)}`]
  if (req.options?.ignoreTlsErrors) lines[0] += ' -k'
  if (req.options?.followRedirects) lines[0] += ' -L'
  const hasExplicitHost = req.headers.some(([k]) => k.toLowerCase() === 'host')
  if (req.target && !hasExplicitHost) {
    try {
      const origHost = new URL(req.url).host
      if (origHost) lines.push(`-H ${shq(`Host: ${origHost}`)}`)
    } catch {
      /* ignore */
    }
  }
  for (const [k, v] of req.headers) {
    const lower = k.toLowerCase()
    if (lower === 'content-length' || lower.startsWith(':')) continue
    // In curl, `-H 'Name;'` transmits an empty header value whereas `-H 'Name: '` drops it.
    lines.push(`-H ${shq(v === '' ? `${k};` : `${k}: ${v}`)}`)
  }
  if (req.bodyBase64) {
    lines.push('--data-binary @-')
    return `printf %s ${shq(req.bodyBase64)} | base64 -d | ${lines.join(' \\\n  ')}`
  }
  if (req.body) lines.push(`--data-raw ${shq(req.body)}`)
  return lines.join(' \\\n  ')
}

/** Generate a standalone Python `requests` snippet for PoCs and scripts. */
export function toPythonRequests(req: ReplayRequestSnapshot): string {
  const url = effectiveTargetUrl(req)
  const headers: Record<string, string> = {}
  for (const [k, v] of req.headers) {
    const lower = k.toLowerCase()
    if (lower === 'content-length' || lower.startsWith(':')) continue
    headers[k] = headers[k] ? `${headers[k]}, ${v}` : v
  }
  const lines = ['import requests', '', `url = ${JSON.stringify(url)}`, `headers = ${JSON.stringify(headers, null, 2)}`]
  const args = [`${JSON.stringify(req.method)}`, 'url', 'headers=headers']
  if (req.body) {
    lines.push(`data = ${JSON.stringify(req.body)}`)
    args.push('data=data')
  }
  if (req.options?.ignoreTlsErrors) args.push('verify=False')
  args.push(`allow_redirects=${req.options?.followRedirects ? 'True' : 'False'}`)
  lines.push('', `resp = requests.request(${args.join(', ')})`, 'print(resp.status_code, len(resp.content))', 'print(resp.text[:1000])')
  return lines.join('\n')
}

/** Generate a browser/Node `fetch` snippet. */
export function toFetch(req: ReplayRequestSnapshot): string {
  const url = effectiveTargetUrl(req)
  const headers: Record<string, string> = {}
  for (const [k, v] of req.headers) {
    const lower = k.toLowerCase()
    if (lower === 'content-length' || lower.startsWith(':')) continue
    headers[k] = v
  }
  const init: Record<string, unknown> = {
    method: req.method,
    headers,
    ...(req.body ? { body: req.body } : {}),
    redirect: req.options?.followRedirects ? 'follow' : 'manual'
  }
  return `fetch(${JSON.stringify(url)}, ${JSON.stringify(init, null, 2)})\n  .then(r => r.text())\n  .then(console.log);`
}

/** Generate an `ffuf` CLI command ready for fuzzing (user replaces a param value with FUZZ). */
export function toFfuf(req: ReplayRequestSnapshot): string {
  const url = effectiveTargetUrl(req)
  const lines = [`ffuf -u ${shq(url)} -X ${shqMethod(req.method)} -w wordlist.txt`]
  for (const [k, v] of req.headers) {
    const lower = k.toLowerCase()
    if (lower === 'content-length' || lower.startsWith(':')) continue
    lines.push(`-H ${shq(`${k}: ${v}`)}`)
  }
  if (req.body) lines.push(`-d ${shq(req.body)}`)
  return lines.join(' \\\n  ')
}

/** Headers that cannot/should not be set when replaying with our own client. */
export const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'transfer-encoding',
  'upgrade',
  'proxy-connection',
  'proxy-authorization',
  'proxy-authenticate',
  'te',
  'trailer'
])
