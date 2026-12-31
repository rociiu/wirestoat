import type { NetworkRequest } from './types'

export type JsFindingKind = 'endpoint' | 'route' | 'graphql' | 'bucket' | 'secret'

export interface JsFinding {
  id: string
  kind: JsFindingKind
  value: string
  /** Optional label for secrets or operation type (e.g. "AWS Access Key", "mutation"). */
  label?: string
  /** Source script or document request id. */
  requestId: string
  sourceUrl: string
  host: string
  inScope: boolean
  /** Short surrounding context snippet (secrets masked where appropriate). */
  snippet?: string
}

export interface SourceMapFile {
  path: string
  content: string
}

export interface ParsedSourceMap {
  requestId: string
  url: string
  host: string
  files: SourceMapFile[]
}

export interface JsReconReport {
  scannedScripts: number
  findings: JsFinding[]
  sourceMaps: ParsedSourceMap[]
}

const SKIP_PATHS = /\.(png|jpe?g|gif|webp|svg|ico|woff2?|ttf|eot|css|less|scss|mp4|mp3|wav|pdf|map)(\?|$)/i
const NOISE_HOSTS = /(w3\.org|schema\.org|openxmlformats|mozilla\.org|reactjs\.org|webpack\.js\.org|example\.com|localhost)/i

