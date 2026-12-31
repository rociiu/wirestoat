import hljs from 'highlight.js/lib/core'
import json from 'highlight.js/lib/languages/json'
import xml from 'highlight.js/lib/languages/xml'
import javascript from 'highlight.js/lib/languages/javascript'
import css from 'highlight.js/lib/languages/css'
import graphql from 'highlight.js/lib/languages/graphql'
import type { Language } from '@shared/pretty'
import { isSafeRegex } from '@shared/safeRegex'

hljs.registerLanguage('json', json)
hljs.registerLanguage('xml', xml)
hljs.registerLanguage('javascript', javascript)
hljs.registerLanguage('css', css)
hljs.registerLanguage('graphql', graphql)

/** Beyond this size highlighting is skipped: it costs more than it is worth. */
export const MAX_HIGHLIGHT = 300_000

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}

export interface FindMatchOptions {
  regex?: boolean
  caseSensitive?: boolean
}

const MAX_FIND_MATCHES = 5000
const MAX_FIND_MS = 150

/** Find non-overlapping [start, end) match ranges in `text` (safe against invalid/ReDoS regex or zero-length loops). */
export function findTextMatches(
  text: string,
  query: string,
  opts?: FindMatchOptions
): { ranges: Array<[number, number]>; error?: string } {
  if (!query) return { ranges: [] }
  const ranges: Array<[number, number]> = []
  if (opts?.regex) {
    if (!isSafeRegex(query)) {
      return { ranges: [], error: 'Regex is too complex or unsafe' }
    }
    let re: RegExp
    try {
      re = new RegExp(query, opts.caseSensitive ? 'g' : 'gi')
    } catch (e) {
      return { ranges: [], error: e instanceof Error ? e.message : 'Invalid regex' }
    }
    const deadline = Date.now() + MAX_FIND_MS
    let m: RegExpExecArray | null
    while ((m = re.exec(text)) !== null && ranges.length < MAX_FIND_MATCHES) {
      if (m[0].length === 0) {
        re.lastIndex++
        continue
      }
      ranges.push([m.index, m.index + m[0].length])
      if ((ranges.length & 31) === 0 && Date.now() > deadline) break
    }
    return { ranges }
  }
  const haystack = opts?.caseSensitive ? text : text.toLowerCase()
  const needle = opts?.caseSensitive ? query : query.toLowerCase()
  let pos = 0
  while (pos <= haystack.length && ranges.length < MAX_FIND_MATCHES) {
    const idx = haystack.indexOf(needle, pos)
    if (idx === -1) break
    ranges.push([idx, idx + needle.length])
    pos = idx + Math.max(1, needle.length)
  }
  return { ranges }
}

/**
 * Escaped HTML with `<mark class="find-hit">` around each range.
 * Every text fragment goes through `escapeHtml`, keeping untrusted content safe.
 */
export function highlightSearchMatches(text: string, ranges: Array<[number, number]>, activeIndex: number): string {
  if (!ranges.length) return escapeHtml(text)
  let out = ''
  let last = 0
  for (let i = 0; i < ranges.length; i++) {
    const [start, end] = ranges[i]
    if (start > last) out += escapeHtml(text.slice(last, start))
    const active = i === activeIndex
    out += `<mark class="find-hit${active ? ' active' : ''}"${active ? ' data-find-active="1"' : ''}>${escapeHtml(text.slice(start, end))}</mark>`
    last = end
  }
  if (last < text.length) out += escapeHtml(text.slice(last))
  return out
}

/**
 * Returns an HTML string safe for dangerouslySetInnerHTML: highlight.js
 * escapes all source text, and the plain fallback is escaped here.
 */
export function highlight(text: string, lang: Language): string {
  if (lang === 'plain' || text.length > MAX_HIGHLIGHT) return escapeHtml(text)
  try {
    return hljs.highlight(text, { language: lang, ignoreIllegals: true }).value
  } catch {
    return escapeHtml(text)
  }
}
