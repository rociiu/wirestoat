import type { Header, ReplayRequestSnapshot } from './types'
import { headersFromObject } from './http'
import { matchStatus } from './filter'
import { compileSafeRegex } from './safeRegex'

/** Stage(s) at which Intercept should hold traffic. */
export type InterceptStage = 'request' | 'response' | 'both'

/** Granular conditional breakpoint rules controlling which requests/responses pause in Intercept. */
export interface InterceptFilter {
  /** HTTP methods to pause (e.g. ['POST', 'PUT']). Empty = all methods. */
  methods: string[]
  /** URL substring or regular expression to match. Empty = all URLs. */
  urlPattern: string
  /** Treat `urlPattern` as a regular expression. */
  urlRegex: boolean
  /** Resource types eligible to pause (e.g. add 'Script' to patch JS on the fly). */
  resourceTypes: string[]
  /** Response-stage status filter expression (`4xx`, `403`, `200-299`, `>=400`). Empty = all statuses. */
  statusFilter: string
}

export const DEFAULT_INTERCEPT_RESOURCE_TYPES = ['Document', 'XHR', 'Fetch', 'Other', 'EventSource', 'Ping'] as const
export const ALL_INTERCEPT_RESOURCE_OPTIONS = ['Document', 'XHR', 'Fetch', 'Script', 'Stylesheet', 'Other', 'EventSource', 'Ping'] as const

export const DEFAULT_INTERCEPT_FILTER: InterceptFilter = {
  methods: [],
  urlPattern: '',
  urlRegex: false,
  resourceTypes: [...DEFAULT_INTERCEPT_RESOURCE_TYPES],
  statusFilter: ''
}

export function sanitizeInterceptFilter(raw: unknown): InterceptFilter {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_INTERCEPT_FILTER, methods: [], resourceTypes: [...DEFAULT_INTERCEPT_RESOURCE_TYPES] }
  }
  const r = raw as Record<string, unknown>
  const methods = Array.isArray(r.methods)
    ? [...new Set(r.methods.filter((m): m is string => typeof m === 'string').map((m) => m.trim().toUpperCase()).filter(Boolean))].slice(0, 12)
    : []
  const resourceTypes = Array.isArray(r.resourceTypes)
    ? [...new Set(r.resourceTypes.filter((t): t is string => typeof t === 'string').map((t) => t.trim()).filter(Boolean))].slice(0, 20)
    : [...DEFAULT_INTERCEPT_RESOURCE_TYPES]
  return {
    methods,
    urlPattern: typeof r.urlPattern === 'string' ? r.urlPattern.slice(0, 400) : '',
    urlRegex: r.urlRegex === true,
    resourceTypes: resourceTypes.length ? resourceTypes : [...DEFAULT_INTERCEPT_RESOURCE_TYPES],
    statusFilter: typeof r.statusFilter === 'string' ? r.statusFilter.trim().slice(0, 40) : ''
  }
}

export function activeInterceptFilterCount(f: InterceptFilter | undefined): number {
  if (!f) return 0
  let n = 0
  if (f.methods.length) n++
  if (f.urlPattern.trim()) n++
  if (f.statusFilter.trim()) n++
  const def = new Set<string>(DEFAULT_INTERCEPT_RESOURCE_TYPES)
  if (f.resourceTypes.length !== def.size || f.resourceTypes.some((t) => !def.has(t))) n++
  return n
}

/** An editable HTTP response snapshot held at the CDP Fetch response stage or used as a mock drop. */
export interface InterceptResponseSnapshot {
  status: number
  statusText: string
  headers: Header[]
  /** Decoded UTF-8 text (or base64 if `base64Encoded` is true). */
  body: string
  base64Encoded?: boolean
}

/** A request or response held by Intercept until the user forwards or drops it. */
export interface InterceptedRequest {
  id: string
  tabId: string
  sessionId: string
  resourceType: string
  /** Whether this item is paused before sending (`request`) or after receiving headers/body (`response`). */
  stage: 'request' | 'response'
  request: ReplayRequestSnapshot
  /** Present when `stage === 'response'`. */
  response?: InterceptResponseSnapshot
  pausedAt: number
}

