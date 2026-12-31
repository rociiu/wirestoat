import { useMemo } from 'react'
import type { NetworkRequest } from '@shared/types'
import { getHeader, getHeaders, parseCookieHeader, parseSetCookie } from '@shared/http'
import { formatBytes, formatClock, formatDuration, formatIsoDate } from '@shared/format'
import { buildInitiatorChain, frameLabel } from '@shared/initiator'
import { findJwt } from '@shared/jwt'
import { useNet, type InspectorTab } from '@/netStore'
import { requestHead, responseHead } from '@/lib/message'
import { protocolLabel, statusClass } from '@/lib/requests'
import { useRequestBody, useResponseBody } from '@/lib/useBody'
import { copyText } from '@/lib/clipboard'
import { sendToDecoder } from '@/decoderStore'
import { BodyView, HeadBlock, KeyValueTable } from './parts'

const TABS: Array<{ id: InspectorTab; label: string }> = [
  { id: 'request', label: 'Request' },
  { id: 'response', label: 'Response' },
  { id: 'headers', label: 'Headers' },
  { id: 'cookies', label: 'Cookies' },
  { id: 'timing', label: 'Timing' },
  { id: 'initiator', label: 'Initiator' }
]

function RequestTab({ req }: { req: NetworkRequest }) {
  const { prettyRequest, setPretty } = useNet()
  const { body, loading } = useRequestBody(req)
  return (
    <div className="pane-scroll">
      <HeadBlock text={requestHead(req)} />
      {loading ? (
        <div className="muted pad">Loading request body…</div>
      ) : req.hasPostData || body ? (
        <BodyView text={body ?? ''} mime={getHeader(req.headers, 'content-type')} pretty={prettyRequest} onPretty={(v) => setPretty('request', v)} label="Request body" />
      ) : (
        <div className="muted pad">This request has no body.</div>
      )}
    </div>
  )
}

function ResponseTab({ req }: { req: NetworkRequest }) {
  const { prettyResponse, setPretty } = useNet()
  const state = useResponseBody(req)
  if (req.failed) return <div className="pane-scroll"><div className="notice err">Request failed: {req.failed}</div></div>
  if (!req.response) return <div className="panel-empty">Waiting for a response…</div>
  const mime = req.response.mimeType

  let body: React.ReactNode
  switch (state.status) {
    case 'pending':
    case 'loading':
      body = <div className="muted pad">Loading response body…</div>
      break
    case 'large':
      body = (
        <div className="notice">
          Response too large ({formatBytes(state.size)}) —{' '}
          <button className="link" onClick={state.load}>click to load</button>
        </div>
      )
      break
    case 'error':
      body = <div className="notice">{state.error}</div>
      break
    case 'ready': {
      const b = state.body
      const cleanMime = mime.split(';')[0]?.trim().toLowerCase() ?? ''
      if (b.base64Encoded) {
        body = /^image\/(png|jpe?g|gif|webp|svg\+xml|x-icon|avif)$/.test(cleanMime) ? (
          <div className="pad">
            {/* Image data URLs cannot execute script; the CSP also blocks anything but data: images. */}
            <img className="preview" src={`data:${cleanMime};base64,${b.body}`} alt="Response preview" />
            <div className="muted">{cleanMime} · {formatBytes(b.size)}</div>
          </div>
        ) : (
          <>
            <div className="notice">
              Binary response ({mime || 'unknown type'}, {formatBytes(b.size)}).{' '}
              <button className="link" onClick={() => copyText(b.body, 'Base64 copied')}>Copy as base64</button>
            </div>
            <BodyView text={`[binary content, ${b.size} bytes]`} bodyBase64={b.body} mime={mime} pretty={false} onPretty={() => {}} label="Binary hex view" />
          </>
        )
      } else {
        body = (
          <>
            {b.truncated && <div className="notice">Showing the first part of a {formatBytes(b.size)} response.</div>}
            <BodyView text={b.body} mime={mime} pretty={prettyResponse} onPretty={(v) => setPretty('response', v)} label="Response body" />
          </>
        )
      }
    }
  }
  return (
    <div className="pane-scroll">
      <HeadBlock text={responseHead(req)} />
      {body}
    </div>
  )
}

