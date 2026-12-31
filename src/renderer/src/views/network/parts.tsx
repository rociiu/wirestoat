import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { detectLanguage, extractGraphql, prettify, type Language } from '@shared/pretty'
import { parseQueryString } from '@shared/http'
import { formatHexDump, sandboxHtmlPreview } from '@shared/multipart'
import { findTextMatches } from '@/lib/highlight'
import { formatBodyText } from '@/components/request/bodyFormat'
import { StructuredView } from '@/components/StructuredView'
import { CodeView } from '@/components/CodeView'
import { copyText } from '@/lib/clipboard'
import { Icon } from '@/components/Icon'

export function HeadBlock({ text }: { text: string }) {
  const lines = text.split('\n')
  return (
    <pre className="head-block selectable">
      {lines.map((line, i) => {
        if (i === 0) return <div key={i} className="start-line">{line}</div>
        const idx = line.indexOf(':')
        if (idx < 0) return <div key={i}>{line}</div>
        return (
          <div key={i}>
            <span className="hn">{line.slice(0, idx)}</span>
            <span className="hs">: </span>
            <span className="hv">{line.slice(idx + 2)}</span>
          </div>
        )
      })}
    </pre>
  )
}

export function Toggle({ value, onChange, options }: { value: string; onChange: (v: string) => void; options: Array<{ id: string; label: string }> }) {
  return (
    <div className="seg">
      {options.map((o) => (
        <button key={o.id} className={value === o.id ? 'on' : ''} onClick={() => onChange(o.id)}>
          {o.label}
        </button>
      ))}
    </div>
  )
}

type BodyViewMode = 'pretty' | 'raw' | 'hex' | 'render'

