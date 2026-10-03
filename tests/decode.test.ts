import { describe, expect, it } from 'vitest'
import { decodings, isDecodable, tryBase64, tryHex, tryUrl } from '../src/shared/decode'

describe('decode', () => {
  it('decodes base64, url and hex, and rejects non-matches', () => {
    expect(tryBase64('aGVsbG8=')).toBe('hello')
    expect(tryBase64('hello')).toBeNull()
    expect(tryUrl('a%20b%2Fc')).toBe('a b/c')
    expect(tryUrl('plain')).toBeNull()
    expect(tryHex('68656c6c6f')).toBe('hello')
    expect(tryHex('zz')).toBeNull()
  })

  it('offers JWT first and lists applicable decodings', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJhIjoxfQ.sig'
    expect(decodings(jwt)[0].kind).toBe('jwt')
    expect(decodings('a%20b').map((d) => d.kind)).toEqual(['url'])
    expect(decodings('plainword')).toEqual([])
  })

  it('isDecodable ignores long or multi-line selections', () => {
    expect(isDecodable('aGVsbG8=')).toBe(true)
    expect(isDecodable('just text')).toBe(false)
    expect(isDecodable('aGVsbG8=\naGVsbG8=')).toBe(false)
  })
})
