import { WrappingInput } from '@/components/WrappingInput'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Header, ReplayRequestSnapshot } from '@shared/types'
import { buildCookieHeader, buildQueryString, formatRawRequest, getHeader, getHeaders, paramsOf, parseCookieHeader, parseRawRequest, setHeader, withParams } from '@shared/http'
import { utf8Base64 } from '@shared/intercept'
import { decodeJwt, looksLikeJwt } from '@shared/jwt'
import { formatGraphqlBody, isGraphqlRequest, parseGraphqlBody } from '@shared/graphql'
import { buildMultipart, extractBoundary, formatHexDump, parseMultipartBody, type MultipartPart } from '@shared/multipart'
import { formatBytes } from '@shared/format'
import { varsInRequest } from '@shared/env'
import { useEnv } from '@/envStore'
import { useOast } from '@/oastStore'
import { useUi } from '@/store'
import { ipcMessage } from '@/lib/ipcError'
import { randomId } from '@/lib/id'
import { findTextMatches } from '@/lib/highlight'
import { StructuredView } from '@/components/StructuredView'
import { Icon } from '@/components/Icon'
import { PairTable } from '../../views/replay/PairTable'
import { PartTextEditor, useBodyFormat } from './useBodyFormat'

export type RequestTab = 'params' | 'headers' | 'cookies' | 'body' | 'multipart' | 'graphql' | 'auth' | 'raw'

function decodeBasicBase64(b64: string): string {
  const bin = atob(b64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return new TextDecoder('utf-8').decode(bytes)
}

/** Authorization header → editable parts. */
function parseAuth(value: string | undefined): { kind: 'none' | 'bearer' | 'basic' | 'other'; a: string; b: string } {
  if (!value) return { kind: 'none', a: '', b: '' }
  const m = value.match(/^(\S+)\s+(.*)$/)
  if (m && /^bearer$/i.test(m[1])) return { kind: 'bearer', a: m[2], b: '' }
  if (m && /^basic$/i.test(m[1])) {
    try {
      const plain = decodeBasicBase64(m[2])
      const i = plain.indexOf(':')
      return { kind: 'basic', a: i < 0 ? plain : plain.slice(0, i), b: i < 0 ? '' : plain.slice(i + 1) }
    } catch {
      /* not base64: edit as-is */
    }
  }
  return { kind: 'other', a: value, b: '' }
}

function AuthEditor({ value, onChange, resetKey }: { value: ReplayRequestSnapshot; onChange: (r: ReplayRequestSnapshot) => void; resetKey: string }) {
  const rawAuth = getHeader(value.headers, 'authorization')
  const parsed = parseAuth(rawAuth)
  const [rawMode, setRawMode] = useState(false)
  useEffect(() => setRawMode(false), [resetKey])
  const auth = rawMode ? { kind: 'other' as const, a: rawAuth ?? '', b: '' } : parsed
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
            if (k === 'other') {
              setRawMode(true)
              if (rawAuth === undefined) set('')
              return
            }
            setRawMode(false)
            set(k === 'none' ? null : k === 'bearer' ? `Bearer ${parsed.kind === 'bearer' ? parsed.a : ''}` : `Basic ${utf8Base64(':')}`)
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
            <input className="input mono" value={auth.a} spellCheck={false} onChange={(e) => set(`Basic ${utf8Base64(`${e.target.value}:${auth.b}`)}`)} />
          </label>
          <label className="field-row">
            <span>Password</span>
            <input className="input mono" value={auth.b} spellCheck={false} onChange={(e) => set(`Basic ${utf8Base64(`${auth.a}:${e.target.value}`)}`)} />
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
          <StructuredView lang="json" text={JSON.stringify(jwt.payload, null, 2)} />
        </div>
      )}
      <div className="muted small">Edits the Authorization header. Cookies are on the Cookies tab.</div>
    </div>
  )
}

