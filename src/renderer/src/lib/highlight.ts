import hljs from 'highlight.js/lib/core'
import json from 'highlight.js/lib/languages/json'
import xml from 'highlight.js/lib/languages/xml'
import javascript from 'highlight.js/lib/languages/javascript'
import css from 'highlight.js/lib/languages/css'
import graphql from 'highlight.js/lib/languages/graphql'
import type { Language } from '@shared/pretty'

hljs.registerLanguage('json', json)
hljs.registerLanguage('xml', xml)
hljs.registerLanguage('javascript', javascript)
hljs.registerLanguage('css', css)
hljs.registerLanguage('graphql', graphql)

/** Beyond this size highlighting is skipped: it costs more than it is worth. */
const MAX_HIGHLIGHT = 300_000

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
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