export interface InterceptState {
  enabled: boolean
  /** Pause only requests to in-scope hosts (when a scope is set). */
  onlyInScope: boolean
  /** Which stage(s) to pause when Intercept is enabled. */
  stage: InterceptStage
  /** Granular conditional breakpoint filters. */
  filter?: InterceptFilter
  queue: InterceptedRequest[]
}

export const DEFAULT_MOCK_RESPONSE: InterceptResponseSnapshot = {
  status: 200,
  statusText: 'OK',
  headers: [['Content-Type', 'application/json']],
  body: '{"ok":true}'
}

/**
 * Resource types worth stopping for by default. Images, fonts, stylesheets and media would flood
 * the queue and are passed straight through unless opted in via InterceptFilter.
 */
const PAUSE_TYPES = new Set<string>(DEFAULT_INTERCEPT_RESOURCE_TYPES)

/** Never hold more than this many requests; later ones pass through so the browser keeps working. */
export const MAX_QUEUE = 200

export function shouldPause(opts: {
  resourceType: string
  url: string
  method?: string
  status?: number
  inScope: boolean
  scoped: boolean
  onlyInScope: boolean
  queued: number
  filter?: InterceptFilter
}): boolean {
  if (opts.queued >= MAX_QUEUE) return false
  if (!/^https?:/i.test(opts.url)) return false
  if (opts.onlyInScope && opts.scoped && !opts.inScope) return false

  const f = opts.filter
  const allowedTypes = f?.resourceTypes?.length ? new Set(f.resourceTypes) : PAUSE_TYPES
  if (!allowedTypes.has(opts.resourceType)) return false

  if (f?.methods?.length && opts.method) {
    if (!f.methods.includes(opts.method.toUpperCase())) return false
  }
  const pat = f?.urlPattern?.trim()
  if (pat) {
    if (f?.urlRegex) {
      const re = compileSafeRegex(pat, 'i')
      if (!re || !re.test(opts.url)) return false
    } else if (!opts.url.toLowerCase().includes(pat.toLowerCase())) {
      return false
    }
  }
  const sf = f?.statusFilter?.trim()
  if (sf && opts.status !== undefined) {
    const normalizedSf = sf
      .replace(/([<>]=?)\s+(\d)/g, '$1$2')
      .replace(/(\d)\s*-\s*(\d)/g, '$1-$2')
    const clauses = normalizedSf.split(/[,\s]+/).filter(Boolean)
    if (clauses.length && !clauses.some((c) => matchStatus(opts.status, c))) return false
  }
  return true
}

/** CDP `Fetch.requestPaused` request headers come as an object; keep them as an ordered list. */
export function headersFromCdp(h: Record<string, string> | undefined): Header[] {
  return headersFromObject(h)
}

/** CDP `Fetch.requestPaused` `responseHeaders` come as an array of `{ name, value }`. */
export function headersFromCdpArray(entries: Array<{ name: string; value: string }> | undefined): Header[] {
  if (!Array.isArray(entries)) return []
  return entries
    .filter((e) => e && typeof e.name === 'string' && typeof e.value === 'string')
    .map((e): Header => [e.name, e.value])
}

/**
 * The `Fetch.continueRequest` overrides for an edited request, or null when nothing changed
 * (so the original goes out untouched, byte for byte).
 */