const SECRET_PATTERNS: Array<{ label: string; re: RegExp }> = [
  { label: 'AWS Access Key ID', re: /\b(AKIA[0-9A-Z]{16})\b/g },
  { label: 'GitHub Token', re: /\b(gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g },
  { label: 'Slack Token', re: /\b(xox[baprs]-[A-Za-z0-9-]{10,})\b/g },
  { label: 'Stripe Live Key', re: /\b(sk_live_[0-9a-zA-Z]{16,})\b/g },
  { label: 'Google API Key', re: /\b(AIza[0-9A-Za-z\-_]{35})\b/g },
  { label: 'Private Key PEM', re: /(-----BEGIN (?:RSA |EC |DSA |OPENSSH )?PRIVATE KEY-----)/g }
]

const BUCKET_PATTERNS: Array<{ label: string; re: RegExp }> = [
  { label: 'AWS S3', re: /\bhttps?:\/\/[a-z0-9.-]+\.s3(?:[.-][a-z0-9-]+)?\.amazonaws\.com(?:\/[^\s"'`<>]*)?/gi },
  { label: 'AWS S3 URI', re: /\bs3:\/\/[a-z0-9.-]{3,63}(?:\/[^\s"'`<>]*)?/gi },
  { label: 'Google Cloud Storage', re: /\bhttps?:\/\/storage\.googleapis\.com\/[a-z0-9._-]+(?:\/[^\s"'`<>]*)?/gi },
  { label: 'Azure Blob', re: /\bhttps?:\/\/[a-z0-9-]+\.blob\.core\.windows\.net\/[a-z0-9-]+(?:\/[^\s"'`<>]*)?/gi }
]

const API_PATH_RE = /["'`]((?:\/(?:api|apis|v\d+|graphql|rest|internal|admin|auth|oauth|oauth2|account|accounts|user|users|orders?|billing|webhook|webhooks|rpc|trpc)\/[A-Za-z0-9._:/{}$-]{1,140}|\/graphql))["'`]/gi
const ROUTE_RE = /\bpath\s*:\s*["'`](\/[A-Za-z0-9._:/{}$-]{2,100})["'`]/g
const GQL_OP_RE = /\b(query|mutation|subscription)\s+([A-Z][A-Za-z0-9_]{1,60})\s*(?:\(|\{)/g
const FULL_API_URL_RE = /["'`](https?:\/\/[a-z0-9.-]+\.[a-z]{2,}(?::\d+)?\/(?:api|v\d+|graphql|rest|auth|oauth)[^\s"'`<>]{0,120})["'`]/gi

function snippetAt(text: string, index: number, len: number): string {
  const start = Math.max(0, index - 30)
  const end = Math.min(text.length, index + len + 40)
  return text.slice(start, end).replace(/\s+/g, ' ').trim()
}

/** Mask the middle of a sensitive token for safe display while preserving identification. */
export function maskSecret(value: string): string {
  if (value.startsWith('-----BEGIN')) return value
  if (value.length <= 12) return `${value.slice(0, 4)}…`
  return `${value.slice(0, 6)}…${value.slice(-4)}`
}

/** Parse a JavaScript Source Map v3 JSON document into individual source files. */
export function parseSourceMap(jsonText: string, meta: { requestId: string; url: string; host: string }): ParsedSourceMap | null {
  try {
    const parsed = JSON.parse(jsonText) as { version?: number; sources?: unknown; sourcesContent?: unknown }
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.sources)) return null
    const contents = Array.isArray(parsed.sourcesContent) ? parsed.sourcesContent : []
    const files: SourceMapFile[] = []
    for (let i = 0; i < parsed.sources.length && files.length < 200; i++) {
      const p = parsed.sources[i]
      if (typeof p !== 'string' || !p) continue
      const c = typeof contents[i] === 'string' ? contents[i] : ''
      files.push({ path: p, content: c })
    }
    return files.length ? { ...meta, files } : null
  } catch {
    return null
  }
}

const MAX_HTML_SCAN = 1_500_000

/** Extract inline `<script>` contents from an HTML document linearly (immune to ReDoS). */
function extractInlineScripts(html: string): string {
  const capped = html.length > MAX_HTML_SCAN ? html.slice(0, MAX_HTML_SCAN) : html
  const lower = capped.toLowerCase()
  const chunks: string[] = []
  let pos = 0
  while (pos < lower.length) {
    const start = lower.indexOf('<script', pos)
    if (start === -1) break
    const afterName = start + 7
    const boundary = lower[afterName]
    if (boundary && boundary !== '>' && boundary !== '/' && !/\s/.test(boundary)) {
      pos = afterName
      continue
    }
    const openEnd = lower.indexOf('>', afterName)
    if (openEnd === -1) break
    if (capped[openEnd - 1] === '/') {
      pos = openEnd + 1
      continue
    }
    let closeStart = -1
    let closeEnd = -1
    let search = openEnd + 1
    while (search < lower.length) {
      const cIdx = lower.indexOf('</script', search)
      if (cIdx === -1) break
      const cBoundary = lower[cIdx + 8]
      if (!cBoundary || cBoundary === '>' || /\s/.test(cBoundary)) {
        const gt = lower.indexOf('>', cIdx + 8)
        if (gt !== -1) {
          closeStart = cIdx
          closeEnd = gt + 1
          break
        }
      }
      search = cIdx + 8
    }
    if (closeStart === -1) break
    const inner = capped.slice(openEnd + 1, closeStart)
    if (inner.trim()) chunks.push(inner)
    pos = closeEnd
  }
  return chunks.join('\n;\n')
}

function isJsCandidate(r: NetworkRequest): 'js' | 'html' | 'map' | null {
  if (!r.response || r.response.status >= 400) return null
  const mime = (r.response.mimeType || '').toLowerCase()
  const path = r.path.toLowerCase()
  if (path.endsWith('.map')) return 'map'
  if (r.resourceType === 'Script' || /javascript|ecmascript/.test(mime) || path.endsWith('.js') || path.endsWith('.mjs')) return 'js'
  if (r.resourceType === 'Document' || mime.includes('text/html')) return 'html'
  return null
}

/** Scan a single JavaScript/source string for endpoints, SPA routes, GraphQL operations, buckets, and secrets. */
export function scanJsSource(
  source: string,
  meta: { requestId: string; sourceUrl: string; host: string; inScope: boolean },
  dedupe: Set<string>,
  out: JsFinding[]
): void {
  const capped = source.length > 1_500_000 ? source.slice(0, 1_500_000) : source
  const add = (kind: JsFindingKind, value: string, label?: string, snippet?: string) => {
    const clean = value.trim()
    if (!clean) return
    const key = `${kind}|${meta.host}|${clean}`
    if (dedupe.has(key)) return
    dedupe.add(key)
    out.push({ id: key, kind, value: clean, label, requestId: meta.requestId, sourceUrl: meta.sourceUrl, host: meta.host, inScope: meta.inScope, snippet })
  }

  for (const m of capped.matchAll(API_PATH_RE)) {
    const val = m[1]
    if (val && !SKIP_PATHS.test(val)) add('endpoint', val, undefined, snippetAt(capped, m.index ?? 0, val.length))
  }
  for (const m of capped.matchAll(FULL_API_URL_RE)) {
    const val = m[1]
    if (val && !NOISE_HOSTS.test(val) && !SKIP_PATHS.test(val)) add('endpoint', val, 'URL', snippetAt(capped, m.index ?? 0, val.length))
  }
  for (const m of capped.matchAll(ROUTE_RE)) {
    const val = m[1]
    if (val && !SKIP_PATHS.test(val)) add('route', val, 'SPA route', snippetAt(capped, m.index ?? 0, val.length))
  }
  for (const m of capped.matchAll(GQL_OP_RE)) {
    add('graphql', m[2], m[1], snippetAt(capped, m.index ?? 0, m[0].length))
  }
  for (const bp of BUCKET_PATTERNS) {
    for (const m of capped.matchAll(bp.re)) {
      add('bucket', m[0], bp.label, snippetAt(capped, m.index ?? 0, m[0].length))
    }
  }
  for (const sp of SECRET_PATTERNS) {
    for (const m of capped.matchAll(sp.re)) {
      const raw = m[1] ?? m[0]
      add('secret', maskSecret(raw), sp.label, snippetAt(capped, m.index ?? 0, raw.length).replace(raw, maskSecret(raw)))
    }
  }
}

function fastContentHash(text: string): string {
  const len = text.length
  let h = 2166136261 ^ len
  const step = Math.max(1, Math.floor(len / 512))
  for (let i = 0; i < len; i += step) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 1677619)
  }
  return `${len}:${(h >>> 0).toString(16)}`
}

/**
 * Passively analyze all cached JS bundles, inline scripts, and `.map` source maps in captured traffic.
 */
export function runJsRecon(requests: NetworkRequest[], bodyOf: (id: string) => string | undefined): JsReconReport {
  const dedupe = new Set<string>()
  const seenBundles = new Set<string>()
  const findings: JsFinding[] = []
  const sourceMaps: ParsedSourceMap[] = []
  let scannedScripts = 0

  for (const r of requests) {
    const kind = isJsCandidate(r)
    if (!kind) continue
    const body = bodyOf(r.id)
    if (!body) continue
    const bundleKey = `${kind}|${r.host.toLowerCase()}|${fastContentHash(body)}`
    if (seenBundles.has(bundleKey)) continue
    seenBundles.add(bundleKey)

    if (kind === 'map') {
      const sm = parseSourceMap(body, { requestId: r.id, url: r.url, host: r.host })
      if (sm) {
        sourceMaps.push(sm)
        scannedScripts++
        for (const f of sm.files) {
          if (f.content) scanJsSource(f.content, { requestId: r.id, sourceUrl: f.path, host: r.host, inScope: r.inScope }, dedupe, findings)
        }
      }
      continue
    }

    const code = kind === 'html' ? extractInlineScripts(body) : body
    if (!code.trim()) continue
    scannedScripts++
    scanJsSource(code, { requestId: r.id, sourceUrl: r.url, host: r.host, inScope: r.inScope }, dedupe, findings)
  }

  const order: Record<JsFindingKind, number> = { secret: 0, bucket: 1, endpoint: 2, graphql: 3, route: 4 }
  findings.sort((a, b) => Number(b.inScope) - Number(a.inScope) || order[a.kind] - order[b.kind] || a.value.localeCompare(b.value))
  return { scannedScripts, findings, sourceMaps }
}
