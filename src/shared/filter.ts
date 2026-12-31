import { isApiRequest } from './endpoints'
import type { NetworkRequest, ResourceType } from './types'
import { globMatchLinear } from './scope'

export type QuickFilter = 'all' | 'xhr' | 'api' | 'doc' | 'js' | 'css' | 'img' | 'ws' | '2xx' | '3xx' | '4xx' | '5xx' | 'tagged' | 'proxy'

/** Type chips, status-class chips, then progressive meta chips (rendered as groups). */
export const QUICK_FILTERS: Array<{ id: QuickFilter; label: string; group: 'type' | 'status' | 'meta' }> = [
  { id: 'all', label: 'All', group: 'type' },
  { id: 'xhr', label: 'XHR', group: 'type' },
  { id: 'api', label: 'API', group: 'type' },
  { id: 'doc', label: 'Doc', group: 'type' },
  { id: 'js', label: 'JS', group: 'type' },
  { id: 'css', label: 'CSS', group: 'type' },
  { id: 'img', label: 'Img', group: 'type' },
  { id: 'ws', label: 'WS', group: 'type' },
  { id: '2xx', label: '2xx', group: 'status' },
  { id: '3xx', label: '3xx', group: 'status' },
  { id: '4xx', label: '4xx', group: 'status' },
  { id: '5xx', label: '5xx', group: 'status' },
  { id: 'tagged', label: 'Tagged', group: 'meta' },
  { id: 'proxy', label: 'Proxy', group: 'meta' }
]

const TYPE_GROUPS: Record<'xhr' | 'doc' | 'js' | 'css' | 'img' | 'ws', ResourceType[]> = {
  xhr: ['XHR', 'Fetch'],
  doc: ['Document'],
  js: ['Script'],
  css: ['Stylesheet'],
  img: ['Image'],
  ws: ['WebSocket']
}

const TYPE_ALIASES: Record<string, ResourceType[]> = {
  xhr: ['XHR', 'Fetch'],
  fetch: ['XHR', 'Fetch'],
  document: ['Document'],
  doc: ['Document'],
  html: ['Document'],
  js: ['Script'],
  script: ['Script'],
  css: ['Stylesheet'],
  stylesheet: ['Stylesheet'],
  img: ['Image'],
  image: ['Image'],
  ws: ['WebSocket'],
  websocket: ['WebSocket'],
  font: ['Font'],
  media: ['Media'],
  other: ['Other', 'Ping', 'Manifest', 'Prefetch', 'TextTrack', 'EventSource', 'SignedExchange', 'CSPViolationReport'],
  preflight: ['Preflight']
}

export type FilterField =
  | 'method'
  | 'status'
  | 'host'
  | 'type'
  | 'path'
  | 'mime'
  | 'header'
  | 'body'
  | 'scope'
  | 'identity'
  | 'color'
  | 'note'
  | 'source'
  | 'has'
const FIELDS = new Set<string>(['method', 'status', 'host', 'type', 'path', 'mime', 'header', 'body', 'scope', 'identity', 'color', 'note', 'source', 'has'])

export interface FieldClause {
  field: FilterField
  value: string
  negate: boolean
}

export interface ParsedQuery {
  clauses: FieldClause[]
  terms: Array<{ text: string; negate: boolean }>
}

/** Split on whitespace, keeping "quoted strings" (also after `field:`) together. */
export function tokenize(input: string): string[] {
  const tokens: string[] = []
  let cur = ''
  let quoted = false
  for (const ch of input) {
    if (ch === '"') {
      quoted = !quoted
      continue
    }
    if (!quoted && /\s/.test(ch)) {
      if (cur) tokens.push(cur)
      cur = ''
      continue
    }
    cur += ch
  }
  if (cur) tokens.push(cur)
  return tokens
}

export function parseQuery(input: string): ParsedQuery {
  const parsed: ParsedQuery = { clauses: [], terms: [] }
  for (let token of tokenize(input)) {
    let negate = false
    if (token.startsWith('-') && token.length > 1) {
      negate = true
      token = token.slice(1)
    }
    const i = token.indexOf(':')
    if (i > 0 && FIELDS.has(token.slice(0, i).toLowerCase()) && token.length > i + 1) {
      parsed.clauses.push({ field: token.slice(0, i).toLowerCase() as FilterField, value: token.slice(i + 1), negate })
    } else {
      parsed.terms.push({ text: token.toLowerCase(), negate })
    }
  }
  return parsed
}

export function matchStatus(status: number | undefined, expr: string): boolean {
  if (status === undefined) return expr === '0' || expr.toLowerCase() === 'pending'
  const e = expr.trim().toLowerCase()
  let m = e.match(/^([1-5])xx$/)
  if (m) return Math.floor(status / 100) === Number(m[1])
  m = e.match(/^(>=|<=|>|<)(\d+)$/)
  if (m) {
    const n = Number(m[2])
    return m[1] === '>=' ? status >= n : m[1] === '<=' ? status <= n : m[1] === '>' ? status > n : status < n
  }
  m = e.match(/^(\d+)-(\d+)$/)
  if (m) return status >= Number(m[1]) && status <= Number(m[2])
  return String(status) === e
}

function globMatch(pattern: string, text: string): boolean {
  if (!pattern.includes('*')) return text.includes(pattern)
  return globMatchLinear(pattern, text, false)
}

/** Identity names by session id, so `identity:alice` can match. */
export type IdentityNames = Record<string, string>

interface CompiledClause {
  field: FilterField
  v: string
  headerName?: string
  headerVal?: string
  types?: Set<string>
}

interface CompiledQuery {
  negated: CompiledClause[]
  positiveGroups: CompiledClause[][]
  terms: ParsedQuery['terms']
}

