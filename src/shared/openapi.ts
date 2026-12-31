import type { Header, ReplayRequestSnapshot } from './types'

export interface OpenApiImportedRequest {
  name: string
  request: ReplayRequestSnapshot
}

const HTTP_METHODS = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options'] as const
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const MAX_SCHEMA_NODES = 2000
const MAX_ALLOF_ITEMS = 20

function decodePointerSegment(seg: string): string {
  let s = seg
  try {
    s = decodeURIComponent(s)
  } catch {
    /* keep raw percent sequence */
  }
  return s.replace(/~1/g, '/').replace(/~0/g, '~')
}

function resolveRef(doc: Record<string, unknown>, node: unknown, seen = new Set<string>()): unknown {
  if (!node || typeof node !== 'object') return node
  const ref = (node as { $ref?: unknown }).$ref
  if (typeof ref !== 'string' || !ref.startsWith('#/') || seen.has(ref)) return node
  seen.add(ref)
  let cur: unknown = doc
  for (const seg of ref.slice(2).split('/')) {
    const key = decodePointerSegment(seg)
    if (UNSAFE_KEYS.has(key) || !cur || typeof cur !== 'object' || !Object.hasOwn(cur, key)) return node
    cur = (cur as Record<string, unknown>)[key]
  }
  return cur ? resolveRef(doc, cur, seen) : node
}

function safeScalarString(v: unknown, fallback = ''): string {
  if (v === null || v === undefined) return fallback
  if (typeof v === 'string') return v
  if (typeof v === 'number' || typeof v === 'boolean') return String(v)
  try {
    return JSON.stringify(v) ?? fallback
  } catch {
    return fallback
  }
}

function sampleFromSchema(schema: unknown, doc: Record<string, unknown>, depth = 0, budget = { nodes: 0 }): unknown {
  if (!schema || typeof schema !== 'object' || depth > 4 || budget.nodes >= MAX_SCHEMA_NODES) return ''
  budget.nodes++
  const resolved = resolveRef(doc, schema)
  if (!resolved || typeof resolved !== 'object') return ''
  const s = resolved as Record<string, unknown>
  if (s.example !== undefined) return s.example
  if (Array.isArray(s.enum) && s.enum.length) return s.enum[0]
  if (Array.isArray(s.allOf) && s.allOf.length) {
    const merged: Record<string, unknown> = {}
    for (const sub of s.allOf.slice(0, MAX_ALLOF_ITEMS)) {
      if (budget.nodes >= MAX_SCHEMA_NODES) break
      const v = sampleFromSchema(sub, doc, depth + 1, budget)
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
          if (!UNSAFE_KEYS.has(k)) merged[k] = val
        }
      }
    }
    if (Object.keys(merged).length) return merged
  }
  if (Array.isArray(s.oneOf) && s.oneOf.length) return sampleFromSchema(s.oneOf[0], doc, depth + 1, budget)
  if (Array.isArray(s.anyOf) && s.anyOf.length) return sampleFromSchema(s.anyOf[0], doc, depth + 1, budget)
  if (s.type === 'integer' || s.type === 'number') return 1
  if (s.type === 'boolean') return true
  if (s.type === 'array') return [sampleFromSchema(s.items, doc, depth + 1, budget)]
  if (s.type === 'object' || s.properties) {
    const out: Record<string, unknown> = {}
    const props = (s.properties ?? {}) as Record<string, unknown>
    for (const [k, v] of Object.entries(props).slice(0, 12)) {
      if (budget.nodes >= MAX_SCHEMA_NODES) break
      if (!UNSAFE_KEYS.has(k)) out[k] = sampleFromSchema(v, doc, depth + 1, budget)
    }
    return out
  }
  return 'string'
}

/**
 * Parse an OpenAPI 3.x or Swagger 2.0 JSON document into ready-to-run Repeater requests.
 * Caps at 100 operations to avoid flooding the Repeater tab bar.
 */
