import { useEffect, useMemo, useState, type ReactNode } from 'react'
import type { Header, ReplayAttempt, ReplayRequestSnapshot } from '@shared/types'
import { attemptSummary } from '@shared/replay'
import { describeAuth, identityMatrix, type Verdict } from '@shared/identity'
import { saveAttempt, saveIdentityRun } from '@/lib/evidence'
import { buildCookieHeader, formatRawRequest, getHeader, getHeaders, paramsOf, parseCookieHeader, parseRawRequest, setHeader, withParams } from '@shared/http'
import { formatBytes, formatDuration } from '@shared/format'
import { newBlankReplay, openReplayAs, useReplay, type ReplayItem } from '@/replayStore'
import { openIntruder } from '@/intruderStore'
import { useUi } from '@/store'
import { hasScope, isInScope } from '@shared/scope'
import { Icon } from '@/components/Icon'
import { copyText } from '@/lib/clipboard'
import { BodyView, HeadBlock, KeyValueTable } from '../network/parts'
import { PairTable } from './PairTable'
import { usePicker } from '../compare/pickerStore'

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']
type ReqTab = 'params' | 'headers' | 'cookies' | 'body' | 'raw'
type RespTab = 'body' | 'headers' | 'raw' | 'sent'

function RequestEditor({ item }: { item: ReplayItem }) {
  const { setDraft, send } = useReplay()
  const d = item.draft
  const id = item.replay.id
  const [tab, setTab] = useState<ReqTab>('headers')
  const [raw, setRaw] = useState('')
  const update = (patch: Partial<ReplayRequestSnapshot>) => setDraft(id, { ...d, ...patch })

  // Refresh the raw view whenever it is (re)opened or the attempt/replay changes.
  useEffect(() => {
    if (tab === 'raw') setRaw(formatRawRequest(d))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, item.selectedAttemptId, id])

  const params = useMemo(() => paramsOf(d.url), [d.url])
  const cookies = useMemo(() => getHeaders(d.headers, 'cookie').flatMap(parseCookieHeader), [d.headers])
  const contentType = getHeader(d.headers, 'content-type')
  const scope = useUi((s) => s.scope)
  const outOfScope = hasScope(scope) && !isInScope(scope, d.url)

  const TABS: Array<[ReqTab, string, number | undefined]> = [
    ['params', 'Params', params.length || undefined],
    ['headers', 'Headers', d.headers.length || undefined],
    ['cookies', 'Cookies', cookies.length || undefined],
    ['body', 'Body', d.body ? 1 : undefined],
    ['raw', 'Raw', undefined]
  ]

  return (
    <div className="rp-pane">
      <div className="pane-title">Request</div>
      <div className="rp-line">
        <input
          className="select mono method"
          list="http-methods"
          value={d.method}
          onChange={(e) => update({ method: e.target.value.toUpperCase() })}
          spellCheck={false}
          aria-label="HTTP method"
        />
        <datalist id="http-methods">{METHODS.map((m) => <option key={m} value={m} />)}</datalist>
        <input className="input mono grow" value={d.url} spellCheck={false} onChange={(e) => update({ url: e.target.value })} aria-label="URL" />
        <button className="btn primary" disabled={item.sending} onClick={() => void send(id)} title="Send (⌘↵)">
          {item.sending ? 'Sending…' : <>Send <Icon name="send" size={12} /></>}
        </button>
        <button className="btn" disabled={item.sending} onClick={() => openReplayAs(id)} title="Send this request once per identity and compare the responses">
          Replay As…
        </button>
        <button className="btn" disabled={item.sending} onClick={() => openIntruder(id)} title="Send this request repeatedly with a list of payloads">
          Intruder…
        </button>
      </div>
      {outOfScope && (
        <div className="scope-warning">
          <span className="badge out">OUT OF SCOPE</span> This host is not in the project's scope. Only send requests to systems you are authorized to test.
        </div>
      )}
      <div className="insp-tabs">
        {TABS.map(([t, label, n]) => (
          <button key={t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>
            {label}
            {n !== undefined && <span className="tab-n">{n}</span>}
          </button>
        ))}
      </div>
      <div className="rp-editor">
        {tab === 'params' && <PairTable rows={params} onChange={(rows) => update({ url: withParams(d.url, rows) })} namePlaceholder="Parameter" />}
        {tab === 'headers' && <PairTable rows={d.headers} onChange={(rows) => update({ headers: rows as Header[] })} namePlaceholder="Header" />}
        {tab === 'cookies' && (
          <PairTable
            rows={cookies}
            namePlaceholder="Cookie"
            onChange={(rows) => update({ headers: setHeader(d.headers, 'Cookie', rows.filter(([k]) => k).length ? buildCookieHeader(rows.filter(([k]) => k)) : null) })}
          />
        )}
        {tab === 'body' && (
          <>
            <textarea className="textarea full-area" value={d.body} spellCheck={false} onChange={(e) => update({ body: e.target.value })} placeholder="Request body" />
            <div className="muted small pad-x">{contentType ?? 'No Content-Type header'} · {d.body.length} chars · Content-Length is recalculated on send</div>
          </>
        )}
        {tab === 'raw' && (
          <textarea
            className="textarea full-area"
            value={raw}
            spellCheck={false}
            onChange={(e) => {
              setRaw(e.target.value)
              setDraft(id, parseRawRequest(e.target.value, d.url))
            }}
          />
        )}
      </div>
    </div>
  )
}

const VERDICT: Record<Verdict, string> = { baseline: 'Baseline', same: 'Same', different: 'Different', error: 'Failed' }

/** Replay As results: one row per identity, each compared with the first (baseline). */
function IdentityMatrix({ item, attempt }: { item: ReplayItem; attempt: ReplayAttempt }) {
  const { selectAttempt } = useReplay()
  const setPair = usePicker((s) => s.setPair)
  const showWorkspace = useUi((s) => s.showWorkspace)
  const run = item.attempts.filter((a) => a.identity && a.identity.runId === attempt.identity?.runId)
  const rows = identityMatrix(run)
  const base = run[0]
  const compare = (a: ReplayAttempt) => {
    setPair({ kind: 'attempt', replayId: item.replay.id, attemptId: base.id }, { kind: 'attempt', replayId: item.replay.id, attemptId: a.id })
    showWorkspace('replay', 'compare')
  }
  return (
    <div className="id-matrix">
      <div className="pane-title">
        Replay As · {run.length} identit{run.length === 1 ? 'y' : 'ies'}
        <span className="muted mono">{new Date(base.sentAt).toLocaleTimeString()}</span>
        <span className="grow" />
        <button className="btn sm ghost" onClick={() => saveIdentityRun(item, base.identity!.runId)} title="Save this comparison to the Notebook">
          Save comparison…
        </button>
      </div>
      <table className="grid">
        <tbody>
          {rows.map(({ attempt: a, verdict, changes, statusChanged }) => {
            const r = a.response
            const cls = !r ? 's-err' : r.status >= 500 ? 's-5xx' : r.status >= 400 ? 's-4xx' : r.status >= 300 ? 's-3xx' : 's-2xx'
            const detail =
              verdict === 'different' ? (statusChanged ? 'status differs' : `${changes} change${changes === 1 ? '' : 's'}`) : verdict === 'error' ? a.error : ''
            return (
              <tr key={a.id} className={`${cls}${a.id === attempt.id ? ' selected' : ''}`} onClick={() => selectAttempt(item.replay.id, a.id)}>
                <td className="im-who">
                  <span className="dot" style={{ background: a.identity!.color }} />
                  {a.identity!.name}
                </td>
                <td className="c-status">{r ? r.status : 'ERR'}</td>
                <td className="im-num">{r ? formatBytes(r.size) : ''}</td>
                <td className="im-num">{formatDuration(a.durationMs)}</td>
                <td>
                  <span
                    className={`verdict v-${verdict}`}
                    title={verdict === 'same' ? 'Same status and body as the baseline — check whether this identity should have access.' : undefined}
                  >
                    {VERDICT[verdict]}
                  </span>
                  {detail && <span className="muted small"> {detail}</span>}
                </td>
                <td className="im-creds muted small" title={describeAuth(a.identity!)}>{describeAuth(a.identity!)}</td>
                <td className="im-act">
                  {verdict !== 'baseline' && r && base.response && (
                    <button className="btn sm ghost" onClick={(e) => (e.stopPropagation(), compare(a))} title="Compare with the baseline">
                      Compare
                    </button>
                  )}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

function ResponseViewer({ item, attempt }: { item: ReplayItem; attempt: ReplayAttempt | undefined }) {
  const [tab, setTab] = useState<RespTab>('body')
  const [pretty, setPretty] = useState(true)
  const matrix = attempt?.identity ? <IdentityMatrix item={item} attempt={attempt} /> : null
  const activeTab = tab === 'sent' && !attempt?.identity ? 'body' : tab
  if (!attempt) return <div className="rp-pane"><div className="pane-title">Response</div><div className="panel-empty">Send the request to see a response.</div></div>
  if (attempt.error || !attempt.response) {
    return (
      <div className="rp-pane">
        {matrix}
        <div className="pane-title">Response</div>
        <div className="notice err">Request failed after {formatDuration(attempt.durationMs)}: {attempt.error}</div>
      </div>
    )
  }
  const r = attempt.response
  const head = [`${r.httpVersion} ${r.status}${r.statusText ? ` ${r.statusText}` : ''}`, ...r.headers.map(([k, v]) => `${k}: ${v}`)].join('\n')
  const cls = r.status >= 500 ? 's-5xx' : r.status >= 400 ? 's-4xx' : r.status >= 300 ? 's-3xx' : 's-2xx'
  return (
    <div className="rp-pane">
      {matrix}
      <div className="pane-title">
        {attempt.identity ? (
          <>
            Response as <span className="dot" style={{ background: attempt.identity.color }} /> <span className="rp-as">{attempt.identity.name}</span>
          </>
        ) : (
          'Response'
        )}
        <span className={`insp-status ${cls}`}>{r.status} {r.statusText}</span>
        <span className="muted mono">{formatBytes(r.size)} · {formatDuration(attempt.durationMs)}</span>
        <span className="grow" />
        <button className="btn sm ghost" onClick={() => saveAttempt(item, attempt)} title="Save this attempt to the Notebook">
          Save…
        </button>
      </div>
      <div className="insp-tabs">
        {(attempt.identity ? (['body', 'headers', 'raw', 'sent'] as RespTab[]) : (['body', 'headers', 'raw'] as RespTab[])).map((t) => (
          <button key={t} className={activeTab === t ? 'on' : ''} onClick={() => setTab(t)} title={t === 'sent' ? 'The exact request sent with this identity’s credentials' : undefined}>
            {t === 'sent' ? 'Sent request' : t[0].toUpperCase() + t.slice(1)}
            {t === 'headers' && <span className="tab-n">{r.headers.length}</span>}
          </button>
        ))}
      </div>
      <div className="pane-scroll">
        {activeTab === 'body' && (
          <>
            {r.truncated && <div className="notice">Body truncated for storage ({formatBytes(r.size)} total).</div>}
            <BodyView text={r.body} mime={r.mimeType} pretty={pretty} onPretty={setPretty} label="Response body" />
          </>
        )}
        {activeTab === 'headers' && <KeyValueTable rows={r.headers} />}
        {activeTab === 'sent' && <HeadBlock text={formatRawRequest(attempt.request)} />}
        {activeTab === 'raw' && (
          <>
            <HeadBlock text={head} />
            <pre className="code selectable">{r.body}</pre>
          </>
        )}
      </div>
    </div>
  )
}

function Attempts({ item }: { item: ReplayItem }) {
  const { selectAttempt } = useReplay()
  const setPair = usePicker((s) => s.setPair)
  const [checked, setChecked] = useState<string[]>([])
  const showWorkspace = useUi((s) => s.showWorkspace)
  const compare = (a: ReplayAttempt, b: ReplayAttempt) => {
    setPair({ kind: 'attempt', replayId: item.replay.id, attemptId: a.id }, { kind: 'attempt', replayId: item.replay.id, attemptId: b.id })
    showWorkspace('replay', 'compare')
  }
  const byId = (id: string) => item.attempts.find((a) => a.id === id)!
  const toggle = (id: string) => setChecked((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c, id].slice(-2)))
  const idx = item.attempts.findIndex((a) => a.id === item.selectedAttemptId)
  const prev = idx > 0 ? item.attempts[idx - 1] : undefined

  return (
    <div className="attempts">
      <div className="pane-title">
        History
        <span className="grow" />
        <button className="btn sm" disabled={checked.length !== 2} onClick={() => compare(byId(checked[0]), byId(checked[1]))}>Compare selected</button>
        <button className="btn sm" disabled={!prev} onClick={() => prev && compare(prev, item.attempts[idx])} title="Compare the selected attempt with the one before it">
          vs previous
        </button>
      </div>
      <div className="attempt-list">
        {item.attempts.length === 0 && <div className="muted pad">No attempts yet.</div>}
        {item.attempts.map((a) => {
          const s = attemptSummary(a)
          const cls = !a.response ? 's-err' : a.response.status >= 500 ? 's-5xx' : a.response.status >= 400 ? 's-4xx' : a.response.status >= 300 ? 's-3xx' : 's-2xx'
          return (
            <div key={a.id} className={`attempt ${cls}${a.id === item.selectedAttemptId ? ' selected' : ''}`} onClick={() => selectAttempt(item.replay.id, a.id)} title={new Date(a.sentAt).toLocaleString()}>
              <input type="checkbox" checked={checked.includes(a.id)} onClick={(e) => e.stopPropagation()} onChange={() => toggle(a.id)} aria-label={`Select ${s.label} for compare`} />
              <span className="an">{s.label}</span>
              <span className="c-status">{s.status}</span>
              {a.identity ? (
                <span className="attempt-as" title={`Replay As · ${describeAuth(a.identity)}`}>
                  <span className="dot" style={{ background: a.identity.color }} />
                  {a.identity.name}
                </span>
              ) : (
                <span className="c-method m-other">{a.request.method}</span>
              )}
              <span className="grow" />
              <span className="c-size">{s.size === undefined ? '' : formatBytes(s.size)}</span>
              <span className="c-time">{formatDuration(s.durationMs)}</span>
            </div>
          )
        })}
      </div>
    </div>
  )
}

export function ReplayView({ lead }: { lead?: ReactNode }) {
  const { items, activeId, setActive, remove, rename, send } = useReplay()
  const workspaceTab = useUi((s) => s.workspaceTab)
  const item = items.find((i) => i.replay.id === activeId)

  useEffect(() => {
    if (workspaceTab !== 'replay') return
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && activeId) {
        e.preventDefault()
        void send(activeId)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [workspaceTab, activeId, send])

  if (!items.length) {
    return (
      <div className="replay-view">
        <div className="rp-tabs">{lead}</div>
        <div className="panel-empty">
          <div>
            <p style={{ color: 'var(--text)', margin: '0 0 6px' }}>Nothing to replay yet</p>
            <p className="muted" style={{ margin: '0 0 12px' }}>Right-click a request in Traffic and choose <b>Send to Repeater</b>, or press <span className="kbd">⇧⌘R</span> with one selected.</p>
            <button className="btn" onClick={() => void newBlankReplay()}>New blank request</button>
          </div>
        </div>
      </div>
    )
  }

  const attempt = item?.attempts.find((a) => a.id === item.selectedAttemptId)
  return (
    <div className="replay-view">
      <div className="rp-tabs">
        {lead && <div className="rp-lead">{lead}</div>}
        {items.map((i) => (
          <div key={i.replay.id} className={`rp-tab${i.replay.id === activeId ? ' on' : ''}`} onClick={() => setActive(i.replay.id)}>
            <input
              className="rp-name"
              value={i.replay.name}
              onChange={(e) => rename(i.replay.id, e.target.value)}
              onFocus={() => setActive(i.replay.id)}
              size={Math.max(8, Math.min(26, i.replay.name.length))}
              spellCheck={false}
            />
            <button className="icon-btn sm" aria-label="Close replay tab" onClick={(e) => (e.stopPropagation(), remove(i.replay.id))}>
              <Icon name="close" size={10} />
            </button>
          </div>
        ))}
        <button className="icon-btn sm" onClick={() => void newBlankReplay()} aria-label="New replay tab"><Icon name="plus" size={12} /></button>
        <span className="grow" />
        {item && (
          <button className="btn sm ghost" onClick={() => copyText(formatRawRequest(item.draft), 'Request copied')}>
            <Icon name="copy" size={11} /> Copy request
          </button>
        )}
      </div>
      {item && (
        <div className="rp-body">
          <div className="rp-left">
            <RequestEditor item={item} />
            <Attempts item={item} />
          </div>
          <ResponseViewer item={item} attempt={attempt} />
        </div>
      )}
    </div>
  )
}
