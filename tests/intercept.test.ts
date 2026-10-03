import { describe, expect, it } from 'vitest'
import { continueOverrides, MAX_QUEUE, shouldPause } from '../src/shared/intercept'

const base = { resourceType: 'XHR', url: 'https://api.test/x', inScope: true, scoped: true, onlyInScope: true, queued: 0 }
const req = { method: 'GET', url: 'https://a.test/', headers: [['A', '1']] as [string, string][], body: '' }

describe('intercept', () => {
  it('pauses API and document requests, in scope only', () => {
    expect(shouldPause(base)).toBe(true)
    expect(shouldPause({ ...base, resourceType: 'Image' })).toBe(false)
    expect(shouldPause({ ...base, inScope: false })).toBe(false)
    expect(shouldPause({ ...base, inScope: false, scoped: false })).toBe(true)
    expect(shouldPause({ ...base, url: 'data:,x' })).toBe(false)
    expect(shouldPause({ ...base, queued: MAX_QUEUE })).toBe(false)
  })

  it('sends no overrides for an unchanged request', () => {
    expect(continueOverrides(req, { ...req, headers: [...req.headers] })).toBeNull()
  })

  it('overrides only what changed and drops Content-Length', () => {
    const o = continueOverrides(req, { ...req, method: 'POST', body: 'x=1', headers: [...req.headers, ['Content-Length', '9'] as [string, string]] })
    expect(o).toEqual({ method: 'POST', postData: Buffer.from('x=1').toString('base64'), headers: [{ name: 'A', value: '1' }] })
  })
})
