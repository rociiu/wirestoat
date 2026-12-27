import type { Header, ReplayRequestSnapshot } from './types'

export interface OpenApiImportedRequest {
  name: string
  request: ReplayRequestSnapshot
}

const HTTP_METHODS = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options'] as const

function sampleFromSchema(schema: unknown, depth = 0): unknown {
  if (!schema || typeof schema !== 'object' || depth > 3) return ''
  const s = schema as Record<string, unknown>
  if (s.example !== undefined) return s.example
  if (Array.isArray(s.enum) && s.enum.length) return s.enum[0]
  if (s.type === 'integer' || s.type === 'number') return 1
  if (s.type === 'boolean') return true
  if (s.type === 'array') return [sampleFromSchema(s.items, depth + 1)]
  if (s.type === 'object' || s.properties) {
    const out: Record<string, unknown> = {}
    const props = (s.properties ?? {}) as Record<string, unknown>
    for (const [k, v] of Object.entries(props).slice(0, 12)) out[k] = sampleFromSchema(v, depth + 1)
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

  // Determine base URL (OpenAPI 3 servers[0].url, or Swagger 2 schemes/host/basePath).
  let baseUrl = 'https://api.example.com'
  if (Array.isArray(doc.servers) && doc.servers[0] && typeof (doc.servers[0] as { url?: unknown }).url === 'string') {
    const u = String((doc.servers[0] as { url: string }).url).trim().replace(/\/+$/, '')
    if (/^https?:\/\//i.test(u)) baseUrl = u
  } else if (typeof doc.host === 'string' && doc.host.trim()) {
    const scheme = Array.isArray(doc.schemes) && doc.schemes.includes('http') && !doc.schemes.includes('https') ? 'http' : 'https'
    const basePath = typeof doc.basePath === 'string' ? doc.basePath.replace(/\/+$/, '') : ''
    baseUrl = `${scheme}://${doc.host.trim()}${basePath}`
  }

  const out: OpenApiImportedRequest[] = []
  for (const [pathKey, pathItem] of Object.entries(paths as Record<string, unknown>)) {
    if (!pathItem || typeof pathItem !== 'object') continue
    for (const method of HTTP_METHODS) {
      const op = (pathItem as Record<string, unknown>)[method]
      if (!op || typeof op !== 'object') continue
      const o = op as Record<string, unknown>
      const params = [
        ...(Array.isArray((pathItem as { parameters?: unknown }).parameters) ? ((pathItem as { parameters: unknown[] }).parameters) : []),
        ...(Array.isArray(o.parameters) ? o.parameters : [])
      ].filter((p): p is Record<string, unknown> => !!p && typeof p === 'object')

      let resolvedPath = pathKey
      const query: string[] = []
      const headers: Header[] = []
      let body = ''

      for (const p of params) {
        const name = typeof p.name === 'string' ? p.name : ''
        const loc = typeof p.in === 'string' ? p.in : ''
        if (!name) continue
        if (loc === 'path') resolvedPath = resolvedPath.replace(`{${name}}`, `{{${name}}}`)
        else if (loc === 'query') query.push(`${encodeURIComponent(name)}=${encodeURIComponent(String(sampleFromSchema(p.schema ?? p) ?? '1'))}`)
        else if (loc === 'header') headers.push([name, String(sampleFromSchema(p.schema ?? p) ?? '')])
        else if (loc === 'body' && p.schema && !body) {
          body = JSON.stringify(sampleFromSchema(p.schema), null, 2)
          headers.push(['Content-Type', 'application/json'])
        }
      }

      // OpenAPI 3 requestBody
      if (!body && o.requestBody && typeof o.requestBody === 'object') {
        const content = (o.requestBody as { content?: Record<string, { schema?: unknown; example?: unknown }> }).content
        const jsonMedia = content?.['application/json'] ?? (content ? Object.values(content)[0] : undefined)
        if (jsonMedia) {
          const sample = jsonMedia.example !== undefined ? jsonMedia.example : sampleFromSchema(jsonMedia.schema)
          body = typeof sample === 'string' ? sample : JSON.stringify(sample, null, 2)
          headers.push(['Content-Type', 'application/json'])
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
