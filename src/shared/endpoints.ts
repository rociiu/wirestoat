import type { NetworkRequest } from './types'
import { parseQueryString } from './http'

/**
 * Endpoints: the application's API inferred from observed traffic.
 * Requests are folded into one endpoint per method + path template
 * (`/api/orders/1001` → `/api/orders/:id`), or per GraphQL operation.
 */

export type EndpointKind = 'rest' | 'graphql' | 'websocket'

export interface IdentityAccess {
  count: number
  /** Distinct statuses this identity got, ascending (0 = no response). */
  statuses: number[]
}

export interface Endpoint {
  /** Stable key: `${method} ${host}${template}` or `GQL ${host}${path} ${operation}`. */
  key: string
  kind: EndpointKind
  host: string
  method: string
  template: string
  /** Grouping label, e.g. "orders" for /api/v1/orders/:id. */
  resource: string
  /** GraphQL operation name and type. */
  operation?: string
  operationType?: 'query' | 'mutation' | 'subscription'
  count: number
  statuses: Record<number, number>
  mimeTypes: string[]
  queryParams: string[]
  firstSeen: number
  lastSeen: number
  inScope: boolean
  /** Newest first. */
  requestIds: string[]
  identities: Record<string, IdentityAccess>
}

const API_TYPES = new Set(['XHR', 'Fetch', 'EventSource', 'WebSocket'])
const ASSET_TYPES = new Set(['Script', 'Stylesheet', 'Image', 'Font', 'Media', 'TextTrack', 'Manifest'])
const API_MIME = /json|xml|graphql|protobuf|grpc|x-www-form-urlencoded|event-stream|msgpack|cbor/i
const STATIC_MIME = /html|javascript|ecmascript|css|image\/|font\/|audio\/|video\//i

