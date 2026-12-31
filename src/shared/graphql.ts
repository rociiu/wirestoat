import type { ReplayRequestSnapshot } from './types'
import { getHeader } from './http'

/** Standard GraphQL introspection query to discover schema queries, mutations, and types. */
export const INTROSPECTION_QUERY = `query IntrospectionQuery {
  __schema {
    queryType { name }
    mutationType { name }
    subscriptionType { name }
    types {
      kind
      name
      description
      fields(includeDeprecated: true) {
        name
        description
        args {
          name
          type { ...TypeRef }
        }
        type { ...TypeRef }
      }
      inputFields {
        name
        type { ...TypeRef }
      }
      enumValues(includeDeprecated: true) { name }
    }
  }
}

fragment TypeRef on __Type {
  kind
  name
  ofType {
    kind
    name
    ofType {
      kind
      name
      ofType {
        kind
        name
        ofType {
          kind
          name
          ofType {
            kind
            name
            ofType {
              kind
              name
            }
          }
        }
      }
    }
  }
}`

export interface GqlTypeRef {
  kind: string
  name: string | null
  ofType?: GqlTypeRef | null
}

export interface GqlArg {
  name: string
  type: GqlTypeRef
}

export interface GqlField {
  name: string
  description?: string | null
  args: GqlArg[]
  type: GqlTypeRef
}

export interface GqlType {
  kind: string
  name: string
  description?: string | null
  fields?: GqlField[] | null
  inputFields?: GqlArg[] | null
  enumValues?: Array<{ name: string }> | null
}

export interface GraphqlSchemaSummary {
  url: string
  queryTypeName: string | null
  mutationTypeName: string | null
  subscriptionTypeName: string | null
  queries: GqlField[]
  mutations: GqlField[]
  types: GqlType[]
}

/** Format a nested GraphQL TypeRef into SDL syntax (e.g. `[ID!]!`). */
export function formatTypeRef(ref: GqlTypeRef | null | undefined, depth = 0): string {
  if (!ref || depth > 16) return 'String'
  if (ref.kind === 'NON_NULL') return `${formatTypeRef(ref.ofType, depth + 1)}!`
  if (ref.kind === 'LIST') return `[${formatTypeRef(ref.ofType, depth + 1)}]`
  return ref.name ?? 'String'
}

function unwrapTypeName(ref: GqlTypeRef | null | undefined): string | null {
  let cur = ref
  let depth = 0
  while (cur && depth++ < 16) {
    if (cur.name) return cur.name
    cur = cur.ofType
  }
  return null
}

/** Parse a standard GraphQL introspection response (`{ data: { __schema: ... } }` or `{ __schema: ... }`). */
export function parseIntrospection(raw: unknown, url = ''): GraphqlSchemaSummary {
  const root = raw as { data?: { __schema?: unknown }; __schema?: unknown; errors?: Array<{ message?: string }> }
  const schema = (root?.data?.__schema ?? root?.__schema) as
    | {
        queryType?: { name?: string } | null
        mutationType?: { name?: string } | null
        subscriptionType?: { name?: string } | null
        types?: GqlType[]
      }
    | undefined
  if (!schema || !Array.isArray(schema.types)) {
    const msg = root?.errors?.[0]?.message
    throw new Error(msg ? `Introspection error: ${msg}` : 'Response does not contain a GraphQL __schema (introspection may be disabled).')
  }
  const userTypes = schema.types.filter((t) => t && typeof t.name === 'string' && !t.name.startsWith('__'))
  const queryTypeName = schema.queryType?.name ?? null
  const mutationTypeName = schema.mutationType?.name ?? null
  const subscriptionTypeName = schema.subscriptionType?.name ?? null
  const queries = (queryTypeName ? userTypes.find((t) => t.name === queryTypeName)?.fields : null) ?? []
  const mutations = (mutationTypeName ? userTypes.find((t) => t.name === mutationTypeName)?.fields : null) ?? []
  return { url, queryTypeName, mutationTypeName, subscriptionTypeName, queries, mutations, types: userTypes }
}

function sampleValueForType(ref: GqlTypeRef | null | undefined, typesByName: Map<string, GqlType>, depth = 0, seen = new Set<string>()): unknown {
  if (!ref || depth > 6) return ''
  if (ref.kind === 'NON_NULL' && ref.ofType) return sampleValueForType(ref.ofType, typesByName, depth + 1, seen)
  if (ref.kind === 'LIST' && ref.ofType) return [sampleValueForType(ref.ofType, typesByName, depth + 1, seen)]
  const name = ref.name ?? 'String'
  if (name === 'Int') return 1
  if (name === 'Float') return 1.0
  if (name === 'Boolean') return true
  if (name === 'ID') return '1'
  if (name === 'String') return 'example'
  const t = typesByName.get(name)
  if (!t || depth > 3 || seen.has(name)) return ''
  if (t.kind === 'ENUM') return t.enumValues?.[0]?.name ?? 'VALUE'
  if (t.kind === 'INPUT_OBJECT' && Array.isArray(t.inputFields)) {
    const nextSeen = new Set(seen)
    nextSeen.add(name)
    const obj: Record<string, unknown> = {}
    for (const f of t.inputFields.slice(0, 8)) {
      if (f && typeof f.name === 'string') obj[f.name] = sampleValueForType(f.type, typesByName, depth + 1, nextSeen)
    }
    return obj
  }
  return ''
}