function compileClause(c: FieldClause): CompiledClause {
  const v = c.value.toLowerCase()
  const out: CompiledClause = { field: c.field, v }
  if (c.field === 'header') {
    const eq = v.indexOf('=')
    out.headerName = eq === -1 ? v : v.slice(0, eq)
    out.headerVal = eq === -1 ? undefined : v.slice(eq + 1)
  } else if (c.field === 'type') {
    const list = TYPE_ALIASES[v] ?? [v as ResourceType]
    out.types = new Set(list.map((t) => t.toLowerCase()))
  }
  return out
}

const compiledCache = new WeakMap<ParsedQuery, CompiledQuery>()

function compileQuery(q: ParsedQuery): CompiledQuery {
  const cached = compiledCache.get(q)
  if (cached) return cached
  const negated: CompiledClause[] = []
  const byField = new Map<FilterField, CompiledClause[]>()
  for (const c of q.clauses) {
    const compiled = compileClause(c)
    if (c.negate) {
      negated.push(compiled)
    } else {
      let group = byField.get(c.field)
      if (!group) byField.set(c.field, (group = []))
      group.push(compiled)
    }
  }
  const out: CompiledQuery = { negated, positiveGroups: [...byField.values()], terms: q.terms }
  compiledCache.set(q, out)
  return out
}

function compiledClauseMatches(req: NetworkRequest, c: CompiledClause, identities: IdentityNames): boolean {
  const v = c.v
  switch (c.field) {
    case 'method':
      return req.method.toLowerCase() === v
    case 'status':
      return matchStatus(req.response?.status, v)
    case 'host':
      return globMatch(v, req.host.toLowerCase())
    case 'path':
      return req.path.toLowerCase().includes(v)
    case 'mime':
      return (req.response?.mimeType ?? '').toLowerCase().includes(v)
    case 'type':
      return c.types!.has(req.resourceType.toLowerCase())
    case 'scope':
      return v === 'in' ? req.inScope : v === 'out' ? !req.inScope : true
    case 'identity':
      return (identities[req.sessionId] ?? '').toLowerCase().includes(v)
    case 'header': {
      const name = c.headerName!
      const val = c.headerVal
      for (const [k, x] of req.headers) {
        if (k.toLowerCase() === name && (val === undefined || x.toLowerCase().includes(val))) return true
      }
      if (req.response) {
        for (const [k, x] of req.response.headers) {
          if (k.toLowerCase() === name && (val === undefined || x.toLowerCase().includes(val))) return true
        }
      }
      return false
    }
    case 'body':
      return (req.postData ?? '').toLowerCase().includes(v)
    case 'color':
      return v === 'any' ? !!req.tagColor : (req.tagColor ?? '') === v
    case 'note':
      return (req.note ?? '').toLowerCase().includes(v)
    case 'source':
      return (req.source ?? 'browser').toLowerCase() === v
    case 'has':
      if (v === 'note') return !!req.note?.trim()
      if (v === 'color' || v === 'tag') return !!req.tagColor
      if (v === 'body' || v === 'post') return req.hasPostData || !!req.postData
      if (v === 'error' || v === 'fail') return !!req.failed
      return false
  }
}

const haystackCache = new WeakMap<NetworkRequest, string>()

function haystack(req: NetworkRequest): string {
  let h = haystackCache.get(req)
  if (h === undefined) {
    const lines = [req.url, req.method]
    if (req.note) lines.push(req.note)
    for (const [k, v] of req.headers) lines.push(`${k}: ${v}`)
    if (req.postData) lines.push(req.postData.length > 262_144 ? req.postData.slice(0, 262_144) : req.postData)
    if (req.response) for (const [k, v] of req.response.headers) lines.push(`${k}: ${v}`)
    h = lines.join('\n').toLowerCase()
    haystackCache.set(req, h)
  }
  return h
}

export function matchesQuick(req: NetworkRequest, quick: QuickFilter): boolean {
  if (quick === 'all') return true
  if (quick === 'api') return isApiRequest(req)
  if (quick === 'tagged') return !!req.tagColor || !!req.note?.trim()
  if (quick === 'proxy') return req.source === 'proxy'
  const m = quick.match(/^([2-5])xx$/)
  if (m) return !!req.response && Math.floor(req.response.status / 100) === Number(m[1])
  return TYPE_GROUPS[quick as keyof typeof TYPE_GROUPS].includes(req.resourceType)
}

function matchesCompiled(req: NetworkRequest, cq: CompiledQuery, identities: IdentityNames): boolean {
  for (const c of cq.negated) {
    if (compiledClauseMatches(req, c, identities)) return false
  }
  for (const group of cq.positiveGroups) {
    if (!group.some((c) => compiledClauseMatches(req, c, identities))) return false
  }
  if (cq.terms.length) {
    const h = haystack(req)
    for (const t of cq.terms) if (h.includes(t.text) === t.negate) return false
  }
  return true
}

/**
 * Filters compose with AND across fields; multiple positive clauses on the
 * same field are OR-ed (`method:GET method:POST`); negated clauses all apply.
 */
export function matchesQuery(req: NetworkRequest, q: ParsedQuery, identities: IdentityNames = {}): boolean {
  return matchesCompiled(req, compileQuery(q), identities)
}

export interface FilterState {
  query: string
  quick: QuickFilter
  onlyInScope: boolean
  identities?: IdentityNames
}

export function filterRequests(reqs: NetworkRequest[], state: FilterState): NetworkRequest[] {
  const cq = compileQuery(parseQuery(state.query))
  const identities = state.identities ?? {}
  return reqs.filter(
    (r) => (!state.onlyInScope || r.inScope) && matchesQuick(r, state.quick) && matchesCompiled(r, cq, identities)
  )
}
