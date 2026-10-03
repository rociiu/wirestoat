import { describe, expect, it } from 'vitest'
import { filterRequests, matchStatus, parseQuery, tokenize } from '@shared/filter'
import { makeRequest } from './helpers'

const reqs = [
  makeRequest({ url: 'https://api.example.com/users', method: 'GET', status: 200, resourceType: 'Fetch' }),
  makeRequest({ url: 'https://api.example.com/users', method: 'POST', status: 403, resourceType: 'XHR', headers: [['Authorization', 'Bearer abc']] }),
  makeRequest({ url: 'https://www.example.com/', method: 'GET', status: 200, resourceType: 'Document' }),
  makeRequest({ url: 'https://cdn.other.net/app.js', method: 'GET', status: 304, resourceType: 'Script' }),
  makeRequest({ url: 'https://cdn.other.net/logo.png', method: 'GET', status: 500, resourceType: 'Image', inScope: true })
]
const f = (query: string, quick: 'all' | 'xhr' | 'doc' | 'js' | 'css' | 'img' | 'ws' = 'all', onlyInScope = false) =>
  filterRequests(reqs, { query, quick, onlyInScope })

describe('query parsing', () => {
  it('tokenizes quotes', () => {
    expect(tokenize('path:"/a b" foo')).toEqual(['path:/a b', 'foo'])
  })
  it('separates clauses and terms', () => {
    const q = parseQuery('method:POST -status:200 login')
    expect(q.clauses).toHaveLength(2)
    expect(q.clauses[1].negate).toBe(true)
    expect(q.terms).toEqual([{ text: 'login', negate: false }])
  })
})

describe('filtering', () => {
  it('matches method and status', () => {
    expect(f('method:POST')).toHaveLength(1)
    expect(f('status:403')).toHaveLength(1)
    expect(f('status:4xx')).toHaveLength(1)
    expect(f('status:>=400')).toHaveLength(2)
  })
  it('matches host and type aliases', () => {
    expect(f('host:api.example.com')).toHaveLength(2)
    expect(f('host:*.other.net')).toHaveLength(2)
    expect(f('type:xhr')).toHaveLength(2)
  })
  it('composes clauses with AND, same field with OR', () => {
    expect(f('method:POST host:api.example.com')).toHaveLength(1)
    expect(f('method:POST method:GET')).toHaveLength(5)
    expect(f('type:xhr -method:POST')).toHaveLength(1)
  })
  it('searches url and headers', () => {
    expect(f('bearer')).toHaveLength(1)
    expect(f('logo')).toHaveLength(1)
    expect(f('-example')).toHaveLength(2)
  })
  it('applies quick filters and scope', () => {
    expect(f('', 'xhr')).toHaveLength(2)
    expect(f('', 'js')).toHaveLength(1)
    expect(f('', 'all', true)).toHaveLength(1)
    expect(f('status:5xx', 'img')).toHaveLength(1)
  })
  it('matchStatus handles ranges', () => {
    expect(matchStatus(250, '200-299')).toBe(true)
    expect(matchStatus(undefined, 'pending')).toBe(true)
  })
  it('filters by identity name', () => {
    const a = makeRequest({ sessionId: 's1' })
    const b = makeRequest({ sessionId: 's2' })
    const names = { s1: 'Alice', s2: 'Bob' }
    expect(filterRequests([a, b], { query: 'identity:bob', quick: 'all', onlyInScope: false, identities: names })).toEqual([b])
    expect(filterRequests([a, b], { query: '-identity:bob', quick: 'all', onlyInScope: false, identities: names })).toEqual([a])
  })
})

describe('quick filters', () => {
  it('filters by status class and API', async () => {
    const { matchesQuick } = await import('../src/shared/filter')
    const { makeRequest } = await import('./helpers')
    const ok = makeRequest({ url: 'https://a.test/api/users/1', status: 200 })
    const nf = makeRequest({ url: 'https://a.test/x', status: 404 })
    expect(matchesQuick(ok, '2xx')).toBe(true)
    expect(matchesQuick(nf, '2xx')).toBe(false)
    expect(matchesQuick(nf, '4xx')).toBe(true)
  })
})
