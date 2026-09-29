import type { Header, NetworkRequest } from '@shared/types'
import { protocolLabel } from './requests'

/** Text form of a captured request/response, shared by the inspector and "Copy Request". */
export function requestHead(req: NetworkRequest): string {
  const start = `${req.method} ${req.path}${req.query ? `?${req.query}` : ''} ${protocolLabel(req.response?.protocol)}`
  const hasHost = req.headers.some(([k]) => k.toLowerCase() === 'host')
  const headers: Header[] = hasHost ? req.headers : [['Host', req.host], ...req.headers]
  return [start, ...headers.map(([k, v]) => `${k}: ${v}`)].join('\n')
}

export function requestText(req: NetworkRequest, body: string | null | undefined): string {
  return `${requestHead(req)}\n\n${body ?? ''}`
}

export function responseHead(req: NetworkRequest): string {
  const r = req.response
  if (!r) return ''
  return [`${protocolLabel(r.protocol)} ${r.status}${r.statusText ? ` ${r.statusText}` : ''}`, ...r.headers.map(([k, v]) => `${k}: ${v}`)].join('\n')
}
