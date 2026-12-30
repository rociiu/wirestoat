import { describe, expect, it } from 'vitest'
import { detectLanguage, extractGraphql, prettify, prettyJson, prettyXml } from '@shared/pretty'

describe('prettyJson', () => {
  it('stops before deeply nested input expands past the editor preview budget', () => {
    const nested = '['.repeat(3000) + '0' + ']'.repeat(3000)
    expect(() => prettyJson(nested, 2, 8 * 1024 * 1024)).toThrow(RangeError)
    expect(prettyJson('[1]', 2, 7)).toBe('[\n  1\n]')
  })
  it('indents without touching values', () => {
    expect(prettyJson('{"a":1,"b":[1,2],"c":{},"d":"x, y: {z}"}')).toBe(
      '{\n  "a": 1,\n  "b": [\n    1,\n    2\n  ],\n  "c": {},\n  "d": "x, y: {z}"\n}'
    )
  })
  it('preserves big integers and escapes', () => {
    expect(prettyJson('{"id":12345678901234567890,"s":"a\\"b"}')).toContain('12345678901234567890')
    expect(prettyJson('{"s":"a\\"b,c"}')).toContain('"a\\"b,c"')
  })
})

describe('prettyXml', () => {
  it('indents nested tags and handles void elements', () => {
    const out = prettyXml('<div><p>Hi</p><br><img src="a"></div>')
    expect(out.split('\n')).toEqual(['<div>', '  <p>', '    Hi', '  </p>', '  <br>', '  <img src="a">', '</div>'])
  })
})

describe('detection', () => {
  it('uses mime then sniffs', () => {
    expect(detectLanguage('application/json', '')).toBe('json')
    expect(detectLanguage('text/html; charset=utf-8', '')).toBe('xml')
    expect(detectLanguage(undefined, '{"a":1}')).toBe('json')
    expect(detectLanguage('text/plain', 'hello')).toBe('plain')
    expect(prettify('{"a":1}', 'json')).toBe('{\n  "a": 1\n}')
  })
  it('extracts graphql', () => {
    const g = extractGraphql('{"query":"query Me { me { id } }","variables":{"a":1},"operationName":"Me"}')
    expect(g?.operationName).toBe('Me')
    expect(g?.variables).toContain('"a": 1')
    expect(extractGraphql('{"name":"x"}')).toBeNull()
  })
})
