import { describe, expect, it } from 'vitest'
import { resolveRequest, sanitizeEnv, varsInRequest } from '../src/shared/env'

const env = [
  { name: 'base_url', value: 'https://api.test', enabled: true },
  { name: 'token', value: 'abc', enabled: true },
  { name: 'off', value: 'x', enabled: false }
]

describe('environment variables', () => {
  it('substitutes in url, headers and body', () => {
    const r = resolveRequest({ method: 'POST', url: '{{base_url}}/u/{{ token }}', headers: [['Authorization', 'Bearer {{token}}']], body: '{"t":"{{token}}"}' }, env)
    expect(r).toEqual({ method: 'POST', url: 'https://api.test/u/abc', headers: [['Authorization', 'Bearer abc']], body: '{"t":"abc"}' })
  })

  it('refuses undefined or disabled variables', () => {
    expect(() => resolveRequest({ method: 'GET', url: '{{nope}}/{{off}}', headers: [], body: '' }, env)).toThrow(/\{\{nope\}\}, \{\{off\}\}/)
  })

  it('lists used variables and sanitizes input', () => {
    expect(varsInRequest({ method: 'GET', url: '{{a}}/{{b}}', headers: [['X', '{{a}}']], body: '' })).toEqual(['a', 'b'])
    expect(sanitizeEnv([{ name: ' ok ', value: '1' }, { name: 'bad name', value: '2' }, 3])).toEqual([{ name: 'ok', value: '1', enabled: true }])
  })
})
