import type { BodyResult, Header, NetworkRequest, NetworkSettings, ReplayRequestSnapshot, ResourceType } from './types'
import { getHeader, setHeader, withParams, paramsOf } from './http'
import { splitUrl } from './url'

export const DEFAULT_NETWORK_SETTINGS: NetworkSettings = {
  upstreamProxy: '',
  proxyBypass: 'localhost,127.0.0.1,::1',
  ignoreTlsErrors: false,
  defaultHttp2: false,
  defaultFollowRedirects: false,
  bodyCacheMaxMb: 50,
  userAgent: '',
  clientCertPath: '',
  clientKeyPath: '',
  clientPfxPath: '',
  clientCertPassphrase: ''
}

export function sanitizeNetworkSettings(v: unknown): NetworkSettings {
  if (!v || typeof v !== 'object') return { ...DEFAULT_NETWORK_SETTINGS }
  const o = v as Partial<NetworkSettings>
  const mbRaw = typeof o.bodyCacheMaxMb === 'number' && Number.isFinite(o.bodyCacheMaxMb) ? Math.round(o.bodyCacheMaxMb) : DEFAULT_NETWORK_SETTINGS.bodyCacheMaxMb
  return {
    upstreamProxy: typeof o.upstreamProxy === 'string' ? o.upstreamProxy.trim().slice(0, 300) : '',
    proxyBypass: typeof o.proxyBypass === 'string' ? o.proxyBypass.trim().slice(0, 500) : DEFAULT_NETWORK_SETTINGS.proxyBypass,
    ignoreTlsErrors: o.ignoreTlsErrors === true,
    defaultHttp2: o.defaultHttp2 === true,
    defaultFollowRedirects: o.defaultFollowRedirects === true,
    bodyCacheMaxMb: Math.max(0, Math.min(500, mbRaw)),
    userAgent: typeof o.userAgent === 'string' ? o.userAgent.trim().slice(0, 600) : '',
    clientCertPath: typeof o.clientCertPath === 'string' ? o.clientCertPath.trim().slice(0, 1000) : '',
    clientKeyPath: typeof o.clientKeyPath === 'string' ? o.clientKeyPath.trim().slice(0, 1000) : '',
    clientPfxPath: typeof o.clientPfxPath === 'string' ? o.clientPfxPath.trim().slice(0, 1000) : '',
    clientCertPassphrase: typeof o.clientCertPassphrase === 'string' ? o.clientCertPassphrase.slice(0, 500) : ''
  }
}

/** Tokenize a POSIX shell command (handles single quotes, double quotes, $'...', and backslash continuations). */
function tokenizeShell(input: string): string[] {
  const src = input.trim()
  const tokens: string[] = []
  let cur = ''
  let active = false
  let i = 0
  while (i < src.length) {
    const ch = src[i]
    // Unquoted backslash-newline line continuation: drop both characters without injecting space.
    if (ch === '\\' && (src[i + 1] === '\n' || (src[i + 1] === '\r' && src[i + 2] === '\n'))) {
      i += src[i + 1] === '\r' ? 3 : 2
      continue
    }
    if (/\s/.test(ch)) {
      if (active) {
        tokens.push(cur)
        cur = ''
        active = false
      }
      i++
      continue
    }
    active = true
    if (ch === "'" || (ch === '$' && src[i + 1] === "'")) {
      const ansi = ch === '$'
      i += ansi ? 2 : 1
      while (i < src.length && src[i] !== "'") {
        if (ansi && src[i] === '\\' && i + 1 < src.length) {
          const next = src[++i]
          cur += next === 'n' ? '\n' : next === 'r' ? '\r' : next === 't' ? '\t' : next
        } else cur += src[i]
        i++
      }
      i++ // skip closing '
    } else if (ch === '"') {
      i++
      while (i < src.length && src[i] !== '"') {
        if (src[i] === '\\' && (src[i + 1] === '\n' || (src[i + 1] === '\r' && src[i + 2] === '\n'))) {
          i += src[i + 1] === '\r' ? 3 : 2
          continue
        }
        if (src[i] === '\\' && i + 1 < src.length && '"\\$`'.includes(src[i + 1])) cur += src[++i]
        else cur += src[i]
        i++
      }
      i++ // skip closing "
    } else if (ch === '\\' && i + 1 < src.length) {
      cur += src[++i]
      i++
    } else {
      cur += ch
      i++
    }
  }
  if (active) tokens.push(cur)
  return tokens
}

