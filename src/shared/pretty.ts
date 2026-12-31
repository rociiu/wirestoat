export type Language = 'json' | 'xml' | 'javascript' | 'css' | 'graphql' | 'plain'

const DEFAULT_MAX_PRETTY_LENGTH = 2_000_000
const MAX_PRETTY_DEPTH = 128

/** Re-indent JSON without re-parsing values, so big integers and key order survive. */
export function prettyJson(text: string, indent = 2, maxLength = DEFAULT_MAX_PRETTY_LENGTH): string {
  if (text.length > maxLength) throw new RangeError('Formatted JSON is too large to display.')
  let out = ''
  let depth = 0
  let inString = false
  let escaped = false
  const pad = (n: number) => {
    if (n > MAX_PRETTY_DEPTH || out.length + n * indent > maxLength) {
      throw new RangeError('Formatted JSON is too large to display.')
    }
    return ' '.repeat(n * indent)
  }
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (inString) {
      out += ch
      if (out.length > maxLength) throw new RangeError('Formatted JSON is too large to display.')
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    switch (ch) {
      case '"':
        inString = true
        out += ch
        break
      case '{':
      case '[': {
        // keep empty containers compact
        let j = i + 1
        while (j < text.length && /\s/.test(text[j])) j++
        if ((ch === '{' && text[j] === '}') || (ch === '[' && text[j] === ']')) {
          out += ch + text[j]
          i = j
        } else {
          depth++
          out += `${ch}\n${pad(depth)}`
        }
        break
      }
      case '}':
      case ']':
        depth = Math.max(0, depth - 1)
        out += `\n${pad(depth)}${ch}`
        break
      case ',':
        out += `,\n${pad(depth)}`
        break
      case ':':
        out += ': '
        break
      case ' ':
      case '\n':
      case '\r':
      case '\t':
        break
      default:
        out += ch
    }
    if (out.length > maxLength) throw new RangeError('Formatted JSON is too large to display.')
  }
  return out
}

const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr'])
const RAW_CONTENT_TAGS = ['script', 'style', 'pre'] as const

function isTagBoundary(ch: string | undefined): boolean {
  return !ch || ch === '>' || ch === '/' || ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f'
}

