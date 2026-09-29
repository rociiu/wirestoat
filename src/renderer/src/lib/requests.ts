import type { NetworkRequest, ResourceType } from '@shared/types'

export function statusClass(r: NetworkRequest): string {
  if (r.failed) return 's-err'
  const s = r.response?.status
  if (!s) return 's-pending'
  if (s >= 500) return 's-5xx'
  if (s >= 400) return 's-4xx'
  if (s >= 300) return 's-3xx'
  return 's-2xx'
}

export function methodClass(method: string): string {
  const m = method.toUpperCase()
  return ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(m) ? `m-${m.toLowerCase()}` : 'm-other'
}

const TYPE_LABEL: Partial<Record<ResourceType, string>> = {
  Document: 'doc',
  Stylesheet: 'css',
  Image: 'img',
  Media: 'media',
  Font: 'font',
  Script: 'js',
  XHR: 'xhr',
  Fetch: 'fetch',
  WebSocket: 'ws',
  EventSource: 'sse',
  Preflight: 'preflight',
  Manifest: 'manifest',
  Ping: 'ping'
}

export function typeLabel(t: ResourceType): string {
  return TYPE_LABEL[t] ?? t.toLowerCase()
}

export function statusText(r: NetworkRequest): string {
  if (r.failed) return 'ERR'
  if (!r.response) return r.finished ? '—' : '…'
  return String(r.response.status)
}

export function responseSize(r: NetworkRequest): number | undefined {
  return r.response?.size ?? r.response?.bodySize
}

/** `HTTP/2`-style label from CDP protocol ids (`h2`, `http/1.1`, `h3`). */
export function protocolLabel(p: string | undefined): string {
  if (!p) return 'HTTP/1.1'
  if (p === 'h2') return 'HTTP/2'
  if (p === 'h3') return 'HTTP/3'
  if (/^http\/1\.\d$/i.test(p)) return p.toUpperCase()
  return p
}

export function requestLine(r: NetworkRequest): string {
  return `${r.method} ${r.path}${r.query ? `?${r.query}` : ''} ${protocolLabel(r.response?.protocol)}`
}
