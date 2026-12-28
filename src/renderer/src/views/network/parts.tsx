import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { detectLanguage, extractGraphql, prettify, type Language } from '@shared/pretty'
import { parseQueryString } from '@shared/http'
import { findTextMatches } from '@/lib/highlight'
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

/** Body viewer with Pretty/Raw toggle, in-pane Find (⌘F), syntax highlighting and GraphQL extraction. */
export function BodyView({ text, mime, pretty, onPretty, label }: { text: string; mime?: string; pretty: boolean; onPretty: (v: boolean) => void; label?: ReactNode }) {
  const lang: Language = useMemo(() => detectLanguage(mime, text), [mime, text])
  const isForm = /x-www-form-urlencoded/i.test(mime ?? '')
  const shown = useMemo(() => {
    if (!pretty) return text
    if (isForm) return parseQueryString(text).map(([k, v]) => `${k}: ${v}`).join('\n')
    return prettify(text, lang)
  }, [text, pretty, lang, isForm])
  const gql = useMemo(() => (pretty && lang === 'json' ? extractGraphql(text) : null), [pretty, lang, text])

  const [findOpen, setFindOpen] = useState(false)
  const [findQuery, setFindQuery] = useState('')
  const [findRegex, setFindRegex] = useState(false)
  const [findCase, setFindCase] = useState(false)
  const [activeMatch, setActiveMatch] = useState(0)
  const findInputRef = useRef<HTMLInputElement>(null)

  const matchRes = useMemo(
    () => (findOpen && findQuery ? findTextMatches(shown, findQuery, { regex: findRegex, caseSensitive: findCase }) : { ranges: [] }),
    [findOpen, findQuery, findRegex, findCase, shown]
  )
  const totalMatches = matchRes.ranges.length
  const safeIdx = totalMatches ? ((activeMatch % totalMatches) + totalMatches) % totalMatches : 0

  useEffect(() => {
    setActiveMatch(0)
  }, [findQuery, findRegex, findCase, shown])

  const openFind = () => {
    setFindOpen(true)
    requestAnimationFrame(() => {
      findInputRef.current?.focus()
      findInputRef.current?.select()
    })
  }

  const stepMatch = (delta: number) => {
    if (!totalMatches) return
    setActiveMatch((i) => (((i + delta) % totalMatches) + totalMatches) % totalMatches)
  }

  return (
    <div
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
        <span className="lang">{isForm ? 'form' : lang}</span>
        <span className="grow" />
        <button
          className={`icon-btn sm${findOpen ? ' active' : ''}`}
          title="Find in body (⌘F)"
          aria-label="Find in body"
          onClick={() => (findOpen ? setFindOpen(false) : openFind())}
        >
          <Icon name="search" size={12} />
        </button>
        <Toggle value={pretty ? 'pretty' : 'raw'} onChange={(v) => onPretty(v === 'pretty')} options={[{ id: 'pretty', label: 'Pretty' }, { id: 'raw', label: 'Raw' }]} />
        <button className="icon-btn sm" title="Copy body" onClick={() => copyText(text, 'Body copied')}>
          <Icon name="copy" size={13} />
        </button>
      </div>
      {findOpen && (
        <div className="find-bar">
          <Icon name="search" size={12} />
          <input
            ref={findInputRef}
            className="input xs mono grow"
            value={findQuery}
            placeholder="Find in body… (Enter next, ⇧Enter prev)"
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
      {text === '' ? (
        <div className="muted pad">(empty body)</div>
      ) : (
        <>
          <CodeView text={shown} lang={isForm && pretty ? 'plain' : lang} matchRanges={findOpen ? matchRes.ranges : undefined} activeMatch={safeIdx} />
          {gql && (
            <div className="gql">
              <div className="body-bar">
                <span className="muted">GraphQL{gql.operationName ? ` · ${gql.operationName}` : ''}</span>
              </div>
              <CodeView text={gql.query} lang="graphql" />
              {gql.variables && <CodeView text={gql.variables} lang="json" />}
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