/** Linear-time XML/HTML re-indenter. Leaves <script>/<style>/<pre> contents untouched. */
export function prettyXml(text: string, indent = 2, maxLength = DEFAULT_MAX_PRETTY_LENGTH): string {
  if (text.length > maxLength) return text
  const lower = text.toLowerCase()
  const lines: string[] = []
  let depth = 0
  let outLen = 0
  let i = 0

  const pushLine = (line: string, d: number): boolean => {
    const spaces = Math.min(d, MAX_PRETTY_DEPTH) * indent
    outLen += spaces + line.length + 1
    if (outLen > maxLength) return false
    lines.push(' '.repeat(spaces) + line)
    return true
  }

  while (i < text.length) {
    if (text[i] === '<') {
      let tok: string
      let isRawBlock = false

      if (text.startsWith('<!--', i)) {
        const end = text.indexOf('-->', i + 4)
        const next = end === -1 ? text.length : end + 3
        tok = text.slice(i, next)
        i = next
        if (!pushLine(tok, depth)) return text
        continue
      }
      if (text.startsWith('<![CDATA[', i)) {
        const end = text.indexOf(']]>', i + 9)
        const next = end === -1 ? text.length : end + 3
        tok = text.slice(i, next)
        i = next
        if (!pushLine(tok, depth)) return text
        continue
      }
      if (text.startsWith('<?', i)) {
        const end = text.indexOf('?>', i + 2)
        const next = end === -1 ? text.length : end + 2
        tok = text.slice(i, next)
        i = next
        if (!pushLine(tok, depth)) return text
        continue
      }
      if (text.startsWith('<!', i)) {
        const end = text.indexOf('>', i + 2)
        const next = end === -1 ? text.length : end + 1
        tok = text.slice(i, next)
        i = next
        if (!pushLine(tok, depth)) return text
        continue
      }

      // Check <script>, <style>, <pre> with strict tag boundary
      for (const rawTag of RAW_CONTENT_TAGS) {
        if (lower.startsWith(`<${rawTag}`, i) && isTagBoundary(lower[i + 1 + rawTag.length])) {
          const openEnd = text.indexOf('>', i + 1 + rawTag.length)
          if (openEnd === -1) {
            tok = text.slice(i)
            i = text.length
          } else if (text[openEnd - 1] === '/') {
            tok = text.slice(i, openEnd + 1)
            i = openEnd + 1
          } else {
            // Find matching </rawTag...> linearly
            const closePrefix = `</${rawTag}`
            let searchFrom = openEnd + 1
            let closeEnd = -1
            while (searchFrom < text.length) {
              const cIdx = lower.indexOf(closePrefix, searchFrom)
              if (cIdx === -1) break
              const afterName = cIdx + closePrefix.length
              if (isTagBoundary(lower[afterName])) {
                const gt = text.indexOf('>', afterName)
                if (gt !== -1) {
                  closeEnd = gt + 1
                  break
                }
              }
              searchFrom = cIdx + closePrefix.length
            }
            const next = closeEnd === -1 ? text.length : closeEnd
            tok = text.slice(i, next)
            i = next
          }
          isRawBlock = true
          if (!pushLine(tok, depth)) return text
          break
        }
      }
      if (isRawBlock) continue

      const gt = text.indexOf('>', i + 1)
      const next = gt === -1 ? text.length : gt + 1
      tok = text.slice(i, next).trim()
      i = next
      if (!tok) continue

      if (tok.startsWith('</')) {
        depth = Math.max(0, depth - 1)
        if (!pushLine(tok, depth)) return text
      } else if (tok.endsWith('/>')) {
        if (!pushLine(tok, depth)) return text
      } else {
        const name = (tok.match(/^<([A-Za-z0-9:_-]+)/)?.[1] ?? '').toLowerCase()
        if (!pushLine(tok, depth)) return text
        if (name && !VOID_TAGS.has(name)) depth++
      }
    } else {
      const nextLt = text.indexOf('<', i)
      const next = nextLt === -1 ? text.length : nextLt
      const t = text.slice(i, next).trim()
      i = next
      if (t && !pushLine(t, depth)) return text
    }
  }
  return lines.join('\n')
}

export function detectLanguage(mime: string | undefined, body: string): Language {
  const m = (mime ?? '').toLowerCase()
  if (/graphql/.test(m)) return 'graphql'
  if (/json/.test(m)) return 'json'
  if (/html|xml|svg/.test(m)) return 'xml'
  if (/javascript|ecmascript/.test(m)) return 'javascript'
  if (/css/.test(m)) return 'css'
  const head = body.trimStart().slice(0, 1)
  if (head === '{' || head === '[') {
    try {
      JSON.parse(body)
      return 'json'
    } catch {
      /* not JSON */
    }
  }
  if (head === '<') return 'xml'
  return 'plain'
}

export function prettify(body: string, lang: Language): string {
  try {
    if (lang === 'json') return prettyJson(body)
    if (lang === 'xml') return prettyXml(body)
  } catch {
    /* fall through */
  }
  return body
}

const GQL_DOC_START = /^(?:\s*(?:#[^\n]*\n)*)*\s*(?:(?:query|mutation|subscription|fragment)\b|\{)/

/** If the body is a GraphQL-over-HTTP JSON payload, return its parts. */
export function extractGraphql(body: string): { query: string; variables?: string; operationName?: string } | null {
  try {
    const j = JSON.parse(body)
    const one = Array.isArray(j) ? j[0] : j
    if (one && typeof one.query === 'string' && GQL_DOC_START.test(one.query)) {
      return {
        query: one.query,
        variables: one.variables ? JSON.stringify(one.variables, null, 2) : undefined,
        operationName: typeof one.operationName === 'string' ? one.operationName : undefined
      }
    }
  } catch {
    /* not JSON */
  }
  return null
}
