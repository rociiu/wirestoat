import { useMemo, type ReactNode } from 'react'
import { detectLanguage, extractGraphql, prettify, type Language } from '@shared/pretty'
import { parseQueryString } from '@shared/http'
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

/** Body viewer with Pretty/Raw toggle, syntax highlighting and GraphQL extraction. */
export function BodyView({ text, mime, pretty, onPretty, label }: { text: string; mime?: string; pretty: boolean; onPretty: (v: boolean) => void; label?: ReactNode }) {
  const lang: Language = useMemo(() => detectLanguage(mime, text), [mime, text])
  const isForm = /x-www-form-urlencoded/i.test(mime ?? '')
  const shown = useMemo(() => {
    if (!pretty) return text
    if (isForm) return parseQueryString(text).map(([k, v]) => `${k}: ${v}`).join('\n')
    return prettify(text, lang)
  }, [text, pretty, lang, isForm])
  const gql = useMemo(() => (pretty && lang === 'json' ? extractGraphql(text) : null), [pretty, lang, text])

  return (
    <div className="body-view">
      <div className="body-bar">
        <span className="muted">{label ?? 'Body'}</span>
        <span className="lang">{isForm ? 'form' : lang}</span>
        <span className="grow" />
        <Toggle value={pretty ? 'pretty' : 'raw'} onChange={(v) => onPretty(v === 'pretty')} options={[{ id: 'pretty', label: 'Pretty' }, { id: 'raw', label: 'Raw' }]} />
        <button className="icon-btn sm" title="Copy body" onClick={() => copyText(text, 'Body copied')}>
          <Icon name="copy" size={13} />
        </button>
      </div>
      {text === '' ? (
        <div className="muted pad">(empty body)</div>
      ) : (
        <>
          <CodeView text={shown} lang={isForm && pretty ? 'plain' : lang} />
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