const CURL_ATTACHED_SHORT_VALUE_FLAGS = new Set([
  '-X', '-H', '-b', '-A', '-e', '-u', '-d', '-F', '-o', '-m', '-x', '-U', '-E', '-w', '-D', '-c', '-T', '-r', '-K'
])

const CURL_SKIP_VALUE_FLAGS = new Set([
  '-F', '--form', '--form-string',
  '-E', '--cert', '--key', '--cacert', '--capath', '--cert-type', '--key-type', '--pass',
  '-w', '--write-out',
  '-o', '--output',
  '-D', '--dump-header',
  '-c', '--cookie-jar',
  '-m', '--max-time', '--connect-timeout',
  '-x', '--proxy', '-U', '--proxy-user', '--noproxy',
  '--resolve', '--connect-to', '--interface', '--dns-servers',
  '--retry', '--retry-delay', '--retry-max-time', '--limit-rate', '--max-redirs',
  '-K', '--config', '--unix-socket', '--abstract-unix-socket',
  '-T', '--upload-file', '-r', '--range',
  '--ciphers', '--tls-max', '--proto', '--proto-redir', '--referer-policy'
])

/**
 * Parse a `curl` CLI command into a {@link ReplayRequestSnapshot}.
 * Supports -X/--request, -H/--header, -b/--cookie, -A/--user-agent, -e/--referer,
 * -u/--user, --oauth2-bearer, -d/--data/--data-raw/--data-binary/--data-urlencode,
 * --json, -G/--get, -k/--insecure, -L/--location, --http2, --url, `--flag=val`,
 * and attached short flags (`-XPOST`, `-H'...'`).
 */