/** Requests that are part of the application's API, not page assets. */
export function isApiRequest(r: NetworkRequest): boolean {
  if (r.resourceType === 'Preflight' || r.method === 'OPTIONS') return false
  if (API_TYPES.has(r.resourceType)) return true
  if (ASSET_TYPES.has(r.resourceType)) return false
  const mime = r.response?.mimeType ?? ''
  if (r.resourceType === 'Document') return r.method !== 'GET' && !STATIC_MIME.test(mime)
  return API_MIME.test(mime) && !STATIC_MIME.test(mime)
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Path segments that identify one record rather than a resource. */
export function isIdSegment(seg: string): boolean {
  if (!seg) return false
  if (/^\d+$/.test(seg)) return true
  if (UUID.test(seg)) return true
  if (/^[0-9a-f]{16,}$/i.test(seg)) return true
  // Avoid collapsing readable kebab-case words with small version/protocol numbers (e.g. oauth2-tokens, v2-enterprise, sha256-digest).
  if (/^[a-z]{1,20}\d{0,3}(?:-[a-z]{1,20}\d{0,3})+$/i.test(seg)) return false
  // Opaque tokens: long, mixing letters and digits, no word separators.
  if (seg.length >= 12 && /\d/.test(seg) && /[a-z]/i.test(seg) && /^[\w-]+$/.test(seg)) return true
  return false
}

export function pathTemplate(path: string): string {
  const clean = path.split('?')[0] || '/'
  return clean
    .split('/')
    .map((seg) => (isIdSegment(decodeSafe(seg)) ? ':id' : seg))
    .join('/')
}

function decodeSafe(s: string): string {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

const PREFIX = /^(api|apis|rest|v\d+(\.\d+)?|public|internal|private|services?)$/i

/** First meaningful segment: /api/v2/orders/:id → "orders". */
export function resourceOf(template: string): string {
  const segs = template.split('/').filter(Boolean)
  const seg = segs.find((s) => !PREFIX.test(s) && s !== ':id')
  return seg ?? (segs.length ? segs[0] : '/')
}

export interface GraphqlOperation {
  name: string
  type: 'query' | 'mutation' | 'subscription'
}

/** Operation name/type from a GraphQL request body (JSON, or a batch array: first entry). */
export function graphqlOperation(body: string | undefined): GraphqlOperation | null {
  if (!body) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(body)
  } catch {
    return null
  }
  const op = (Array.isArray(parsed) ? parsed[0] : parsed) as { query?: unknown; operationName?: unknown } | undefined
  if (!op || typeof op !== 'object' || typeof op.query !== 'string') return null
  // Strip leading GraphQL `#` comment lines before parsing the operation header.
  const stripped = op.query.replace(/^(?:\s*#[^\n]*(?:\n|$))*\s*/, '')
  const m = stripped.match(/^(query|mutation|subscription)\b\s*([A-Za-z_]\w*)?/)
  // A JSON body with a free-text `query` field (search APIs) is not GraphQL.
  if (!m && !stripped.startsWith('{')) return null
  const type = (m?.[1] as GraphqlOperation['type'] | undefined) ?? 'query'
  const name = typeof op.operationName === 'string' && op.operationName ? op.operationName : (m?.[2] ?? '(anonymous)')
  return { name, type }
}

/** GraphQL over GET puts the query in the URL. */
function graphqlFromQuery(query: string): GraphqlOperation | null {
  const params = new Map(parseQueryString(query))
  const q = params.get('query')
  if (!q) return null
  return graphqlOperation(JSON.stringify({ query: q, operationName: params.get('operationName') }))
}

export function buildEndpoints(requests: NetworkRequest[]): Endpoint[] {
  const byKey = new Map<string, Endpoint>()
  // Oldest first, so requestIds can be unshifted newest-first cheaply at the end.
  const sorted = [...requests].sort((a, b) => a.timestamp - b.timestamp)
  for (const r of sorted) {
    if (!isApiRequest(r)) continue
    const gql =
      r.resourceType === 'WebSocket' ? null : (graphqlOperation(r.postData) ?? (r.method === 'GET' && /graphql/i.test(r.path) ? graphqlFromQuery(r.query) : null))
    const template = pathTemplate(r.path)
    const kind: EndpointKind = r.resourceType === 'WebSocket' ? 'websocket' : gql ? 'graphql' : 'rest'
    const key = gql ? `GQL ${r.host}${template} ${gql.type} ${gql.name}` : `${r.method} ${r.host}${template}`
    let e = byKey.get(key)
    if (!e) {
      e = {
        key,
        kind,
        host: r.host,
        method: r.method,
        template,
        resource: gql ? 'GraphQL' : kind === 'websocket' ? 'WebSocket' : resourceOf(template),
        ...(gql ? { operation: gql.name, operationType: gql.type } : {}),
        count: 0,
        statuses: {},
        mimeTypes: [],
        queryParams: [],
        firstSeen: r.timestamp,
        lastSeen: r.timestamp,
        inScope: r.inScope,
        requestIds: [],
        identities: {}
      }
      byKey.set(key, e)
    }
    const status = r.response?.status ?? 0
    e.count++
    e.statuses[status] = (e.statuses[status] ?? 0) + 1
    e.lastSeen = Math.max(e.lastSeen, r.timestamp)
    e.firstSeen = Math.min(e.firstSeen, r.timestamp)
    e.inScope ||= r.inScope
    e.requestIds.push(r.id)
    const mime = r.response?.mimeType
    if (mime && !e.mimeTypes.includes(mime)) e.mimeTypes.push(mime)
    if (!gql) for (const [k] of parseQueryString(r.query)) if (k && !e.queryParams.includes(k)) e.queryParams.push(k)
    const id = (e.identities[r.sessionId] ??= { count: 0, statuses: [] })
    id.count++
    if (!id.statuses.includes(status)) id.statuses = [...id.statuses, status].sort((a, b) => a - b)
  }
  for (const e of byKey.values()) e.requestIds.reverse()
  return [...byKey.values()]
}

export interface EndpointGroup {
  host: string
  inScope: boolean
  resources: Array<{ name: string; endpoints: Endpoint[] }>
  count: number
}

const METHOD_ORDER = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']

/** Host → resource → endpoints, sorted for reading (in-scope hosts first). */
export function groupEndpoints(endpoints: Endpoint[]): EndpointGroup[] {
  const hosts = new Map<string, Map<string, Endpoint[]>>()
  for (const e of endpoints) {
    let res = hosts.get(e.host)
    if (!res) hosts.set(e.host, (res = new Map<string, Endpoint[]>()))
    let list = res.get(e.resource)
    if (!list) res.set(e.resource, (list = []))
    list.push(e)
  }
  const methodRank = (m: string) => (METHOD_ORDER.includes(m) ? METHOD_ORDER.indexOf(m) : METHOD_ORDER.length)
  return [...hosts]
    .map(([host, res]): EndpointGroup => {
      const resources = [...res]
        .map(([name, eps]) => ({
          name,
          endpoints: eps.sort((a, b) => a.template.localeCompare(b.template) || (a.operation ?? '').localeCompare(b.operation ?? '') || methodRank(a.method) - methodRank(b.method))
        }))
        .sort((a, b) => a.name.localeCompare(b.name))
      const all = resources.flatMap((r) => r.endpoints)
      return { host, resources, inScope: all.some((e) => e.inScope), count: all.reduce((n, e) => n + e.count, 0) }
    })
    .sort((a, b) => Number(b.inScope) - Number(a.inScope) || b.count - a.count)
}
