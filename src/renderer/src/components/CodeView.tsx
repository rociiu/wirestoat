import { memo, useEffect, useMemo, useRef } from 'react'
import type { Language } from '@shared/pretty'
import { highlight, highlightSearchMatches } from '@/lib/highlight'

/** Syntax-highlighted, selectable, read-only text. Content is always treated as untrusted text. */
export const CodeView = memo(function CodeView({
  text,
  lang,
  matchRanges,
  activeMatch = 0
}: {
  text: string
  lang: Language
  matchRanges?: Array<[number, number]>
  activeMatch?: number
}) {
  const preRef = useRef<HTMLPreElement>(null)
  const html = useMemo(
    () => (matchRanges?.length ? highlightSearchMatches(text, matchRanges, activeMatch) : highlight(text, lang)),
    [text, lang, matchRanges, activeMatch]
  )
  useEffect(() => {
    if (!matchRanges?.length) return
    preRef.current?.querySelector<HTMLElement>('[data-find-active="1"]')?.scrollIntoView({ block: 'center', inline: 'nearest' })
  }, [matchRanges, activeMatch])
  return (
    <pre className="code selectable" ref={preRef}>
      <code dangerouslySetInnerHTML={{ __html: html }} />
    </pre>
  )
})