export function parseCurl(command: string): ReplayRequestSnapshot {
  const tokens = tokenizeShell(command)
  if (!tokens.length) throw new Error('Paste a curl command to import.')
  let i = tokens[0].toLowerCase() === 'curl' ? 1 : 0
  let method: string | null = null
  let url = ''
  let headers: Header[] = []
  const cookieParts: string[] = []
  const dataParts: string[] = []
  let hasDataFlag = false
  let forceGet = false
  let ignoreTlsErrors = false
  let followRedirects = false
  let http2 = false
  let isJson = false

  const consumeVal = (flag: string, inlineVal: string | undefined): string => {
    if (inlineVal !== undefined) return inlineVal
    if (i + 1 >= tokens.length) throw new Error(`Missing value after ${flag}`)
    return tokens[++i]
  }

  for (; i < tokens.length; i++) {
    const rawTok = tokens[i]
    let flag = rawTok
    let inlineVal: string | undefined
    if (rawTok.startsWith('--')) {
      const eq = rawTok.indexOf('=')
      if (eq > 2) {
        flag = rawTok.slice(0, eq)
        inlineVal = rawTok.slice(eq + 1)
      }
    } else if (rawTok.startsWith('-') && rawTok.length > 2 && CURL_ATTACHED_SHORT_VALUE_FLAGS.has(rawTok.slice(0, 2))) {
      flag = rawTok.slice(0, 2)
      inlineVal = rawTok.slice(2)
    }

    if (flag === '-X' || flag === '--request') {
      method = consumeVal(flag, inlineVal).toUpperCase()
    } else if (flag === '-H' || flag === '--header') {
      const raw = consumeVal(flag, inlineVal)
      const colon = raw.indexOf(':')
      if (colon > 0) {
        const name = raw.slice(0, colon).trim()
        const val = raw.slice(colon + 1).trim()
        // In curl, `-H "Header:"` with empty value suppresses/removes that header.
        if (val === '') headers = setHeader(headers, name, null)
        else headers.push([name, val])
      } else if (raw.endsWith(';') && raw.length > 1) {
        // In curl, `-H "X-Empty;"` sends an explicit empty header value.
        const name = raw.slice(0, -1).trim()
        if (name) headers.push([name, ''])
      }
    } else if (flag === '-b' || flag === '--cookie') {
      const cval = consumeVal(flag, inlineVal).trim()
      if (cval) cookieParts.push(cval)
    } else if (flag === '-A' || flag === '--user-agent') {
      headers = setHeader(headers, 'User-Agent', consumeVal(flag, inlineVal))
    } else if (flag === '-e' || flag === '--referer') {
      headers = setHeader(headers, 'Referer', consumeVal(flag, inlineVal))
    } else if (flag === '-u' || flag === '--user') {
      const cred = consumeVal(flag, inlineVal)
      let bin = ''
      for (const b of new TextEncoder().encode(cred)) bin += String.fromCharCode(b)
      headers = setHeader(headers, 'Authorization', `Basic ${btoa(bin)}`)
    } else if (flag === '--oauth2-bearer') {
      headers = setHeader(headers, 'Authorization', `Bearer ${consumeVal(flag, inlineVal)}`)
    } else if (flag === '-d' || flag === '--data' || flag === '--data-raw' || flag === '--data-binary' || flag === '--data-ascii') {
      hasDataFlag = true
      dataParts.push(consumeVal(flag, inlineVal))
    } else if (flag === '--data-urlencode') {
      hasDataFlag = true
      const v = consumeVal(flag, inlineVal)
      const eq = v.indexOf('=')
      dataParts.push(eq >= 0 ? `${v.slice(0, eq)}=${encodeURIComponent(v.slice(eq + 1))}` : encodeURIComponent(v))
    } else if (flag === '--json') {
      hasDataFlag = true
      dataParts.push(consumeVal(flag, inlineVal))
      isJson = true
    } else if (flag === '-G' || flag === '--get') {
      forceGet = true
    } else if (flag === '-I' || flag === '--head') {
      method = 'HEAD'
    } else if (flag === '-k' || flag === '--insecure') {
      ignoreTlsErrors = true
    } else if (flag === '-L' || flag === '--location') {
      followRedirects = true
    } else if (flag === '--http2' || flag === '--http2-prior-knowledge') {
      http2 = true
    } else if (flag === '--url') {
      url = consumeVal(flag, inlineVal)
    } else if (
      flag === '--compressed' ||
      flag === '-i' ||
      flag === '-s' ||
      flag === '-S' ||
      flag === '-v' ||
      flag === '-f' ||
      flag === '--fail' ||
      flag === '--silent' ||
      flag === '--show-error' ||
      flag === '--include' ||
      flag === '--verbose' ||
      flag === '--globoff' ||
      flag === '-g' ||
      flag === '--http1.1' ||
      flag === '--http1.0'
    ) {
      /* informational flags */
    } else if (/^-[isSkLGvIfg]{2,}$/.test(flag)) {
      if (flag.includes('k')) ignoreTlsErrors = true
      if (flag.includes('L')) followRedirects = true
      if (flag.includes('G')) forceGet = true
      if (flag.includes('I')) method = 'HEAD'
    } else if (CURL_SKIP_VALUE_FLAGS.has(flag)) {
      if (inlineVal === undefined && i + 1 < tokens.length) i++ // skip flag value
    } else if (flag === '--') {
      if (i + 1 < tokens.length && !url) url = tokens[++i]
    } else if (!rawTok.startsWith('-') && !url) {
      url = rawTok
    }
  }

  if (cookieParts.length) {
    const existingCookie = getHeader(headers, 'cookie')
    const combined = existingCookie ? `${existingCookie}; ${cookieParts.join('; ')}` : cookieParts.join('; ')
    headers = setHeader(headers, 'Cookie', combined)
  }

  if (!url) throw new Error('Could not find a URL in that curl command.')
  if (!/^https?:\/\//i.test(url)) url = `https://${url}`

  let body = dataParts.join('&')
  if (forceGet && body) {
    const existing = paramsOf(url)
    const safeDec = (s: string) => {
      try {
        return decodeURIComponent(s.replace(/\+/g, ' '))
      } catch {
        return s
      }
    }
    const extra = body.split('&').filter(Boolean).map((p): [string, string] => {
      const idx = p.indexOf('=')
      return idx === -1 ? [safeDec(p), ''] : [safeDec(p.slice(0, idx)), safeDec(p.slice(idx + 1))]
    })
    url = withParams(url, [...existing, ...extra])
    body = ''
  }

  if (isJson) {
    if (!headers.some(([k]) => k.toLowerCase() === 'content-type')) headers.push(['Content-Type', 'application/json'])
    if (!headers.some(([k]) => k.toLowerCase() === 'accept')) headers.push(['Accept', 'application/json'])
  } else if (hasDataFlag && !forceGet && !headers.some(([k]) => k.toLowerCase() === 'content-type')) {
    headers.push(['Content-Type', 'application/x-www-form-urlencoded'])
  }

  const finalMethod = forceGet ? 'GET' : (method ?? (hasDataFlag ? 'POST' : 'GET'))
  const options = ignoreTlsErrors || followRedirects || http2 ? { ignoreTlsErrors, followRedirects, http2 } : undefined
  return { method: finalMethod, url, headers, body, ...(options ? { options } : {}) }
}

/** Infer a ResourceType from HAR mimeType/resourceType hints. */
function harResourceType(entry: Record<string, unknown>, mime: string): ResourceType {
  const hint = String(entry._resourceType ?? '').toLowerCase()
  if (hint === 'xhr') return 'XHR'
  if (hint === 'fetch') return 'Fetch'
  if (hint === 'document') return 'Document'
  if (hint === 'script') return 'Script'
  if (hint === 'stylesheet') return 'Stylesheet'
  if (hint === 'image') return 'Image'
  if (hint === 'font') return 'Font'
  if (hint === 'websocket') return 'WebSocket'
  if (/html/i.test(mime)) return 'Document'
  if (/javascript|ecmascript/i.test(mime)) return 'Script'
  if (/css/i.test(mime)) return 'Stylesheet'
  if (/image\//i.test(mime)) return 'Image'
  if (/json|xml|graphql|form/i.test(mime)) return 'Fetch'
  return 'Other'
}

const MAX_HAR_BODY_CHARS = 5 * 1024 * 1024

/**
 * Import a HAR 1.2 JSON object into Wirestoat NetworkRequest records + cached response bodies.
 */
export function parseHar(
  input: unknown,
  opts: { sessionId: string; tabId?: string; isInScope: (url: string) => boolean; newId: () => string }
): { requests: NetworkRequest[]; bodies: Map<string, BodyResult> } {
  const log = (input as { log?: { entries?: unknown[] } } | null)?.log
  if (!log || !Array.isArray(log.entries)) throw new Error('This file does not look like a valid HAR archive (missing log.entries).')
  const requests: NetworkRequest[] = []
  const bodies = new Map<string, BodyResult>()
  const tabId = opts.tabId ?? 'har-import'

  for (const raw of log.entries) {
    if (!raw || typeof raw !== 'object') continue
    const entry = raw as Record<string, unknown>
    const reqObj = entry.request as Record<string, unknown> | undefined
    const resObj = entry.response as Record<string, unknown> | undefined
    const url = typeof reqObj?.url === 'string' ? reqObj.url : ''
    if (!/^(https?|wss?):\/\//i.test(url)) continue
    const method = typeof reqObj?.method === 'string' ? reqObj.method.toUpperCase() : 'GET'
    const reqHeaders: Header[] = Array.isArray(reqObj?.headers)
      ? (reqObj.headers as Array<{ name?: unknown; value?: unknown }>)
          .filter((h) => typeof h?.name === 'string' && !h.name.startsWith(':'))
          .map((h) => [String(h.name), String(h.value ?? '')])
      : []
    const postDataObj = reqObj?.postData as { text?: unknown; params?: unknown } | undefined
    let rawPostData: string | undefined = typeof postDataObj?.text === 'string' && postDataObj.text.length > 0 ? postDataObj.text : undefined
    if (rawPostData === undefined && Array.isArray(postDataObj?.params) && postDataObj.params.length > 0) {
      const pairs: string[] = []
      for (const p of postDataObj.params as Array<{ name?: unknown; value?: unknown }>) {
        if (!p || typeof p.name !== 'string') continue
        pairs.push(`${encodeURIComponent(p.name)}=${encodeURIComponent(typeof p.value === 'string' ? p.value : '')}`)
      }
      if (pairs.length) rawPostData = pairs.join('&')
    } else if (rawPostData === undefined && typeof postDataObj?.text === 'string') {
      rawPostData = postDataObj.text
    }
    const postDataTruncated = rawPostData !== undefined && rawPostData.length > MAX_HAR_BODY_CHARS
    const postData = postDataTruncated ? rawPostData!.slice(0, MAX_HAR_BODY_CHARS) : rawPostData
    const id = opts.newId()
    const parts = splitUrl(url)
    const timestamp = typeof entry.startedDateTime === 'string' && !Number.isNaN(Date.parse(entry.startedDateTime))
      ? Date.parse(entry.startedDateTime)
      : Date.now()
    const duration = typeof entry.time === 'number' && Number.isFinite(entry.time) ? Math.max(0, entry.time) : undefined

    const resHeaders: Header[] = Array.isArray(resObj?.headers)
      ? (resObj.headers as Array<{ name?: unknown; value?: unknown }>)
          .filter((h) => typeof h?.name === 'string' && !h.name.startsWith(':'))
          .map((h) => [String(h.name), String(h.value ?? '')])
      : []
    const content = resObj?.content as { text?: unknown; encoding?: unknown; mimeType?: unknown; size?: unknown } | undefined
    const mimeType = typeof content?.mimeType === 'string' ? content.mimeType.split(';')[0].trim() : ''
    const status = typeof resObj?.status === 'number' ? resObj.status : 0

    if (typeof content?.text === 'string') {
      const wasBase64 = content.encoding === 'base64'
      const isTextual = !mimeType || /json|xml|html|text\/|javascript|ecmascript|css|graphql|x-www-form-urlencoded|svg/i.test(mimeType)
      let bodyText = content.text
      let base64Encoded = wasBase64
      if (wasBase64 && isTextual && bodyText.length <= MAX_HAR_BODY_CHARS * 2) {
        try {
          const bin = atob(content.text.replace(/\s+/g, ''))
          const bytes = new Uint8Array(bin.length)
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
          bodyText = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
          base64Encoded = false
        } catch {
          /* keep base64 if not valid UTF-8 */
        }
      }
      const size = typeof content.size === 'number' && content.size >= 0
        ? content.size
        : base64Encoded
          ? Math.floor((bodyText.length * 3) / 4)
          : new TextEncoder().encode(bodyText).length
      const truncated = bodyText.length > MAX_HAR_BODY_CHARS
      if (truncated) {
        const capLen = base64Encoded ? Math.floor(MAX_HAR_BODY_CHARS / 4) * 4 : MAX_HAR_BODY_CHARS
        bodyText = bodyText.slice(0, capLen)
      }
      bodies.set(id, { body: bodyText, base64Encoded, size, truncated })
    }

    requests.push({
      id,
      cdpId: `har:${id}`,
      tabId,
      sessionId: opts.sessionId,
      method,
      url,
      scheme: parts.scheme,
      host: parts.host,
      path: parts.path,
      query: parts.query,
      headers: reqHeaders,
      ...(postData !== undefined ? { postData } : {}),
      ...(postDataTruncated ? { postDataTruncated: true } : {}),
      hasPostData: postData !== undefined && postData.length > 0,
      resourceType: /^wss?:/i.test(url) ? 'WebSocket' : harResourceType(entry, mimeType),
      initiator: { type: 'other' },
      timestamp,
      duration,
      finished: true,
      inScope: opts.isInScope(url),
      source: 'import',
      ...(status > 0
        ? {
            response: {
              status,
              statusText: typeof resObj?.statusText === 'string' ? resObj.statusText : '',
              protocol: typeof resObj?.httpVersion === 'string' ? resObj.httpVersion : 'HTTP/1.1',
              headers: resHeaders,
              mimeType,
              fromCache: false,
              size: typeof resObj?.bodySize === 'number' && resObj.bodySize >= 0 ? resObj.bodySize : (typeof content?.size === 'number' ? content.size : undefined),
              bodySize: typeof content?.size === 'number' && content.size >= 0 ? content.size : undefined
            }
          }
        : {})
    })
  }
  return { requests, bodies }
}

function parseRequestCookiesForHar(headers: Header[]): Array<{ name: string; value: string }> {
  const out: Array<{ name: string; value: string }> = []
  for (const [k, v] of headers) {
    if (k.toLowerCase() !== 'cookie') continue
    for (const part of v.split(';')) {
      const idx = part.indexOf('=')
      if (idx <= 0) continue
      const name = part.slice(0, idx).trim()
      if (name) out.push({ name, value: part.slice(idx + 1).trim() })
    }
  }
  return out
}

function parseResponseCookiesForHar(headers: Header[]): Array<{ name: string; value: string }> {
  const out: Array<{ name: string; value: string }> = []
  for (const [k, v] of headers) {
    if (k.toLowerCase() !== 'set-cookie') continue
    const first = v.split(';')[0] ?? ''
    const idx = first.indexOf('=')
    if (idx <= 0) continue
    const name = first.slice(0, idx).trim()
    if (name) out.push({ name, value: first.slice(idx + 1).trim() })
  }
  return out
}

/**
 * Serialize captured Wirestoat NetworkRequests (and optional response bodies) to a standard HAR 1.2 object.
 */
export function buildHar(
  requests: NetworkRequest[],
  getBody: (requestId: string) => BodyResult | undefined,
  creator: { name: string; version: string } = { name: 'Wirestoat', version: '0.1.0' }
): { log: { version: '1.2'; creator: { name: string; version: string }; entries: Array<Record<string, unknown>> } } {
  const entries = requests.map((req) => {
    const body = getBody(req.id)
    const totalMs = Math.max(0, req.duration ?? req.response?.timing?.totalMs ?? 0)
    const reqHeaders = req.headers.map(([name, value]) => ({ name, value }))
    const resHeaders = (req.response?.headers ?? []).map(([name, value]) => ({ name, value }))
    const postText = req.postData ?? ''
    const postBytes = postText ? new TextEncoder().encode(postText).length : 0
    const reqContentType = getHeader(req.headers, 'content-type') ?? ''
    const mimeType = req.response?.mimeType ?? (getHeader(req.response?.headers ?? [], 'content-type') ?? '').split(';')[0].trim()
    const contentSize = body?.size ?? req.response?.bodySize ?? req.response?.size ?? 0
    const t = req.response?.timing

    const ts = Number.isFinite(req.timestamp) && Math.abs(req.timestamp) <= 8.64e15 ? req.timestamp : Date.now()
    return {
      startedDateTime: new Date(ts).toISOString(),
      time: totalMs,
      _resourceType: req.resourceType.toLowerCase(),
      ...(req.note ? { comment: req.note } : {}),
      request: {
        method: req.method,
        url: req.url,
        httpVersion: req.response?.protocol || 'HTTP/1.1',
        cookies: parseRequestCookiesForHar(req.headers),
        headers: reqHeaders,
        queryString: paramsOf(req.url).map(([name, value]) => ({ name, value })),
        ...(postText ? { postData: { mimeType: reqContentType, text: postText } } : {}),
        headersSize: -1,
        bodySize: postBytes
      },
      response: {
        status: req.response?.status ?? 0,
        statusText: req.response?.statusText ?? '',
        httpVersion: req.response?.protocol || 'HTTP/1.1',
        cookies: parseResponseCookiesForHar(req.response?.headers ?? []),
        headers: resHeaders,
        content: {
          size: contentSize,
          mimeType,
          ...(body ? { text: body.body, ...(body.base64Encoded ? { encoding: 'base64' } : {}) } : {})
        },
        redirectURL: getHeader(req.response?.headers ?? [], 'location') ?? '',
        headersSize: -1,
        bodySize: req.response?.size ?? (body ? contentSize : -1)
      },
      cache: {},
      timings: t
        ? {
            blocked: -1,
            dns: t.dnsMs,
            connect: t.connectMs,
            ssl: t.sslMs,
            send: t.sendMs,
            wait: t.waitMs,
            receive: t.receiveMs
          }
        : {
            blocked: -1,
            dns: -1,
            connect: -1,
            ssl: -1,
            send: 0,
            wait: totalMs,
            receive: 0
          }
    }
  })

  return {
    log: {
      version: '1.2',
      creator,
      entries
    }
  }
}
