import type { Header, ReplayRequestSnapshot } from './types'
import { headersFromObject } from './http'

/** Stage(s) at which Intercept should hold traffic. */
export type InterceptStage = 'request' | 'response' | 'both'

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
  queue: InterceptedRequest[]
}

export const DEFAULT_MOCK_RESPONSE: InterceptResponseSnapshot = {
  status: 200,
  statusText: 'OK',
  headers: [['Content-Type', 'application/json']],
  body: '{"ok":true}'
}

/**
 * Resource types worth stopping for. Images, fonts, stylesheets and media would flood the queue
 * and are passed straight through.
 */
const PAUSE_TYPES = new Set(['Document', 'XHR', 'Fetch', 'Other', 'EventSource', 'Ping'])

/** Never hold more than this many requests; later ones pass through so the browser keeps working. */
export const MAX_QUEUE = 200

export function shouldPause(opts: { resourceType: string; url: string; inScope: boolean; scoped: boolean; onlyInScope: boolean; queued: number }): boolean {
  if (opts.queued >= MAX_QUEUE) return false
  if (!/^https?:/i.test(opts.url)) return false
  if (!PAUSE_TYPES.has(opts.resourceType)) return false
  if (opts.onlyInScope && opts.scoped && !opts.inScope) return false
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
  if (edited.body !== original.body) out.postData = utf8Base64(edited.body)
  const sameHeaders =
    edited.headers.length === original.headers.length && edited.headers.every(([n, v], i) => n === original.headers[i][0] && v === original.headers[i][1])
  if (!sameHeaders || out.postData !== undefined)
    // Chromium recomputes Content-Length; a stale one would corrupt the request.
    out.headers = edited.headers.filter(([n]) => n.toLowerCase() !== 'content-length').map(([name, value]) => ({ name, value }))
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
      const k = n.toLowerCase()
      return k && k !== 'content-length' && k !== 'content-encoding' && k !== 'transfer-encoding'
    })
    .map(([name, value]) => ({ name, value }))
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
  return { status, statusText, headers, body, base64Encoded: !!fallback?.base64Encoded }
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
