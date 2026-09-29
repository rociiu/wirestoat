import { memo, useMemo } from 'react'
import type { Language } from '@shared/pretty'
import { highlight } from '@/lib/highlight'

/** Syntax-highlighted, selectable, read-only text. Content is always treated as untrusted text. */
export const CodeView = memo(function CodeView({ text, lang }: { text: string; lang: Language }) {
  const html = useMemo(() => highlight(text, lang), [text, lang])
  return (
    <pre className="code selectable">
      <code dangerouslySetInnerHTML={{ __html: html }} />
    </pre>
  )
})
