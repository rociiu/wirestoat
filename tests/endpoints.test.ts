import { describe, expect, it } from 'vitest'
import { buildEndpoints, graphqlOperation, groupEndpoints, isApiRequest, isIdSegment, pathTemplate, resourceOf } from '@shared/endpoints'
import { buildSitemap } from '@shared/sitemap'
import { siteOf } from '@shared/sites'
import { runJsRecon } from '@shared/jsRecon'
import { makeRequest } from './helpers'

describe('path templates', () => {
  it('replaces record identifiers only', () => {
    expect(pathTemplate('/api/orders/1001')).toBe('/api/orders/:id')
    expect(pathTemplate('/api/users/3f2b8c1e-9d4a-4b7e-8f00-1234567890ab/avatar')).toBe('/api/users/:id/avatar')
    expect(pathTemplate('/files/5f1e2d3c4b5a69788796a5b4')).toBe('/files/:id')
    expect(pathTemplate('/api/v2/order-items')).toBe('/api/v2/order-items')
    for (const seg of ['v2', 'me', 'user-settings', 'checkout', 'oauth2']) expect(isIdSegment(seg), seg).toBe(false)
    for (const seg of ['42', 'a1b2c3d4e5f6a7b8', 'tok_9Xk2mP4qLz8', '3f2b8c1e-9d4a-4b7e-8f00-1234567890ab']) expect(isIdSegment(seg), seg).toBe(true)
  })
  it('names the resource after API prefixes', () => {
    expect(resourceOf('/api/v1/orders/:id')).toBe('orders')
    expect(resourceOf('/rest/users')).toBe('users')
    expect(resourceOf('/')).toBe('/')
  })
})

describe('API detection', () => {
  it('keeps fetch/XHR and JSON, drops page assets and preflights', () => {
    expect(isApiRequest(makeRequest({ resourceType: 'Fetch' }))).toBe(true)
    expect(isApiRequest(makeRequest({ resourceType: 'Script', status: 200 }))).toBe(false)
    expect(isApiRequest(makeRequest({ resourceType: 'Preflight', method: 'OPTIONS' }))).toBe(false)
    expect(isApiRequest(makeRequest({ resourceType: 'Other', status: 200 }))).toBe(true) // helper responds with JSON
    expect(isApiRequest(makeRequest({ resourceType: 'Document', method: 'GET', status: 200 }))).toBe(false)
  })
})

describe('GraphQL', () => {
  it('reads operation name and type', () => {
    expect(graphqlOperation('{"query":"query GetOrders { orders { id } }"}')).toEqual({ name: 'GetOrders', type: 'query' })
    expect(graphqlOperation('{"query":"mutation { save }","operationName":"Save"}')).toEqual({ name: 'Save', type: 'mutation' })
    expect(graphqlOperation('[{"query":"{ me { id } }"}]')).toEqual({ name: '(anonymous)', type: 'query' })
    expect(graphqlOperation('{"query":"red shoes"}')).toBeNull()
    expect(graphqlOperation('not json')).toBeNull()
  })
})

describe('buildEndpoints', () => {
  it('folds requests into endpoints with identity access', () => {
    const t = 1000
    const reqs = [
      makeRequest({ url: 'https://shop.test/api/orders/1001', status: 200, sessionId: 'alice', timestamp: t, inScope: true }),
      makeRequest({ url: 'https://shop.test/api/orders/2001', status: 200, sessionId: 'bob', timestamp: t + 1, inScope: true }),
      makeRequest({ url: 'https://shop.test/api/orders/1001', status: 403, sessionId: 'bob', timestamp: t + 2, inScope: true }),
      makeRequest({ url: 'https://shop.test/api/orders?page=2', status: 200, sessionId: 'alice', timestamp: t + 3, inScope: true }),
      makeRequest({ url: 'https://shop.test/graphql', method: 'POST', postData: '{"query":"query Me { me { id } }"}', status: 200, timestamp: t + 4 }),
      makeRequest({ url: 'https://shop.test/graphql', method: 'POST', postData: '{"query":"mutation Save { x }"}', status: 200, timestamp: t + 5 }),
      makeRequest({ url: 'https://cdn.test/app.js', resourceType: 'Script', status: 200 })
    ]
    const eps = buildEndpoints(reqs)
    const byId = eps.find((e) => e.template === '/api/orders/:id')!
    expect(byId).toMatchObject({ method: 'GET', resource: 'orders', count: 3, statuses: { 200: 2, 403: 1 }, kind: 'rest' })
    expect(byId.identities).toEqual({ alice: { count: 1, statuses: [200] }, bob: { count: 2, statuses: [200, 403] } })
    expect(byId.requestIds[0]).toBe(reqs[2].id) // newest first
    expect(eps.find((e) => e.template === '/api/orders')!.queryParams).toEqual(['page'])
    expect(eps.filter((e) => e.kind === 'graphql').map((e) => e.operation).sort()).toEqual(['Me', 'Save'])
    expect(eps).toHaveLength(4)

    const groups = groupEndpoints(eps)
    expect(groups[0].host).toBe('shop.test')
    expect(groups[0].resources.map((r) => r.name)).toEqual(['GraphQL', 'orders'])
  })

  it('handles M-16 edge cases: kebab-case version segments, GraphQL comments & op-type keys, wss:// sites, https:80 sitemap, and JS bundle dedup', () => {
    expect(isIdSegment('oauth2-tokens')).toBe(false)
    expect(isIdSegment('v2-enterprise')).toBe(false)
    expect(isIdSegment('sha256-digest')).toBe(false)

    expect(graphqlOperation('{"query":"# lead comment\\nquery Users { users { id } }"}')).toEqual({ name: 'Users', type: 'query' })
    const gqlEps = buildEndpoints([
      makeRequest({ url: 'https://api.test/graphql', method: 'POST', postData: '{"query":"query Item { id }"}', status: 200 }),
      makeRequest({ url: 'https://api.test/graphql', method: 'POST', postData: '{"query":"mutation Item { id }"}', status: 200 })
    ])
    expect(gqlEps).toHaveLength(2)
    expect(gqlEps.map((e) => e.operationType).sort()).toEqual(['mutation', 'query'])

    expect(siteOf('wss://ws.example.com/live')).toBe('ws.example.com')
    expect(siteOf('ws://localhost:8080/live')).toBe('localhost:8080')

    const sm = buildSitemap([makeRequest({ url: 'https://weird.test:80/api/x', host: 'weird.test:80', resourceType: 'Fetch', status: 200 })], [])
    expect(sm[0].host).toBe('weird.test:80')

    const js1 = makeRequest({ id: 'js1', url: 'https://cdn.test/app.js?v=1', host: 'cdn.test', resourceType: 'Script', status: 200 })
    const js2 = makeRequest({ id: 'js2', url: 'https://cdn.test/app.js?v=2', host: 'cdn.test', resourceType: 'Script', status: 200 })
    const report = runJsRecon([js1, js2], () => 'fetch("/api/v1/secret-route")')
    expect(report.scannedScripts).toBe(1)
    expect(report.findings).toHaveLength(1)
  })
})