/** Body viewer with Pretty/Raw/Hex/Render toggles, in-pane Find (⌘F), syntax highlighting and GraphQL extraction. */
export function BodyView({
  text,
  mime,
  pretty,
  onPretty,
  label,
  bodyBase64
}: {
  text: string
  mime?: string
  pretty: boolean
  onPretty: (v: boolean) => void
  label?: ReactNode
  bodyBase64?: string
}) {
  const lang: Language = useMemo(() => detectLanguage(mime, text), [mime, text])
  const isForm = /x-www-form-urlencoded/i.test(mime ?? '')
  const isHtml = /text\/html|application\/xhtml/i.test(mime ?? '') || /^\s*<(?:!doctype\s+html|html\b)/i.test(text)
  const [extraMode, setExtraMode] = useState<'hex' | 'render' | null>(null)
  const mode: BodyViewMode = extraMode === 'render' && !isHtml ? (pretty ? 'pretty' : 'raw') : (extraMode ?? (pretty ? 'pretty' : 'raw'))

  const xml = useMemo(() => {
    if (mode !== 'pretty' || lang !== 'xml' || isHtml || isForm) return null
    try {
      return formatBodyText(text, 'xml')
    } catch {
      // Incomplete captures and unsupported XML remain readable as source.
      return null
    }
  }, [mode, lang, isHtml, isForm, text])

  const shown = useMemo(() => {
    if (mode === 'hex') {
      const hexRes = bodyBase64 ? formatHexDump(bodyBase64, { base64: true }) : formatHexDump(text)
      return hexRes.truncated ? `${hexRes.dump}\n\n… truncated at 64 KiB (${hexRes.totalBytes.toLocaleString()} bytes total)` : hexRes.dump
    }
    if (!pretty || mode === 'raw') return text
    if (isForm) return parseQueryString(text).map(([k, v]) => `${k}: ${v}`).join('\n')
    if (lang === 'xml' && !isHtml) return xml ?? text
    return prettify(text, lang)
  }, [text, bodyBase64, pretty, mode, lang, isForm, isHtml, xml])
  const gql = useMemo(() => (mode === 'pretty' && lang === 'json' ? extractGraphql(text) : null), [mode, lang, text])
  const previewDoc = useMemo(() => (mode === 'render' && isHtml ? sandboxHtmlPreview(text) : ''), [mode, isHtml, text])

  const [findOpen, setFindOpen] = useState(false)
  const [findQuery, setFindQuery] = useState('')
  const [debouncedFindQuery, setDebouncedFindQuery] = useState('')
  const [findRegex, setFindRegex] = useState(false)
  const [findCase, setFindCase] = useState(false)
  const [activeMatch, setActiveMatch] = useState(0)
  const findInputRef = useRef<HTMLInputElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!findOpen || !findQuery) {
      setDebouncedFindQuery('')
      return
    }
    if (shown.length <= 50_000) {
      setDebouncedFindQuery(findQuery)
      return
    }
    const timer = window.setTimeout(() => setDebouncedFindQuery(findQuery), 120)
    return () => window.clearTimeout(timer)
  }, [findOpen, findQuery, shown.length])

  const matchRes = useMemo(
    () => (findOpen && debouncedFindQuery && mode !== 'render' ? findTextMatches(shown, debouncedFindQuery, { regex: findRegex, caseSensitive: findCase }) : { ranges: [] }),
    [findOpen, debouncedFindQuery, findRegex, findCase, shown, mode]
  )
  const totalMatches = matchRes.ranges.length
  const safeIdx = totalMatches ? ((activeMatch % totalMatches) + totalMatches) % totalMatches : 0

  useEffect(() => {
    setActiveMatch(0)
  }, [findQuery, findRegex, findCase, shown])

  const openFind = () => {
    if (mode === 'render') setExtraMode(null)
    setFindOpen(true)
    findInputRef.current?.select()
  }

  useLayoutEffect(() => {
    if (findOpen) findInputRef.current?.select()
  }, [findOpen])

  const openFindRef = useRef(openFind)
  openFindRef.current = openFind
  useEffect(() => {
    const el = rootRef.current
    if (!el) return
    const onOpen = (e: Event) => {
      e.preventDefault()
      openFindRef.current()
    }
    el.addEventListener('wirestoat:open-find', onOpen)
    return () => el.removeEventListener('wirestoat:open-find', onOpen)
  }, [])

  const stepMatch = (delta: number) => {
    if (!totalMatches) return
    setActiveMatch((i) => (((i + delta) % totalMatches) + totalMatches) % totalMatches)
  }

  const modeOptions: Array<{ id: string; label: string }> = [
    { id: 'pretty', label: 'Pretty' },
    { id: 'raw', label: 'Raw' },
    { id: 'hex', label: 'Hex' },
    ...(isHtml ? [{ id: 'render', label: 'Render' }] : [])
  ]

  const onModeChange = (v: string) => {
    if (v === 'hex' || v === 'render') setExtraMode(v)
    else {
      setExtraMode(null)
      onPretty(v === 'pretty')
    }
  }

  return (
    <div
      ref={rootRef}
      className="body-view"
      tabIndex={-1}
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
          e.preventDefault()
          e.stopPropagation()
          openFind()
        }
      }}
    >
      <div className="body-bar">
        <span className="muted">{label ?? 'Body'}</span>
        <span className="lang">{mode === 'hex' ? 'hex' : mode === 'render' ? 'html preview (sandboxed)' : isForm ? 'form' : lang}</span>
        <span className="grow" />
        {mode !== 'render' && (
          <button
            className={`icon-btn sm${findOpen ? ' active' : ''}`}
            title="Find in body (⌘F)"
            aria-label="Find in body"
            onClick={() => (findOpen ? setFindOpen(false) : openFind())}
          >
            <Icon name="search" size={12} />
          </button>
        )}
        <Toggle value={mode} onChange={onModeChange} options={modeOptions} />
        <button className="icon-btn sm" title="Copy body" onClick={() => copyText(mode === 'hex' ? shown : text, mode === 'hex' ? 'Hex dump copied' : 'Body copied')}>
          <Icon name="copy" size={13} />
        </button>
      </div>
      {findOpen && mode !== 'render' && (
        <div className="find-bar">
          <Icon name="search" size={12} />
          <input
            ref={findInputRef}
            className="input xs mono grow"
            value={findQuery}
            placeholder="Find in body…"
            title="Enter for the next match, Shift+Enter for the previous match"
            spellCheck={false}
            onChange={(e) => setFindQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setFindOpen(false)
              else if (e.key === 'Enter') {
                e.preventDefault()
                stepMatch(e.shiftKey ? -1 : 1)
              }
            }}
          />
          <button className={`btn xs${findCase ? ' on' : ' ghost'}`} onClick={() => setFindCase((v) => !v)} title="Match case">
            Aa
          </button>
          <button className={`btn xs${findRegex ? ' on' : ' ghost'}`} onClick={() => setFindRegex((v) => !v)} title="Regular expression">
            .*
          </button>
          <span className="muted small mono find-count">
            {matchRes.error ? 'err' : findQuery ? (totalMatches ? `${safeIdx + 1}/${totalMatches}` : '0') : ''}
          </span>
          <button className="btn xs ghost" disabled={!totalMatches} onClick={() => stepMatch(-1)} title="Previous match">
            ↑
          </button>
          <button className="btn xs ghost" disabled={!totalMatches} onClick={() => stepMatch(1)} title="Next match">
            ↓
          </button>
          <button className="icon-btn sm" onClick={() => setFindOpen(false)} aria-label="Close find">
            <Icon name="close" size={11} />
          </button>
        </div>
      )}
      {text === '' && !bodyBase64 ? (
        <div className="muted pad">(empty body)</div>
      ) : mode === 'render' && isHtml ? (
        <iframe
          className="html-preview-frame"
          sandbox=""
          referrerPolicy="no-referrer"
          title="Sandboxed HTML response preview"
          srcDoc={previewDoc}
        />
      ) : (
        <>
          {mode === 'pretty' && !isForm && (lang === 'json' || xml !== null) ? (
            <StructuredView lang={lang === 'json' ? 'json' : 'xml'} text={shown} matchRanges={matchRes.ranges} activeMatch={safeIdx} />
          ) : (
            <CodeView text={shown} lang={mode === 'hex' || (isForm && pretty) ? 'plain' : lang} matchRanges={findOpen ? matchRes.ranges : undefined} activeMatch={safeIdx} />
          )}
          {gql && (
            <div className="gql">
              <div className="body-bar">
                <span className="muted">GraphQL{gql.operationName ? ` · ${gql.operationName}` : ''}</span>
              </div>
              <CodeView text={gql.query} lang="graphql" />
              {gql.variables && <StructuredView lang="json" text={gql.variables} />}
            </div>
          )}
        </>
      )}
    </div>
  )
}

export function KeyValueTable({ rows, onCopy, empty }: { rows: Array<[string, string]>; onCopy?: (v: string) => void; empty?: string }) {
  if (!rows.length) return <div className="muted pad">{empty ?? 'None'}</div>
  return (
    <table className="kv selectable">
      <tbody>
        {rows.map(([k, v], i) => (
          <tr key={i}>
            <td className="k">{k}</td>
            <td className="v">{v}</td>
            <td className="a">
              <button className="icon-btn sm" title="Copy value" onClick={() => (onCopy ? onCopy(v) : copyText(v, 'Value copied'))}>
                <Icon name="copy" size={12} />
              </button>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}
