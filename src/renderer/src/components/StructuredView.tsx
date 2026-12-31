import { Fragment, memo, useMemo, useState } from 'react'
import { XML_TOKENS } from './request/bodyFormat'
import { escapeHtml, highlight, MAX_HIGHLIGHT } from '@/lib/highlight'
import { CodeView } from './CodeView'
import { Icon } from './Icon'

type Branch = { end: number; count: number; label: string; inline?: boolean }

const MAX_STRUCTURED_CHARS = 250_000
const MAX_STRUCTURED_LINES = 5_000
const MAX_STRUCTURED_BRANCHES = 1_500

// Pretty JSON has one entry per line. Index the original spelling to preserve
// duplicate keys, escape sequences and numbers outside JS's safe integer range.
function indexJson(text: string) {
  if (!text.includes('\n') || text.length > MAX_STRUCTURED_CHARS) return null
  try {
    JSON.parse(text)
  } catch {
    return null
  }
  const lines = text.split('\n')
  if (lines.length > MAX_STRUCTURED_LINES) return null
  const branches = new Map<number, Branch>()
  const stack: Branch[] = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trimStart()
    if (line.startsWith('}') || line.startsWith(']')) {
      const branch = stack.pop()
      if (!branch) return null
      branch.end = i
      continue
    }
    const parent = stack.at(-1)
    if (parent) parent.count++
    if (!line.endsWith('{') && !line.endsWith('[')) continue
    if (branches.size >= MAX_STRUCTURED_BRANCHES) return null
    const kind = line.endsWith('[') ? 'array' : 'object'
    const name = line.startsWith('"') ? line.slice(0, -3) : parent ? 'item ' + parent.count : 'root'
    const branch = { end: i, count: 0, label: name + ' ' + kind }
    branches.set(i, branch)
    stack.push(branch)
  }
  if (stack.length || !branches.size) return null
  // JSON tokens never span lines. Keep runs of scalar values in a single DOM node.
  return { lines, branches, html: highlight(text, 'json').split('\n') }
}

/** Fast linear XML token highlighter (avoids thousands of separate hljs.highlight() calls; escapes every character). */
function highlightXmlToken(token: string): string {
  if (!token.startsWith('<')) return escapeHtml(token)
  if (token.startsWith('<!--')) return `<span class="hljs-comment">${escapeHtml(token)}</span>`
  if (token.startsWith('<![CDATA[') || token.startsWith('<!') || token.startsWith('<?')) {
    return `<span class="hljs-meta">${escapeHtml(token)}</span>`
  }
  const m = token.match(/^(<\/?)([A-Za-z0-9:_-]+)([\s\S]*?)(\/?>)$/)
  if (!m) return escapeHtml(token)
  const [, open, tag, attrs, close] = m
  const attrRe = /(\s+)([A-Za-z0-9:_-]+)(\s*=\s*)("[^"]*"|'[^']*'|[^\s>]+)/g
  let coloredAttrs = ''
  let last = 0
  for (const am of attrs.matchAll(attrRe)) {
    const idx = am.index ?? 0
    if (idx > last) coloredAttrs += escapeHtml(attrs.slice(last, idx))
    coloredAttrs += `${escapeHtml(am[1])}<span class="hljs-attr">${escapeHtml(am[2])}</span>${escapeHtml(am[3])}<span class="hljs-string">${escapeHtml(am[4])}</span>`
    last = idx + am[0].length
  }
  if (last < attrs.length) coloredAttrs += escapeHtml(attrs.slice(last))
  return `<span class="hljs-tag">${escapeHtml(open)}<span class="hljs-name">${escapeHtml(tag)}</span>${coloredAttrs}${escapeHtml(close)}</span>`
}

// XML can contain multiline tags and inline children. Only split at complete
// tokens, so delimiters in attributes, comments and CDATA stay literal.
function indexXml(text: string) {
  if (text.length > MAX_STRUCTURED_CHARS) return null
  const lines: string[] = []
  const branches = new Map<number, Branch>()
  const stack: Branch[] = []
  let inline = false
  for (const match of text.matchAll(XML_TOKENS)) {
    const token = match[0]
    const i = lines.length
    if (i >= MAX_STRUCTURED_LINES) return null
    lines.push(token)
    if (token.startsWith('</')) {
      const branch = stack.pop()
      if (!branch) return null
      branch.end = i
    } else if (/^<[^!?/]/.test(token)) {
      const parent = stack.at(-1)
      if (parent) parent.count++
      if (!token.endsWith('/>')) {
        if (branches.size >= MAX_STRUCTURED_BRANCHES) return null
        const label = token.slice(1).split(/[\s>]/, 1)[0]
        const branch = { end: i, count: 0, label, inline }
        stack.push(branch)
        if (!text.startsWith('</', match.index + token.length)) branches.set(i, branch)
      }
    }
    inline = !/\n[ \t]*$/.test(token)
  }
  if (stack.length || !branches.size) return null
  const colorize = text.length <= MAX_HIGHLIGHT
  const html = lines.map((token) => (colorize ? highlightXmlToken(token) : escapeHtml(token)))
  return { lines, branches, html }
}

export const StructuredView = memo(function StructuredView({ text, lang, matchRanges, activeMatch }: {
  lang: 'json' | 'xml'
  text: string
  matchRanges?: Array<[number, number]>
  activeMatch?: number
}) {
  const tree = useMemo(() => lang === 'json' ? indexJson(text) : indexXml(text), [text, lang])
  const [folds, setFolds] = useState<{ tree: typeof tree; closed: Set<number> } | null>(null)
  if (folds && folds.tree !== tree) setFolds(null)
  // Search the complete document, restoring the user's folds when Find closes.
  if (!tree || matchRanges?.length) {
    return <CodeView text={text} lang={lang} matchRanges={matchRanges} activeMatch={activeMatch} />
  }
  const closed = folds?.closed ?? new Set<number>()
  const toggle = (start: number) => {
    const next = new Set(closed)
    if (next.has(start)) next.delete(start)
    else next.add(start)
    setFolds({ tree, closed: next })
  }

  const separator = lang === 'json' ? '\n' : ''
  const rows = []
  for (let i = 0; i < tree.lines.length;) {
    const start = i
    const branch = tree.branches.get(i)
    if (!branch) {
      while (i < tree.lines.length && !tree.branches.has(i)) i++
      rows.push(<span key={start} dangerouslySetInnerHTML={{ __html: tree.html.slice(start, i).join(separator) }} />)
    } else {
      const open = !closed.has(i)
      const line = tree.lines[i]
      const indent = line.length - line.trimStart().length
      const action = (open ? 'Collapse ' : 'Expand ') + branch.label
      rows.push(
        <Fragment key={start}>
          {line.slice(0, indent)}
          <button type="button" className={branch.inline ? 'tree-fold inline' : 'tree-fold'} aria-label={action} aria-expanded={open} title={action} onClick={() => toggle(start)}>
            <Icon name="chevron" size={13} />
          </button>
          <span dangerouslySetInnerHTML={{ __html: tree.html[i].slice(indent) }} />
          {!open && (
            <>
              <span className="tree-count">
                {branch.count ? ` ${branch.count} ${branch.count === 1 ? 'item' : 'items'} ` : '…'}
              </span>
              {tree.lines[branch.end].trimStart()}
            </>
          )}
        </Fragment>
      )
      i = open ? i + 1 : branch.end + 1
    }
    if (separator && i < tree.lines.length) rows.push(separator)
  }
  return <pre className={`code selectable tree-view ${lang}-view`}><code>{rows}</code></pre>
})
