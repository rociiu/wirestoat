import type { NetworkRequest } from '@shared/types'
import { splitUrl } from '@shared/url'

let seq = 0

export function makeRequest(over: Partial<NetworkRequest> & { url?: string; status?: number } = {}): NetworkRequest {
  const url = over.url ?? 'https://example.com/api/me'
  const parts = splitUrl(url)
  const { status, ...rest } = over
  return {
    id: `r${++seq}`,
    cdpId: `c${seq}`,
    tabId: 't1',
    sessionId: 's1',
    method: 'GET',
    url,
    scheme: parts.scheme,
    host: parts.host,
    path: parts.path,
    query: parts.query,
    headers: [],
    hasPostData: false,
    resourceType: 'XHR',
    initiator: { type: 'script' },
    timestamp: Date.now(),
    finished: true,
    inScope: false,
    response: status
      ? { status, statusText: '', protocol: 'h2', headers: [], mimeType: 'application/json', fromCache: false }
      : undefined,
    ...rest
  }
}