export function parseOpenApi(raw: unknown): OpenApiImportedRequest[] {
  if (!raw || typeof raw !== 'object') throw new Error('File is not a valid OpenAPI / Swagger JSON object.')
  const doc = raw as Record<string, unknown>
  const paths = doc.paths
  if (!paths || typeof paths !== 'object') throw new Error('OpenAPI document is missing a "paths" object.')

  // Determine base URL (OpenAPI 3 servers[0].url + variables, or Swagger 2 schemes/host/basePath).
  let baseUrl = 'https://api.example.com'
  if (Array.isArray(doc.servers) && doc.servers[0] && typeof (doc.servers[0] as { url?: unknown }).url === 'string') {
    const serverObj = doc.servers[0] as { url: string; variables?: Record<string, { default?: unknown }> }
    let u = String(serverObj.url).trim()
    if (serverObj.variables && typeof serverObj.variables === 'object') {
      for (const [varName, varDef] of Object.entries(serverObj.variables)) {
        if (varDef && typeof varDef === 'object' && varDef.default !== undefined) {
          u = u.replaceAll(`{${varName}}`, safeScalarString(varDef.default))
        }
      }
    }
    u = u.replace(/\/+$/, '')
    if (/^https?:\/\//i.test(u)) baseUrl = u
    else if (u.startsWith('/')) baseUrl = `${baseUrl}${u}`
  } else if (typeof doc.host === 'string' && doc.host.trim()) {
    const scheme = Array.isArray(doc.schemes) && doc.schemes.includes('http') && !doc.schemes.includes('https') ? 'http' : 'https'
    const basePath = typeof doc.basePath === 'string' ? doc.basePath.replace(/\/+$/, '') : ''
    baseUrl = `${scheme}://${doc.host.trim()}${basePath}`
  }

  const out: OpenApiImportedRequest[] = []
  for (const [pathKey, pathItem] of Object.entries(paths as Record<string, unknown>)) {
    const resolvedPathItem = resolveRef(doc, pathItem)
    if (!resolvedPathItem || typeof resolvedPathItem !== 'object') continue
    for (const method of HTTP_METHODS) {
      const op = (resolvedPathItem as Record<string, unknown>)[method]
      if (!op || typeof op !== 'object') continue
      const o = op as Record<string, unknown>
      const rawParams = [
        ...(Array.isArray((resolvedPathItem as { parameters?: unknown }).parameters)
          ? (resolvedPathItem as { parameters: unknown[] }).parameters
          : []),
        ...(Array.isArray(o.parameters) ? o.parameters : [])
      ]
        .map((p) => resolveRef(doc, p))
        .filter((p): p is Record<string, unknown> => !!p && typeof p === 'object')

      // Operation-level parameters override path-level parameters with the same (name, in).
      const dedupedParams = new Map<string, Record<string, unknown>>()
      for (const p of rawParams) {
        const name = typeof p.name === 'string' ? p.name : ''
        const loc = typeof p.in === 'string' ? p.in : ''
        if (!name || !loc) continue
        dedupedParams.set(`${loc}:${name}`, p)
      }

      const opBudget = { nodes: 0 }
      let resolvedPath = pathKey
      const query: string[] = []
      const formData: string[] = []
      const headers: Header[] = []
      let body = ''

      for (const p of dedupedParams.values()) {
        const name = String(p.name)
        const loc = String(p.in)
        if (loc === 'path') resolvedPath = resolvedPath.replaceAll(`{${name}}`, `{{${name}}}`)
        else if (loc === 'query') query.push(`${encodeURIComponent(name)}=${encodeURIComponent(safeScalarString(sampleFromSchema(p.schema ?? p, doc, 0, opBudget), '1'))}`)
        else if (loc === 'header') headers.push([name, safeScalarString(sampleFromSchema(p.schema ?? p, doc, 0, opBudget), '')])
        else if (loc === 'formData') formData.push(`${encodeURIComponent(name)}=${encodeURIComponent(safeScalarString(sampleFromSchema(p.schema ?? p, doc, 0, opBudget), 'string'))}`)
        else if (loc === 'body' && p.schema && !body) {
          body = JSON.stringify(sampleFromSchema(p.schema, doc, 0, opBudget), null, 2)
          headers.push(['Content-Type', 'application/json'])
        }
      }

      if (!body && formData.length) {
        body = formData.join('&')
        headers.push(['Content-Type', 'application/x-www-form-urlencoded'])
      }

      // OpenAPI 3 requestBody
      if (!body && o.requestBody && typeof o.requestBody === 'object') {
        const rb = resolveRef(doc, o.requestBody) as { content?: Record<string, { schema?: unknown; example?: unknown } | null> } | null
        const content = rb?.content
        const entries = content && typeof content === 'object' ? Object.entries(content) : []
        const picked =
          entries.find(([k, v]) => !!v && typeof v === 'object' && k.toLowerCase().includes('application/json')) ??
          entries.find(([, v]) => !!v && typeof v === 'object')
        if (picked && picked[1] && typeof picked[1] === 'object') {
          const [mediaType, mediaObj] = picked
          const sample = mediaObj.example !== undefined ? mediaObj.example : sampleFromSchema(mediaObj.schema, doc, 0, opBudget)
          if (mediaType.toLowerCase().includes('x-www-form-urlencoded') && sample && typeof sample === 'object' && !Array.isArray(sample)) {
            body = Object.entries(sample as Record<string, unknown>)
              .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(safeScalarString(v, ''))}`)
              .join('&')
          } else if (mediaType.toLowerCase().includes('json')) {
            body = JSON.stringify(sample, null, 2)
          } else {
            body = typeof sample === 'string' ? sample : JSON.stringify(sample, null, 2)
          }
          headers.push(['Content-Type', mediaType])
        }
      }

      const fullUrl = `${baseUrl}${resolvedPath.startsWith('/') ? resolvedPath : `/${resolvedPath}`}${query.length ? `?${query.join('&')}` : ''}`
      const title =
        typeof o.summary === 'string' && o.summary.trim()
          ? o.summary.trim().slice(0, 60)
          : typeof o.operationId === 'string' && o.operationId.trim()
            ? o.operationId.trim().slice(0, 60)
            : `${method.toUpperCase()} ${pathKey}`

      out.push({
        name: title,
        request: { method: method.toUpperCase(), url: fullUrl, headers, body }
      })
      if (out.length >= 100) return out
    }
  }
  return out
}