export function continueOverrides(original: ReplayRequestSnapshot, edited: ReplayRequestSnapshot): Record<string, unknown> | null {
  const out: Record<string, unknown> = {}
  if (edited.url !== original.url) out.url = edited.url
  if (edited.method !== original.method) out.method = edited.method
  if (edited.bodyBase64 !== original.bodyBase64 || edited.body !== original.body) {
    out.postData = edited.bodyBase64 !== undefined ? edited.bodyBase64 : utf8Base64(edited.body)
  }
  const sameHeaders =
    edited.headers.length === original.headers.length && edited.headers.every(([n, v], i) => n === original.headers[i][0] && v === original.headers[i][1])
  if (!sameHeaders || out.postData !== undefined)
    // Chromium recomputes Content-Length and rejects empty names or HTTP/2 ':' pseudo-headers.
    out.headers = edited.headers
      .filter(([n]) => {
        const clean = n.trim()
        return !!clean && !clean.startsWith(':') && clean.toLowerCase() !== 'content-length'
      })
      .map(([name, value]) => ({ name: name.trim(), value }))
  return Object.keys(out).length ? out : null
}

/** Whether an edited response differs from the original captured response. */
export function responseChanged(original: InterceptResponseSnapshot, edited: InterceptResponseSnapshot): boolean {
  if (edited.status !== original.status || edited.statusText !== original.statusText) return true
  if (edited.body !== original.body || !!edited.base64Encoded !== !!original.base64Encoded) return true
  if (edited.headers.length !== original.headers.length) return true
  return edited.headers.some(([n, v], i) => n !== original.headers[i][0] || v !== original.headers[i][1])
}

/**
 * Parameters for CDP `Fetch.fulfillRequest`. Strips `content-length` and `content-encoding`
 * because `Fetch.getResponseBody` returns decoded bytes and Chromium recalculates framing.
 */
export function fulfillParams(res: InterceptResponseSnapshot): {
  responseCode: number
  responsePhrase?: string
  responseHeaders: Array<{ name: string; value: string }>
  body: string
} {
  const code = Number.isFinite(res.status) && res.status >= 100 && res.status <= 599 ? Math.round(res.status) : 200
  const headers = res.headers
    .filter(([n]) => {
      const k = n.trim().toLowerCase()
      return !!k && !k.startsWith(':') && k !== 'content-length' && k !== 'content-encoding' && k !== 'transfer-encoding'
    })
    .map(([name, value]) => ({ name: name.trim(), value }))
  const body = res.base64Encoded ? res.body : utf8Base64(res.body)
  return {
    responseCode: code,
    ...(res.statusText ? { responsePhrase: res.statusText } : {}),
    responseHeaders: headers,
    body
  }
}

/** Format an Intercept response as editable raw HTTP/1.1 text. */
export function formatRawResponse(res: InterceptResponseSnapshot): string {
  const head = [`HTTP/1.1 ${res.status}${res.statusText ? ` ${res.statusText}` : ''}`, ...res.headers.map(([k, v]) => `${k}: ${v}`)].join('\r\n')
  return `${head}\r\n\r\n${res.body}`
}

/** Parse editable raw HTTP response text back into an `InterceptResponseSnapshot`. */
export function parseRawResponse(raw: string, fallback?: InterceptResponseSnapshot): InterceptResponseSnapshot {
  const sep = raw.match(/\r?\n\r?\n/)
  const head = sep && sep.index !== undefined ? raw.slice(0, sep.index) : raw
  const body = sep && sep.index !== undefined ? raw.slice(sep.index + sep[0].length) : ''
  const [first = '', ...rest] = head.split(/\r?\n/)
  const m = first.match(/^(?:HTTP\/[0-9.]+\s+)?(\d{3})(?:\s+(.*))?$/i)
  const status = m ? Number(m[1]) : (fallback?.status ?? 200)
  const statusText = m ? (m[2] ?? '').trim() : (fallback?.statusText ?? 'OK')
  const headers: Header[] = []
  for (const line of rest) {
    const colon = line.indexOf(':')
    if (colon <= 0) continue
    const name = line.slice(0, colon).trim()
    if (name) headers.push([name, line.slice(colon + 1).trim()])
  }
  // Keep base64Encoded only when the body text was left untouched (e.g. header-only edit on binary response).
  const base64Encoded = !!fallback?.base64Encoded && body === fallback.body
  return { status, statusText, headers, body, base64Encoded }
}

export function utf8Base64(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let bin = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(bin)
}
