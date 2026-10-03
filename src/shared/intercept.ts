import type { Header, ReplayRequestSnapshot } from './types'
import { headersFromObject } from './http'

/** A request held by Intercept until the user forwards or drops it. */
export interface InterceptedRequest {
  id: string
  tabId: string
  sessionId: string
  resourceType: string
  request: ReplayRequestSnapshot
  pausedAt: number
}

export interface InterceptState {
  enabled: boolean
  /** Pause only requests to in-scope hosts (when a scope is set). */
  onlyInScope: boolean
  queue: InterceptedRequest[]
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

/** CDP `Fetch.requestPaused` headers come as an object; keep them as an ordered list. */
export function headersFromCdp(h: Record<string, string> | undefined): Header[] {
  return headersFromObject(h)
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

function utf8Base64(text: string): string {
  let bin = ''
  for (const b of new TextEncoder().encode(text)) bin += String.fromCharCode(b)
  return btoa(bin)
}