function HeadersTab({ req }: { req: NetworkRequest }) {
  const general: Array<[string, string]> = [
    ['Request URL', req.url],
    ['Request Method', req.method],
    ...(req.response ? ([['Status Code', `${req.response.status} ${req.response.statusText}`.trim()]] as Array<[string, string]>) : []),
    ...(req.response?.remoteAddress ? ([['Remote Address', req.response.remoteAddress]] as Array<[string, string]>) : []),
    ['Protocol', protocolLabel(req.response?.protocol)],
    ['Resource Type', req.resourceType],
    ...(req.response?.fromCache ? ([['Served From', 'cache']] as Array<[string, string]>) : []),
    ...(req.failed ? ([['Failure', req.failed]] as Array<[string, string]>) : [])
  ]
  return (
    <div className="pane-scroll">
      <div className="sec-title">General</div>
      <KeyValueTable rows={general} />
      <div className="sec-title">Response headers ({req.response?.headers.length ?? 0})</div>
      <KeyValueTable rows={req.response?.headers ?? []} empty="No response headers yet" />
      <div className="sec-title">Request headers ({req.headers.length})</div>
      <KeyValueTable rows={req.headers} />
    </div>
  )
}

function CookieRows({ rows }: { rows: Array<[string, string, string?]> }) {
  if (!rows.length) return <div className="muted pad">None</div>
  return (
    <table className="kv selectable">
      <tbody>
        {rows.map(([name, value, attrs], i) => {
          const jwt = findJwt(value)
          return (
            <tr key={i}>
              <td className="k">{name}</td>
              <td className="v">
                {value}
                {attrs && <div className="attrs">{attrs}</div>}
              </td>
              <td className="a">
                {jwt && <button className="btn sm" onClick={() => sendToDecoder(jwt)}>Decode JWT</button>}
                <button className="btn sm ghost" onClick={() => copyText(value, 'Value copied')}>Copy</button>
              </td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}

function CookiesTab({ req }: { req: NetworkRequest }) {
  const sent = useMemo(() => getHeaders(req.headers, 'cookie').flatMap(parseCookieHeader).map(([k, v]) => [k, v] as [string, string, string?]), [req.headers])
  const set = useMemo(
    () =>
      getHeaders(req.response?.headers ?? [], 'set-cookie').map((raw) => {
        const c = parseSetCookie(raw)
        return [c.name, c.value, c.attributes.map(([k, v]) => (v ? `${k}=${v}` : k)).join('  ·  ')] as [string, string, string?]
      }),
    [req.response?.headers]
  )
  return (
    <div className="pane-scroll">
      <div className="sec-title">Request cookies ({sent.length})</div>
      <CookieRows rows={sent} />
      <div className="sec-title">Response Set-Cookie ({set.length})</div>
      <CookieRows rows={set} />
    </div>
  )
}

const PHASES = [
  ['dnsMs', 'DNS lookup', '#7aa2d6'],
  ['connectMs', 'Connecting', '#b790d9'],
  ['sslMs', 'TLS handshake', '#d9a45b'],
  ['sendMs', 'Request sent', '#6fbf8b'],
  ['waitMs', 'Waiting (TTFB)', '#6c8dff'],
  ['receiveMs', 'Content download', '#56b6c2']
] as const

function TimingTab({ req }: { req: NetworkRequest }) {
  const t = req.response?.timing
  const total = req.duration ?? t?.totalMs ?? 0
  return (
    <div className="pane-scroll">
      <div className="sec-title">Request</div>
      <KeyValueTable
        rows={[
          ['Started', `${formatClock(req.timestamp)} (${formatIsoDate(req.timestamp)})`],
          ['Total', req.finished ? formatDuration(req.duration) : 'in progress'],
          ['Encoded size', formatBytes(req.response?.size)],
          ['Decoded size', formatBytes(req.response?.bodySize)]
        ]}
      />
      <div className="sec-title">Phases</div>
      {!t ? (
        <div className="muted pad">{req.response?.fromCache ? 'Served from cache — no network timing.' : 'No timing available for this request.'}</div>
      ) : (
        <div className="phases">
          {PHASES.map(([key, label, color]) => (
            <div className="phase" key={key}>
              <span className="pl">{label}</span>
              <span className="pbar"><i style={{ width: `${total ? Math.max(1, (t[key] / total) * 100) : 0}%`, background: color, marginLeft: `${total ? (PHASES.slice(0, PHASES.findIndex((p) => p[0] === key)).reduce((s, p) => s + t[p[0]], 0) / total) * 100 : 0}%` }} /></span>
              <span className="pv">{formatDuration(t[key])}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function InitiatorTab({ req, all }: { req: NetworkRequest; all: NetworkRequest[] }) {
  const chain = useMemo(() => buildInitiatorChain(req), [req])
  const via = req.initiator.requestId ? all.find((r) => r.id === req.initiator.requestId) : undefined
  const select = useNet((s) => s.select)
  return (
    <div className="pane-scroll">
      <div className="sec-title">Initiated by</div>
      <div className="chain">
        {chain.map((step, i) => (
          <div key={i}>
            <div className={`step ${step.kind}`}>
              <div className="st">{step.title}</div>
              {step.detail && <div className="sd selectable">{step.detail}</div>}
            </div>
            {i < chain.length - 1 && <div className="arrow">↓</div>}
          </div>
        ))}
      </div>
      {!req.initiator.dom && req.initiator.type === 'script' && (
        <div className="muted pad">No user interaction was correlated with this request (it may come from a timer, load handler or background script).</div>
      )}
      {via && (
        <div className="pad">
          Related request:{' '}
          <button className="link" onClick={() => select(via.id)}>{via.method} {via.path}</button>
        </div>
      )}
      {req.initiator.stack && req.initiator.stack.length > 0 && (
        <>
          <div className="sec-title">Call stack</div>
          <table className="kv stack selectable">
            <tbody>
              {req.initiator.stack.map((f, i) => (
                <tr key={i}>
                  <td className="v">
                    {f.asyncDescription && <div className="attrs">↳ {f.asyncDescription}</div>}
                    <span className="mono">{frameLabel(f)}</span>
                    {f.url && <div className="attrs">{f.url}:{f.lineNumber}:{f.columnNumber}</div>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </div>
  )
}

export function Inspector({ req, all }: { req: NetworkRequest | undefined; all: NetworkRequest[] }) {
  const { inspectorTab, setInspectorTab } = useNet()
  if (!req) return <div className="panel-empty">Select a request to inspect it.</div>
  return (
    <div className="inspector">
      <div className="insp-head">
        <span className={`insp-status ${statusClass(req)}`}>{req.failed ? 'ERR' : (req.response?.status ?? '…')}</span>
        <span className="insp-url mono" aria-description={req.url}>{req.method} {req.url}</span>
      </div>
      <div className="insp-tabs">
        {TABS.map((t) => (
          <button key={t.id} className={inspectorTab === t.id ? 'on' : ''} onClick={() => setInspectorTab(t.id)}>
            {t.label}
          </button>
        ))}
      </div>
      <div className="insp-body">
        {inspectorTab === 'request' && <RequestTab req={req} />}
        {inspectorTab === 'response' && <ResponseTab req={req} />}
        {inspectorTab === 'headers' && <HeadersTab req={req} />}
        {inspectorTab === 'cookies' && <CookiesTab req={req} />}
        {inspectorTab === 'timing' && <TimingTab req={req} />}
        {inspectorTab === 'initiator' && <InitiatorTab req={req} all={all} />}
      </div>
    </div>
  )
}
