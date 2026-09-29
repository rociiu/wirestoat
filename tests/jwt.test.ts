import { describe, expect, it } from 'vitest'
import { decodeJwt, findJwt, looksLikeJwt } from '@shared/jwt'

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url')
const token = (payload: unknown, header: unknown = { alg: 'RS256', typ: 'JWT' }) => `${b64(header)}.${b64(payload)}.c2ln`

describe('jwt', () => {
  it('detects JWT-looking values', () => {
    expect(looksLikeJwt(token({ a: 1 }))).toBe(true)
    expect(looksLikeJwt('hello.world.foo')).toBe(false)
    expect(findJwt(`Bearer ${token({ a: 1 })}`)).toBe(token({ a: 1 }))
  })
  it('decodes header, payload and timestamps', () => {
    const now = Date.UTC(2024, 0, 1)
    const d = decodeJwt(token({ sub: '123', exp: now / 1000 + 3600, iat: now / 1000 - 60 }), now)
    expect(d.header).toEqual({ alg: 'RS256', typ: 'JWT' })
    expect((d.payload as { sub: string }).sub).toBe('123')
    expect(d.times.map((t) => t.claim)).toEqual(['iat', 'exp'])
    expect(d.times[1].relative).toBe('in 1 hour')
    expect(d.times[0].relative).toBe('1 minute ago')
    expect(d.signatureBytes).toBe(3)
  })
  it('flags expired tokens and alg none', () => {
    const d = decodeJwt(token({ exp: 1 }, { alg: 'none' }), Date.now())
    expect(d.notes).toContain('Token has expired')
    expect(d.notes.some((n) => n.includes('unsigned'))).toBe(true)
  })
  it('rejects malformed tokens', () => {
    expect(() => decodeJwt('a.b')).toThrow()
    expect(() => decodeJwt('!!.!!.!!')).toThrow()
  })
})
