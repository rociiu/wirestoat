import { useEffect, useMemo, useState } from 'react'
import type { Header, ReplayRequestSnapshot } from '@shared/types'
import { buildCookieHeader, formatRawRequest, getHeader, getHeaders, paramsOf, parseCookieHeader, parseRawRequest, setHeader, withParams } from '@shared/http'
import { decodeJwt, looksLikeJwt } from '@shared/jwt'
import { formatGraphqlBody, isGraphqlRequest, parseGraphqlBody } from '@shared/graphql'
import { varsInRequest } from '@shared/env'
import { useEnv } from '@/envStore'
import { useUi } from '@/store'
import { PairTable } from '../../views/replay/PairTable'

export type RequestTab = 'params' | 'headers' | 'cookies' | 'body' | 'graphql' | 'auth' | 'raw'

/** Authorization header → editable parts. */
function parseAuth(value: string | undefined): { kind: 'none' | 'bearer' | 'basic' | 'other'; a: string; b: string } {
  if (!value) return { kind: 'none', a: '', b: '' }
  const m = value.match(/^(\S+)\s+(.*)$/)
  if (m && /^bearer$/i.test(m[1])) return { kind: 'bearer', a: m[2], b: '' }
  if (m && /^basic$/i.test(m[1])) {
    try {
      const plain = atob(m[2])
      const i = plain.indexOf(':')
      return { kind: 'basic', a: i < 0 ? plain : plain.slice(0, i), b: i < 0 ? '' : plain.slice(i + 1) }
    } catch {
      /* not base64: edit as-is */
    }
  }
  return { kind: 'other', a: value, b: '' }
}

function AuthEditor({ value, onChange }: { value: ReplayRequestSnapshot; onChange: (r: ReplayRequestSnapshot) => void }) {
  const auth = parseAuth(getHeader(value.headers, 'authorization'))
  const set = (header: string | null) => onChange({ ...value, headers: setHeader(value.headers, 'Authorization', header) })
  const jwt = auth.kind === 'bearer' && looksLikeJwt(auth.a) ? (() => { try { return decodeJwt(auth.a) } catch { return null } })() : null
  return (
    <div className="auth-editor">
      <label className="field-row">
        <span>Type</span>
        <select
          className="select"
          value={auth.kind}
          onChange={(e) => {
            const k = e.target.value
            set(k === 'none' ? null : k === 'bearer' ? `Bearer ${auth.kind === 'bearer' ? auth.a : ''}` : k === 'basic' ? `Basic ${btoa(':')}` : auth.kind === 'none' ? '' : getHeader(value.headers, 'authorization') ?? '')
          }}
        >
          <option value="none">None</option>
          <option value="bearer">Bearer token</option>
          <option value="basic">Basic</option>
          <option value="other">Raw header</option>
        </select>
      </label>
      {auth.kind === 'bearer' && (
        <label className="field-row">
          <span>Token</span>
          <textarea className="textarea mono" rows={3} value={auth.a} spellCheck={false} onChange={(e) => set(`Bearer ${e.target.value}`)} placeholder="eyJ… or {{token}}" />
        </label>
      )}
      {auth.kind === 'basic' && (
        <>
          <label className="field-row">
            <span>Username</span>
            <input className="input mono" value={auth.a} spellCheck={false} onChange={(e) => set(`Basic ${btoa(`${e.target.value}:${auth.b}`)}`)} />
          </label>
          <label className="field-row">
            <span>Password</span>
            <input className="input mono" value={auth.b} spellCheck={false} onChange={(e) => set(`Basic ${btoa(`${auth.a}:${e.target.value}`)}`)} />
          </label>
        </>
      )}
      {auth.kind === 'other' && (
        <label className="field-row">
          <span>Authorization</span>
          <input className="input mono" value={auth.a} spellCheck={false} onChange={(e) => set(e.target.value)} />
        </label>
      )}
      {jwt && (
        <div className="jwt-mini">
          <div className="muted small">
            JWT · alg {String((jwt.header as { alg?: unknown } | null)?.alg ?? '?')}
            {jwt.times.find((t) => t.claim === 'exp') ? ` · expires ${jwt.times.find((t) => t.claim === 'exp')!.relative}` : ''}
          </div>
          <pre className="code selectable">{JSON.stringify(jwt.payload, null, 2)}</pre>
        </div>
      )}
      <div className="muted small">Edits the Authorization header. Cookies are on the Cookies tab.</div>
    </div>
  )
}

/**
 * The one request editor: Params · Headers · Cookies · Body · Auth · Raw. Used by Repeater and the
 * Intercept queue, so a request is edited the same way wherever it appears.
 */
