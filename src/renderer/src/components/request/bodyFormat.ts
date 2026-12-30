import { prettyJson } from '@shared/pretty'

export type BodyFormat = 'json' | 'xml'

// Indentation can expand a small, deeply nested document quadratically.
const MAX_PREVIEW_CHARS = 8 * 1024 * 1024

/** Keep the start line, headers and separator verbatim, even during incomplete edits. */
export function splitEditorText(text: string, fullRequest: boolean) {
  if (!fullRequest) return { head: '', body: text }
  const separator = /\r?\n\r?\n/.exec(text)
  const start = separator ? separator.index + separator[0].length : text.length
  return { head: text.slice(0, start), body: text.slice(start) }
}

export const XML_TOKENS = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<(?:[^"'>]|"[^"]*"|'[^']*')*>|[^<]+/g

// Validate with the browser, but indent the original tokens. Serializing the DOM would
// rewrite entities, namespace declarations, quotes, and empty elements.
function indentXml(text: string): string {
  if (/<!DOCTYPE\s/i.test(text)) throw new Error('XML with a DOCTYPE must be edited as raw text.')
  const doc = new DOMParser().parseFromString(text, 'application/xml')
  if (doc.getElementsByTagNameNS('http://www.w3.org/1999/xhtml', 'parsererror').length) {
    throw new Error('Invalid XML. Check the body and try again.')
  }

  const stack: Array<{ start: number; line: number; inline: boolean }> = []
  const lines: string[] = []
  let size = text.length
  for (const match of text.matchAll(XML_TOKENS)) {
    const token = match[0]
    const parent = stack.at(-1)
    if (!token.startsWith('<') || token.startsWith('<![CDATA[')) {
      if (parent && /[^ \t\r\n]/.test(token)) parent.inline = true
      continue
    }
    if (token.startsWith('</')) {
      const open = stack.pop()!
      // Keep text, mixed content, and whitespace-only values exactly as written.
      if (open.inline || lines.length === open.line + 1) {
        lines.length = open.line
        lines.push('  '.repeat(stack.length) + text.slice(open.start, match.index + token.length))
        continue
      }
    }
    size += stack.length * 2 + 1
    if (size > MAX_PREVIEW_CHARS) throw new RangeError('Formatted XML is too large to display.')
    lines.push('  '.repeat(stack.length) + token)
    if (!/^<[!?/]/.test(token) && !token.endsWith('/>')) {
      stack.push({ start: match.index, line: lines.length - 1, inline: /\sxml:space\s*=\s*(['"])preserve\1/.test(token) })
    }
  }
  return lines.join('\n')
}

export function formatBodyText(body: string, format: BodyFormat): string {
  if (body.length > MAX_PREVIEW_CHARS) throw new RangeError('Body is too large to format.')
  if (format === 'xml') return indentXml(body)
  try {
    JSON.parse(body)
  } catch {
    throw new Error('Invalid JSON. Check the body and try again.')
  }
  // Use the original tokens so large numbers and repeated keys survive.
  return prettyJson(body, 2, MAX_PREVIEW_CHARS)
}