/**
 * The one request editor: Params · Headers · Cookies · Body · Auth · Raw. Used by Repeater,
 * Automate Sequences, and the Intercept queue, so a request is edited the same way everywhere.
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
  const [raw, setRaw] = useState(() => (initialTab === 'raw' ? formatRawRequest(value) : ''))
  const rawLocalEditRef = useRef(false)
  const gqlLocalEditRef = useRef(false)
  const env = useEnv((s) => s.vars)
  const oastConfigured = useOast((s) => !!s.config.baseDomain)
  const openSettings = useUi((s) => s.openSettings)
  const update = (patch: Partial<ReplayRequestSnapshot>) => onChange({ ...value, ...patch })

  useEffect(() => {
    if (tab !== 'raw') return
    if (rawLocalEditRef.current) {
      rawLocalEditRef.current = false
      return
    }
    setRaw(formatRawRequest(value))
  }, [tab, resetKey, value])

  const params = useMemo(() => paramsOf(value.url), [value.url])
  const cookies = useMemo(() => getHeaders(value.headers, 'cookie').flatMap(parseCookieHeader), [value.headers])

  // Keep local draft rows for Params & Cookies so `+ Add` and blank-key edits aren't discarded mid-typing.
  const [paramRows, setParamRows] = useState<Array<[string, string]>>(() => params)
  const [cookieRows, setCookieRows] = useState<Array<[string, string]>>(() => cookies)

  useEffect(() => {
    setParamRows(params)
    setCookieRows(cookies)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resetKey])

  useEffect(() => {
    setParamRows((prev) => (buildQueryString(prev) === buildQueryString(params) ? prev : params))
  }, [params])

  useEffect(() => {
    setCookieRows((prev) => {
      const prevNorm = buildCookieHeader(prev.filter(([k]) => k))
      const nextNorm = buildCookieHeader(cookies.filter(([k]) => k))
      return prevNorm === nextNorm ? prev : cookies
    })
  }, [cookies])

  const contentType = getHeader(value.headers, 'content-type')
  const notify = useUi((s) => s.notify)
  const isMultipart = /multipart\/form-data/i.test(contentType ?? '')
  const [mpParts, setMpParts] = useState<MultipartPart[]>(() => (isMultipart ? parseMultipartBody(value.body, contentType, value.bodyBase64) : []))
  const mpLocalEditRef = useRef(false)
  const used = useMemo(() => varsInRequest(value), [value])
  const undefinedVars = used.filter((n) => !(n === 'oast' && oastConfigured) && !env.some((v) => v.enabled && v.name === n))
  const showGql = useMemo(() => isGraphqlRequest(value), [value])
  const gqlParsed = useMemo(() => (tab === 'graphql' ? parseGraphqlBody(value.body) : null), [tab, value.body])

  useEffect(() => {
    if (mpLocalEditRef.current) {
      mpLocalEditRef.current = false
      return
    }
    if (isMultipart) setMpParts(parseMultipartBody(value.body, contentType, value.bodyBase64))
    else setMpParts([])
  }, [resetKey, isMultipart, value.body, value.bodyBase64, contentType])

  useEffect(() => {
    if (tab === 'graphql' && (!showGql || !gqlParsed)) setTab('body')
    else if (tab === 'multipart' && !isMultipart && !mpLocalEditRef.current) setTab('body')
  }, [resetKey, showGql, gqlParsed, isMultipart, tab])

  const commitMultipart = (nextParts: MultipartPart[]) => {
    mpLocalEditRef.current = true
    setMpParts(nextParts)
    const boundary = extractBoundary(contentType) ?? '----WirestoatFormBoundary7MA4YWxkTrZu0gW'
    const built = buildMultipart(nextParts, boundary)
    update({
      body: built.body,
      bodyBase64: built.bodyBase64,
      headers: setHeader(value.headers, 'Content-Type', built.contentType)
    })
  }

  const attachBinaryBody = async () => {
    try {
      const picked = await window.wirestoat.replay.pickFile()
      if (!picked) return
      update({
        body: `[binary file: ${picked.name}, ${formatBytes(picked.size)}]`,
        bodyBase64: picked.base64,
        headers: getHeader(value.headers, 'content-type') ? value.headers : setHeader(value.headers, 'Content-Type', picked.mimeType)
      })
      notify(`Attached ${picked.name} (${formatBytes(picked.size)})`)
    } catch (e) {
      notify(ipcMessage(e), 'error')
    }
  }

  const attachMultipartFile = async (partIdx: number) => {
    try {
      const picked = await window.wirestoat.replay.pickFile()
      if (!picked) return
      const next = mpParts.map((p, idx) =>
        idx === partIdx
          ? { ...p, filename: picked.name, contentType: picked.mimeType, base64: picked.base64, value: `[binary: ${picked.name}, ${formatBytes(picked.size)}]` }
          : p
      )
      commitMultipart(next)
      notify(`Attached ${picked.name} to part “${mpParts[partIdx]?.name || 'file'}”`)
    } catch (e) {
      notify(ipcMessage(e), 'error')
    }
  }
  const [gqlVarsDraft, setGqlVarsDraft] = useState('{}')
  const [gqlVarsErr, setGqlVarsErr] = useState<string | null>(null)
  const [findOpen, setFindOpen] = useState(false)
  const [findQuery, setFindQuery] = useState('')
  const [debouncedFindQuery, setDebouncedFindQuery] = useState('')
  const [findRegex, setFindRegex] = useState(false)
  const [findCase, setFindCase] = useState(false)
  const [findIndex, setFindIndex] = useState(0)
  const findJumpedRef = useRef(false)
  const scopeRef = useRef<HTMLDivElement>(null)
  const bodyTaRef = useRef<HTMLTextAreaElement>(null)
  const rawTaRef = useRef<HTMLTextAreaElement>(null)
  const findInputRef = useRef<HTMLInputElement>(null)

  const editor = useBodyFormat(tab === 'raw' ? raw : tab === 'body' ? value.body : '', `${resetKey}:${tab}`, tab === 'raw')
  // Textarea selection offsets count CRLF as a single newline.
  const searchableText = findOpen ? editor.text.replace(/\r\n?/g, '\n') : ''

  useEffect(() => {
    if (!findOpen || !findQuery) {
      setDebouncedFindQuery('')
      return
    }
    if (searchableText.length <= 50_000) {
      setDebouncedFindQuery(findQuery)
      return
    }
    const timer = window.setTimeout(() => setDebouncedFindQuery(findQuery), 120)
    return () => window.clearTimeout(timer)
  }, [findOpen, findQuery, searchableText.length])

  const findRes = useMemo(
    () => (findOpen && debouncedFindQuery && (tab === 'raw' || tab === 'body') ? findTextMatches(searchableText, debouncedFindQuery, { regex: findRegex, caseSensitive: findCase }) : { ranges: [] }),
    [findOpen, debouncedFindQuery, findRegex, findCase, searchableText, tab]
  )
  const findTotal = findRes.ranges.length

  useEffect(() => {
    findJumpedRef.current = false
    setFindIndex(0)
  }, [findQuery, findRegex, findCase, tab])

  const focusMatch = (idx: number) => {
    if (!findRes.ranges.length) return
    const safe = ((idx % findRes.ranges.length) + findRes.ranges.length) % findRes.ranges.length
    findJumpedRef.current = true
    setFindIndex(safe)
    const [start, end] = findRes.ranges[safe]
    const ta = tab === 'raw' ? rawTaRef.current : bodyTaRef.current
    if (ta) {
      ta.focus()
      ta.setSelectionRange(start, end)
    }
  }

  const stepMatch = (delta: 1 | -1) => {
    if (!findRes.ranges.length) return
    if (!findJumpedRef.current) {
      focusMatch(delta === 1 ? 0 : findRes.ranges.length - 1)
    } else {
      focusMatch(findIndex + delta)
    }
  }

  const openEditorFind = () => {
    setFindOpen(true)
    findInputRef.current?.select()
  }

  useLayoutEffect(() => {
    if (findOpen) findInputRef.current?.select()
  }, [findOpen])

  const canFindInEditorRef = useRef(false)
  canFindInEditorRef.current = tab === 'body' || tab === 'raw'
  useEffect(() => {
    const el = scopeRef.current
    if (!el) return
    const onOpen = (e: Event) => {
      if (!canFindInEditorRef.current) return
      e.preventDefault()
      openEditorFind()
    }
    el.addEventListener('wirestoat:open-find', onOpen)
    return () => el.removeEventListener('wirestoat:open-find', onOpen)
  }, [])

  useEffect(() => {
    if (tab !== 'graphql' || !gqlParsed) return
    if (gqlLocalEditRef.current) {
      gqlLocalEditRef.current = false
      return
    }
    setGqlVarsDraft(gqlParsed.variables)
    setGqlVarsErr(null)
  }, [tab, resetKey, gqlParsed])

  const TABS: Array<[RequestTab, string, number | undefined]> = [
    ['params', 'Params', params.length || undefined],
    ['headers', 'Headers', value.headers.length || undefined],
    ['cookies', 'Cookies', cookies.length || undefined],
    ['body', 'Body', value.body || value.bodyBase64 ? 1 : undefined],
    ...(isMultipart || tab === 'multipart' ? ([['multipart', 'Multipart', mpParts.length || undefined]] as Array<[RequestTab, string, number | undefined]>) : []),
    ...(showGql || tab === 'graphql' ? ([['graphql', 'GraphQL', undefined]] as Array<[RequestTab, string, number | undefined]>) : []),
    ['auth', 'Auth', getHeader(value.headers, 'authorization') ? 1 : undefined],
    ['raw', 'Raw', undefined]
  ]

  return (
    <div ref={scopeRef} data-find-scope="editor" style={{ display: 'contents' }}>
      <div className="insp-tabs">
        {TABS.map(([t, label, n]) => (
          <button key={t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>
            {label}
            {n !== undefined && <span className="tab-n">{n}</span>}
          </button>
        ))}
        {(tab === 'body' || tab === 'raw') && (
          <>
            <span className="grow" />
            <button
              className={`icon-btn sm${findOpen ? ' active' : ''}`}
              title="Find in editor (⌘F)"
              aria-label="Find in editor"
              onClick={() => (findOpen ? setFindOpen(false) : openEditorFind())}
            >
              <Icon name="search" size={12} />
            </button>
          </>
        )}
      </div>
      {findOpen && (tab === 'body' || tab === 'raw') && (
        <div className="find-bar">
          <Icon name="search" size={12} />
          <input
            ref={findInputRef}
            className="input xs mono grow"
            value={findQuery}
            placeholder={`Find in ${tab}…`}
            title="Enter to select the next match, Shift+Enter for the previous match"
            spellCheck={false}
            onChange={(e) => (setFindQuery(e.target.value), setFindIndex(0))}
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
            {findRes.error ? 'err' : findQuery ? (findTotal ? `${(findIndex % findTotal) + 1}/${findTotal}` : '0') : ''}
          </span>
          <button className="btn xs ghost" disabled={!findTotal} onClick={() => stepMatch(-1)} title="Previous">
            ↑
          </button>
          <button className="btn xs ghost" disabled={!findTotal} onClick={() => stepMatch(1)} title="Next">
            ↓
          </button>
          <button className="icon-btn sm" onClick={() => setFindOpen(false)} aria-label="Close find">
            <Icon name="close" size={11} />
          </button>
        </div>
      )}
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
        {(tab === 'body' || tab === 'raw') && !value.bodyBase64 && editor.controls}
        {tab === 'params' && (
          <PairTable
            rows={paramRows}
            onChange={(rows) => {
              setParamRows(rows)
              const nextUrl = withParams(value.url, rows)
              if (nextUrl !== value.url) update({ url: nextUrl })
            }}
            namePlaceholder="Parameter"
          />
        )}
        {tab === 'headers' && <PairTable rows={value.headers} onChange={(rows) => update({ headers: rows as Header[] })} namePlaceholder="Header" />}
        {tab === 'cookies' && (
          <PairTable
            rows={cookieRows}
            namePlaceholder="Cookie"
            onChange={(rows) => {
              setCookieRows(rows)
              const valid = rows.filter(([k]) => k)
              update({ headers: setHeader(value.headers, 'Cookie', valid.length ? buildCookieHeader(valid) : null) })
            }}
          />
        )}
        {tab === 'body' && (
          <>
            {value.bodyBase64 ? (
              <div className="mp-binary-box">
                <div className="find-bar">
                  <span className="badge in">Binary payload</span>
                  <span className="muted small mono grow">
                    {formatBytes(Math.floor((value.bodyBase64.length * 3) / 4))} · exact raw bytes preserved on send
                  </span>
                  <button className="btn xs" onClick={() => void attachBinaryBody()}>
                    Replace file…
                  </button>
                  <button className="btn xs ghost" onClick={() => update({ body: '', bodyBase64: undefined })}>
                    Clear binary
                  </button>
                </div>
                <pre className="code selectable" style={{ flex: 1, margin: 0, overflow: 'auto' }}>
                  {formatHexDump(value.bodyBase64, { base64: true, maxBytes: 4096 }).dump}
                </pre>
              </div>
            ) : (
              <textarea
                ref={bodyTaRef}
                className="textarea full-area"
                value={editor.text}
                spellCheck={false}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
                    e.preventDefault()
                    e.stopPropagation()
                    openEditorFind()
                  }
                }}
                onChange={(e) => update({ body: editor.edit(e.target.value), bodyBase64: undefined })}
                placeholder="Request body"
              />
            )}
            <div className="muted small pad-x" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span className="grow">
                {contentType ?? 'No Content-Type header'} · {value.bodyBase64 ? 'binary' : `${value.body.length} chars`}
              </span>
              <button className="btn xs ghost" onClick={() => void attachBinaryBody()} title="Attach a binary/raw file as request body">
                Attach file…
              </button>
              <button
                className="btn xs ghost"
                onClick={() => {
                  if (!mpParts.length) commitMultipart([{ id: randomId(), name: 'file', value: '', filename: 'upload.txt', contentType: 'text/plain' }])
                  setTab('multipart')
                }}
                title="Open multipart/form-data builder"
              >
                Multipart…
              </button>
            </div>
          </>
        )}
        {tab === 'multipart' && (
          <div className="mp-editor">
            <div className="mp-list">
              {mpParts.length === 0 && <div className="muted small pad">No multipart parts yet. Add a text field or file part below.</div>}
              {mpParts.map((p, idx) => (
                <div className="mp-part" key={p.id}>
                  <div className="rule-action">
                    <WrappingInput
                      className="input sm mono"
                      aria-label="Field name"
                      value={p.name}
                      placeholder="field name"
                      spellCheck={false}
                      onChange={(text) => commitMultipart(mpParts.map((x, j) => (j === idx ? { ...x, name: text } : x)))}
                    />
                    <WrappingInput
                      className="input sm mono"
                      aria-label="Filename"
                      value={p.filename ?? ''}
                      placeholder="filename (opt)"
                      spellCheck={false}
                      onChange={(text) => commitMultipart(mpParts.map((x, j) => (j === idx ? { ...x, filename: text || undefined } : x)))}
                    />
                    <WrappingInput
                      className="input sm mono"
                      aria-label="Content type"
                      value={p.contentType ?? ''}
                      placeholder="Content-Type (opt)"
                      spellCheck={false}
                      onChange={(text) => commitMultipart(mpParts.map((x, j) => (j === idx ? { ...x, contentType: text || undefined } : x)))}
                    />
                    <button className="btn xs" onClick={() => void attachMultipartFile(idx)} title="Attach local file bytes to this part">
                      File…
                    </button>
                    <button className="icon-btn sm" aria-label="Remove part" onClick={() => commitMultipart(mpParts.filter((_, j) => j !== idx))}>
                      <Icon name="close" size={11} />
                    </button>
                  </div>
                  {p.base64 ? (
                    <div className="muted small mono" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span>Binary file attached ({formatBytes(Math.floor((p.base64.length * 3) / 4))})</span>
                      <button
                        className="btn xs ghost"
                        onClick={() => commitMultipart(mpParts.map((x, j) => (j === idx ? { ...x, base64: undefined, value: '' } : x)))}
                      >
                        Switch to text
                      </button>
                    </div>
                  ) : (
                    <PartTextEditor
                      value={p.value}
                      onChange={(text) => commitMultipart(mpParts.map((x, j) => (j === idx ? { ...x, value: text, base64: undefined } : x)))}
                    />
                  )}
                </div>
              ))}
            </div>
            <div className="mp-actions">
              <button
                className="btn xs"
                onClick={() => commitMultipart([...mpParts, { id: randomId(), name: 'field', value: '' }])}
              >
                <Icon name="plus" size={10} /> Add text field
              </button>
              <button
                className="btn xs"
                onClick={() => commitMultipart([...mpParts, { id: randomId(), name: 'file', value: '', filename: 'test.txt', contentType: 'text/plain' }])}
              >
                <Icon name="plus" size={10} /> Add file part
              </button>
            </div>
          </div>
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
                  gqlLocalEditRef.current = true
                  const next = formatGraphqlBody(e.target.value, gqlVarsDraft, gqlParsed.operationName)
                  setGqlVarsErr(next.variablesError ?? null)
                  // If Variables JSON is mid-edit and invalid, keep the last valid variables from value.body instead of wiping them.
                  const bodyOut = next.variablesError
                    ? formatGraphqlBody(e.target.value, gqlParsed.variables, gqlParsed.operationName).body
                    : next.body
                  update({
                    body: bodyOut,
                    bodyBase64: undefined,
                    headers: getHeader(value.headers, 'content-type') ? value.headers : setHeader(value.headers, 'Content-Type', 'application/json')
                  })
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
                  if (!next.variablesError) {
                    gqlLocalEditRef.current = true
                    update({ body: next.body, bodyBase64: undefined })
                  }
                }}
              />
            </div>
          </div>
        )}
        {tab === 'auth' && <AuthEditor value={value} onChange={onChange} resetKey={resetKey} />}
        {tab === 'raw' && (
          <textarea
            ref={rawTaRef}
            className="textarea full-area"
            value={editor.text}
            spellCheck={false}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
                e.preventDefault()
                e.stopPropagation()
                openEditorFind()
              }
            }}
            onChange={(e) => {
              rawLocalEditRef.current = true
              const text = editor.edit(e.target.value)
              setRaw(text)
              const parsed = parseRawRequest(text, value.url, value.target ? { preserveTarget: value.target } : undefined)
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
    </div>
  )
}