function selectionSet(ref: GqlTypeRef | null | undefined, typesByName: Map<string, GqlType>, depth = 0, seen = new Set<string>()): string {
  const name = unwrapTypeName(ref)
  if (!name) return ''
  const t = typesByName.get(name)
  if (!t) return ''
  const indent = '  '.repeat(depth + 2)
  const close = '  '.repeat(depth + 1)
  if (t.kind === 'UNION' || (t.kind === 'INTERFACE' && !t.fields?.length)) {
    return ` {\n${indent}__typename\n${close}}`
  }
  if (!t.fields?.length) return ''
  if (depth > 2 || seen.has(name)) {
    return ` {\n${indent}__typename\n${close}}`
  }
  const nextSeen = new Set(seen)
  nextSeen.add(name)
  const scalars = t.fields.filter((f) => {
    const inner = unwrapTypeName(f.type)
    const target = inner ? typesByName.get(inner) : undefined
    return !target || target.kind === 'SCALAR' || target.kind === 'ENUM'
  })
  const picked = (scalars.length ? scalars : t.fields).slice(0, 6)
  const lines = picked.map((f) => {
    const sub = selectionSet(f.type, typesByName, depth + 1, nextSeen)
    return `${indent}${f.name}${sub}`
  })
  return ` {\n${lines.join('\n')}\n${close}}`
}

/** Generate a ready-to-run GraphQL query or mutation and sample JSON variables from a parsed schema. */
export function buildSampleOperation(
  schema: GraphqlSchemaSummary,
  kind: 'query' | 'mutation',
  fieldName: string
): { query: string; variables: string; operationName: string } {
  const list = kind === 'mutation' ? schema.mutations : schema.queries
  const field = list.find((f) => f.name === fieldName)
  if (!field) throw new Error(`Field "${fieldName}" not found on ${kind} type`)
  const byName = new Map(schema.types.map((t) => [t.name, t]))
  const opName = `${field.name[0]?.toUpperCase() ?? 'O'}${field.name.slice(1)}`
  const args = field.args ?? []
  const varDefs = args.length ? `(${args.map((a) => `$${a.name}: ${formatTypeRef(a.type)}`).join(', ')})` : ''
  const argPass = args.length ? `(${args.map((a) => `${a.name}: $${a.name}`).join(', ')})` : ''
  const sel = selectionSet(field.type, byName)
  const query = `${kind} ${opName}${varDefs} {\n  ${field.name}${argPass}${sel}\n}`
  const varsObj: Record<string, unknown> = {}
  for (const a of args) varsObj[a.name] = sampleValueForType(a.type, byName)
  return { query, variables: JSON.stringify(varsObj, null, 2), operationName: opName }
}

function firstGraphqlObject(parsed: unknown): { query?: unknown; variables?: unknown; operationName?: unknown } | null {
  if (!parsed || typeof parsed !== 'object') return null
  if (Array.isArray(parsed)) {
    const first = parsed.find((x) => x && typeof x === 'object' && typeof (x as { query?: unknown }).query === 'string')
    return (first as { query?: unknown; variables?: unknown; operationName?: unknown } | undefined) ?? null
  }
  return parsed as { query?: unknown; variables?: unknown; operationName?: unknown }
}

/** True when a Repeater request appears to be a GraphQL JSON request (so the contextual GraphQL tab is shown). */
export function isGraphqlRequest(req: Pick<ReplayRequestSnapshot, 'url' | 'headers' | 'body'>): boolean {
  if (/graphql/i.test(req.url)) return true
  const ct = getHeader(req.headers, 'content-type') ?? ''
  if (ct.includes('application/graphql')) return true
  const trimmed = req.body.trim()
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const p = firstGraphqlObject(JSON.parse(trimmed))
      if (typeof p?.query === 'string' && /^\s*(#[^\n]*\n\s*)*(query|mutation|subscription|\{)/.test(p.query)) return true
    } catch {
      /* not json */
    }
  }
  return false
}

export function parseGraphqlBody(body: string): { query: string; variables: string; operationName: string } {
  try {
    const p = firstGraphqlObject(JSON.parse(body))
    if (!p) return { query: body, variables: '{}', operationName: '' }
    return {
      query: typeof p.query === 'string' ? p.query : '',
      variables: p.variables && typeof p.variables === 'object' ? JSON.stringify(p.variables, null, 2) : typeof p.variables === 'string' ? p.variables : '{}',
      operationName: typeof p.operationName === 'string' ? p.operationName : ''
    }
  } catch {
    return { query: body, variables: '{}', operationName: '' }
  }
}

export function formatGraphqlBody(query: string, variablesText: string, operationName?: string): { body: string; variablesError?: string } {
  let variables: unknown = undefined
  const trimmed = variablesText.trim()
  if (trimmed && trimmed !== '{}') {
    try {
      variables = JSON.parse(trimmed)
    } catch (e) {
      return {
        body: JSON.stringify({ query, ...(operationName ? { operationName } : {}) }),
        variablesError: e instanceof Error ? e.message : 'Invalid JSON in variables'
      }
    }
  }
  const payload: Record<string, unknown> = { query }
  if (operationName?.trim()) payload.operationName = operationName.trim()
  if (variables !== undefined) payload.variables = variables
  return { body: JSON.stringify(payload, null, 2) }
}
