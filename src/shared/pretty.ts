export type Language = 'json' | 'xml' | 'javascript' | 'css' | 'graphql' | 'plain'

/** Re-indent JSON without re-parsing values, so big integers and key order survive. */
export function prettyJson(text: string, indent = 2, maxLength = Infinity): string {
  let out = ''
  let depth = 0
  let inString = false
  let escaped = false
  const pad = (n: number) => {
    if (out.length + n * indent > maxLength) throw new RangeError('Formatted JSON is too large to display.')
    return ' '.repeat(n * indent)
  }
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (inString) {
      out += ch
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
  }
  if (out.length > maxLength) throw new RangeError('Formatted JSON is too large to display.')
  return out
}

const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr'])

/** Very small XML/HTML re-indenter. Leaves <script>/<style>/<pre> contents alone. */
export function prettyXml(text: string, indent = 2): string {
  const tokens = text.replace(/>\s+</g, '><').match(/<!--[\s\S]*?-->|<![^>]*>|<\?[\s\S]*?\?>|<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<pre[\s\S]*?<\/pre>|<[^>]+>|[^<]+/gi)
  if (!tokens) return text
  let depth = 0
  const lines: string[] = []
  for (const tok of tokens) {
    const t = tok.trim()
    if (!t) continue
    if (/^<\//.test(t)) {
      depth = Math.max(0, depth - 1)
      lines.push(' '.repeat(depth * indent) + t)
    } else if (/^<(script|style|pre)\b/i.test(t) || /^<!/.test(t) || /^<\?/.test(t) || /\/>$/.test(t) || !/^</.test(t)) {
      lines.push(' '.repeat(depth * indent) + t)
    } else {
      const name = (t.match(/^<([A-Za-z0-9:_-]+)/)?.[1] ?? '').toLowerCase()
      lines.push(' '.repeat(depth * indent) + t)
      if (!VOID_TAGS.has(name)) depth++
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

/** If the body is a GraphQL-over-HTTP JSON payload, return its parts. */
export function extractGraphql(body: string): { query: string; variables?: string; operationName?: string } | null {
  try {
    const j = JSON.parse(body)
    const one = Array.isArray(j) ? j[0] : j
    if (one && typeof one.query === 'string' && /\b(query|mutation|subscription|fragment)\b|^\s*\{/.test(one.query)) {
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