export function RequestFields({
  value,
  onChange,
  resetKey,
  initialTab = 'headers'
}: {
  value: ReplayRequestSnapshot
  onChange: (r: ReplayRequestSnapshot) => void
  /** Changes when a different request is loaded (refreshes the Raw text). */
  resetKey: string
  initialTab?: RequestTab
}) {
  const [tab, setTab] = useState<RequestTab>(initialTab)
  const [raw, setRaw] = useState('')
  const env = useEnv((s) => s.vars)
  const openSettings = useUi((s) => s.openSettings)
  const update = (patch: Partial<ReplayRequestSnapshot>) => onChange({ ...value, ...patch })

  useEffect(() => {
    if (tab === 'raw') setRaw(formatRawRequest(value))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, resetKey])

  const params = useMemo(() => paramsOf(value.url), [value.url])
  const cookies = useMemo(() => getHeaders(value.headers, 'cookie').flatMap(parseCookieHeader), [value.headers])
  const contentType = getHeader(value.headers, 'content-type')
  const used = useMemo(() => varsInRequest(value), [value])
  const undefinedVars = used.filter((n) => !env.some((v) => v.enabled && v.name === n))
  const showGql = useMemo(() => isGraphqlRequest(value), [value])
  const gqlParsed = useMemo(() => (tab === 'graphql' ? parseGraphqlBody(value.body) : null), [tab, value.body])
  const [gqlVarsDraft, setGqlVarsDraft] = useState('{}')
  const [gqlVarsErr, setGqlVarsErr] = useState<string | null>(null)

  useEffect(() => {
    if (tab === 'graphql' && gqlParsed) {
      setGqlVarsDraft(gqlParsed.variables)
      setGqlVarsErr(null)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, resetKey])

  const TABS: Array<[RequestTab, string, number | undefined]> = [
    ['params', 'Params', params.length || undefined],
    ['headers', 'Headers', value.headers.length || undefined],
    ['cookies', 'Cookies', cookies.length || undefined],
    ['body', 'Body', value.body ? 1 : undefined],
    ...(showGql || tab === 'graphql' ? ([['graphql', 'GraphQL', undefined]] as Array<[RequestTab, string, number | undefined]>) : []),
    ['auth', 'Auth', getHeader(value.headers, 'authorization') ? 1 : undefined],
    ['raw', 'Raw', undefined]
  ]

  return (
    <>
      <div className="insp-tabs">
        {TABS.map(([t, label, n]) => (
          <button key={t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>
            {label}
            {n !== undefined && <span className="tab-n">{n}</span>}
          </button>
        ))}
      </div>
      {used.length > 0 && (
        <div className={`vars-line${undefinedVars.length ? ' warn' : ''}`}>
          Variables:{' '}
          {used.map((n) => (
            <code key={n} className={undefinedVars.includes(n) ? 'undef' : ''} title={undefinedVars.includes(n) ? 'Not defined: sending will fail' : env.find((v) => v.name === n)?.value}>
              {`{{${n}}}`}
            </code>
          ))}
          <button className="link" onClick={() => openSettings('environment')}>
            Edit…
          </button>
        </div>
      )}
      <div className="rp-editor">
        {tab === 'params' && <PairTable rows={params} onChange={(rows) => update({ url: withParams(value.url, rows) })} namePlaceholder="Parameter" />}
        {tab === 'headers' && <PairTable rows={value.headers} onChange={(rows) => update({ headers: rows as Header[] })} namePlaceholder="Header" />}
        {tab === 'cookies' && (
          <PairTable
            rows={cookies}
            namePlaceholder="Cookie"
            onChange={(rows) => update({ headers: setHeader(value.headers, 'Cookie', rows.filter(([k]) => k).length ? buildCookieHeader(rows.filter(([k]) => k)) : null) })}
          />
        )}
        {tab === 'body' && (
          <>
            <textarea className="textarea full-area" value={value.body} spellCheck={false} onChange={(e) => update({ body: e.target.value })} placeholder="Request body" />
            <div className="muted small pad-x">{contentType ?? 'No Content-Type header'} · {value.body.length} chars · Content-Length is recalculated on send</div>
          </>
        )}
        {tab === 'graphql' && gqlParsed && (
          <div className="gql-editor">
            <div className="gql-pane">
              <div className="sec-title">Query / Mutation</div>
              <textarea
                className="textarea full-area"
                value={gqlParsed.query}
                spellCheck={false}
                placeholder="query { viewer { id email } }"
                onChange={(e) => {
                  const next = formatGraphqlBody(e.target.value, gqlVarsDraft, gqlParsed.operationName)
                  setGqlVarsErr(next.variablesError ?? null)
                  update({ body: next.body, headers: getHeader(value.headers, 'content-type') ? value.headers : setHeader(value.headers, 'Content-Type', 'application/json') })
                }}
              />
            </div>
            <div className="gql-pane">
              <div className="sec-title">
                Variables (JSON)
                {gqlVarsErr && <span style={{ color: 'var(--warn)', marginLeft: 8, textTransform: 'none' }}>{gqlVarsErr}</span>}
              </div>
              <textarea
                className="textarea full-area"
                value={gqlVarsDraft}
                spellCheck={false}
                placeholder='{ "id": "1" }'
                onChange={(e) => {
                  setGqlVarsDraft(e.target.value)
                  const next = formatGraphqlBody(gqlParsed.query, e.target.value, gqlParsed.operationName)
                  setGqlVarsErr(next.variablesError ?? null)
                  if (!next.variablesError) update({ body: next.body })
                }}
              />
            </div>
          </div>
        )}
        {tab === 'auth' && <AuthEditor value={value} onChange={onChange} />}
        {tab === 'raw' && (
          <textarea
            className="textarea full-area"
            value={raw}
            spellCheck={false}
            onChange={(e) => {
              setRaw(e.target.value)
              const parsed = parseRawRequest(e.target.value, value.url, value.target ? { preserveTarget: value.target } : undefined)
              onChange({
                ...parsed,
                ...(value.target ? { target: value.target } : {}),
                ...(value.options ? { options: value.options } : {}),
                ...(value.bodyBase64 && parsed.body === value.body ? { bodyBase64: value.bodyBase64 } : {})
              })
            }}
          />
        )}
      </div>
    </>
  )
}
