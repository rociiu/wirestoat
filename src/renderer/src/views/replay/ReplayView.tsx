import { WrappingInput } from '@/components/WrappingInput'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import type { ReplayAttempt, ReplayRequestSnapshot, RequestTarget, TransportOptions } from '@shared/types'
import { attemptSummary } from '@shared/replay'
import { describeAuth, identityMatrix, type Verdict } from '@shared/identity'
import { saveAttempt, saveIdentityRun } from '@/lib/evidence'
import { formatRawRequest, toCurl, toFetch, toFfuf, toPythonRequests } from '@shared/http'
import { RequestFields } from '@/components/request/RequestFields'
import { useEnv } from '@/envStore'
import { useSequences } from '@/sequenceStore'
import { formatBytes, formatDuration } from '@shared/format'
import { ipcMessage, newBlankReplay, openReplayAs, useReplay, type ReplayItem } from '@/replayStore'
import { isCurrentProject, projectGeneration } from '@/lib/projectGeneration'
import { openIntruder } from '@/intruderStore'
import { useUi } from '@/store'
import { hasScope, isInScope } from '@shared/scope'
import { Icon } from '@/components/Icon'
import { useMenu, type MenuItem } from '@/components/Menu'
import { copyText } from '@/lib/clipboard'
import { clickableRowProps } from '@/lib/a11y'
import { formatShortcut } from '@/lib/theme'
import { BodyView, HeadBlock, KeyValueTable } from '../network/parts'
import { usePicker } from '../compare/pickerStore'

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']
type RespTab = 'body' | 'headers' | 'raw' | 'sent'

function RequestEditor({ item }: { item: ReplayItem }) {
  const { setDraft, send, sendParallel, cancel } = useReplay()
  const burstMenu = useMenu()
  const sequences = useSequences((s) => s.sequences)
  const d = item.draft
  const id = item.replay.id
  const scope = useUi((s) => s.scope)
  const outOfScope = hasScope(scope) && !d.url.includes('{{') && !isInScope(scope, d.url)
  const update = (patch: Partial<ReplayRequestSnapshot>) => setDraft(id, { ...d, ...patch })
  const [showTransport, setShowTransport] = useState(false)

  const opts: TransportOptions = d.options ?? {}
  const setOpt = (patch: Partial<TransportOptions>) => {
    const next = { ...opts, ...patch }
    const hasAny =
      next.followRedirects ||
      next.ignoreTlsErrors ||
      next.http2 ||
      next.rawWire ||
      next.timeoutMs !== undefined ||
      !!next.preRequestSequenceId ||
      !!next.refreshSequenceId
    update({ options: hasAny ? next : undefined })
  }

  const pinCurrentTarget = () => {
    try {
      const u = new URL(d.url)
      const protocol = u.protocol === 'http:' ? 'http:' : 'https:'
      const port = u.port ? Number(u.port) : undefined
      update({ target: { protocol, host: u.hostname, ...(port ? { port } : {}) } })
      setShowTransport(true)
    } catch {
      update({ target: { protocol: 'https:', host: '' } })
      setShowTransport(true)
    }
  }

  const setTarget = (patch: Partial<RequestTarget> | null) => {
    if (!patch) return update({ target: undefined })
    const cur: RequestTarget = d.target ?? { protocol: 'https:', host: '' }
    update({ target: { ...cur, ...patch } })
  }

  const preSeq = sequences.find((s) => s.id === opts.preRequestSequenceId)
  const refreshSeq = sequences.find((s) => s.id === opts.refreshSequenceId)
  const activeBadges = [
    d.target?.host ? `Target: ${d.target.host}${d.target.port ? `:${d.target.port}` : ''}` : null,
    opts.rawWire ? 'Raw wire' : null,
    opts.http2 ? 'HTTP/2' : null,
    opts.followRedirects ? 'Redirects' : null,
    opts.ignoreTlsErrors ? 'Ignore TLS' : null,
    preSeq ? `Pre→${preSeq.name}` : null,
    refreshSeq ? `401→${refreshSeq.name}` : null
  ].filter(Boolean)

  return (
    <div className="rp-pane">
      <div className="pane-title">
        Request
        <span className="grow" />
        <button
          className={`btn xs ghost rp-transport-btn${showTransport || activeBadges.length ? ' active' : ''}`}
          onClick={() => setShowTransport((v) => !v)}
          title={activeBadges.length ? activeBadges.join(' · ') : 'Configure connection target (Host-header decoupling), HTTP/2, redirects, and TLS'}
        >
          <span className="ellipsis">{activeBadges.length ? activeBadges.join(' · ') : 'Target & Transport'}</span>
        </button>
      </div>
      <div className="rp-line">
        <div className="rp-target">
          <input
            className="select mono method"
            list="http-methods"
            value={d.method}
            onChange={(e) => update({ method: e.target.value.toUpperCase() })}
            spellCheck={false}
            aria-label="HTTP method"
          />
          <datalist id="http-methods">{METHODS.map((m) => <option key={m} value={m} />)}</datalist>
          <WrappingInput className="input mono grow" value={d.url} spellCheck={false} onChange={(text) => update({ url: text })} aria-label="URL" />
        </div>
        <div className="rp-actions">
          {item.sending ? (
            <button className="btn danger" onClick={() => cancel(id)} title="Abort in-flight request">
              <Icon name="stop" size={12} /> Stop
            </button>
          ) : (
            <button className="btn primary" onClick={() => void send(id)} title="Send (⌘↵)">
              Send <Icon name="send" size={12} />
            </button>
          )}
          <button
            className="btn"
            disabled={item.sending}
            onClick={(e) => burstMenu.openBelow(e.currentTarget)}
            title="Send multiple concurrent copies in parallel (for concurrency / race-condition testing)"
          >
            Burst ▾
          </button>
          {burstMenu.node([
            { heading: 'Parallel burst (in-scope)' },
            { label: 'Send 5× in parallel', onClick: () => void sendParallel(id, 5) },
            { label: 'Send 10× in parallel', onClick: () => void sendParallel(id, 10) },
            { label: 'Send 20× in parallel', onClick: () => void sendParallel(id, 20) }
          ])}
          <button className="btn" disabled={item.sending} onClick={() => openReplayAs(id)} title="Send this request once per identity and compare the responses">
            Replay As…
          </button>
          <button className="btn" disabled={item.sending} onClick={() => openIntruder(id)} title="Send this request repeatedly with a list of payloads">
            Intruder…
          </button>
        </div>
      </div>
      {showTransport && (
        <div className="rp-transport">
          <div className="rp-transport-row">
            <span className="muted small">Target:</span>
            {d.target ? (
              <>
                <select
                  className="select sm"
                  value={d.target.protocol}
                  onChange={(e) => setTarget({ protocol: e.target.value as 'http:' | 'https:' })}
                  aria-label="Target protocol"
                >
                  <option value="https:">https</option>
                  <option value="http:">http</option>
                </select>
                <input
                  className="input sm mono"
                  style={{ width: 170 }}
                  placeholder="target.example.com"
                  value={d.target.host}
                  spellCheck={false}
                  onChange={(e) => setTarget({ host: e.target.value.trim() })}
                  aria-label="Target host"
                />
                <input
                  className="input sm mono"
                  style={{ width: 68 }}
                  type="number"
                  min={1}
                  max={65535}
                  placeholder={d.target.protocol === 'https:' ? '443' : '80'}
                  value={d.target.port ?? ''}
                  onChange={(e) => setTarget({ port: e.target.value ? Number(e.target.value) : undefined })}
                  aria-label="Target port"
                />
                <button className="btn xs ghost" onClick={() => setTarget(null)} title="Use URL host as connection target">
                  Unpin
                </button>
              </>
            ) : (
              <button className="btn xs" onClick={pinCurrentTarget} title="Pin TCP/TLS destination separately from the Host header (for Host-header injection & vhost fuzzing)">
                Pin target (decouple Host header)
              </button>
            )}
            <span className="grow" />
            <label className="check-sm" title="Raw TCP/TLS HTTP/1.1 socket: preserves exact un-normalized path (/../), header casing/order, and hop-by-hop headers">
              <input type="checkbox" checked={!!opts.rawWire} onChange={(e) => setOpt({ rawWire: e.target.checked, ...(e.target.checked ? { http2: false } : {}) })} /> Raw wire
            </label>
            <label className="check-sm" title="Send over HTTP/2 (TLS ALPN h2)">
              <input type="checkbox" checked={!!opts.http2} onChange={(e) => setOpt({ http2: e.target.checked, ...(e.target.checked ? { rawWire: false } : {}) })} /> HTTP/2
            </label>
            <label className="check-sm" title="Follow 3xx redirects (strips credentials on cross-origin hops)">
              <input type="checkbox" checked={!!opts.followRedirects} onChange={(e) => setOpt({ followRedirects: e.target.checked })} /> Redirects
            </label>
            <label className="check-sm" title="Ignore self-signed / expired / mismatched TLS certificates">
              <input type="checkbox" checked={!!opts.ignoreTlsErrors} onChange={(e) => setOpt({ ignoreTlsErrors: e.target.checked })} /> Ignore TLS
            </label>
            {sequences.length > 0 && (
              <>
                <label className="check-sm" title="Run a sequence before every send to fetch fresh CSRF tokens or nonces into Environment variables">
                  Before send
                  <select
                    className="select sm"
                    value={opts.preRequestSequenceId ?? ''}
                    onChange={(e) => setOpt({ preRequestSequenceId: e.target.value || undefined })}
                  >
                    <option value="">No macro</option>
                    {sequences.map((s) => (
                      <option key={s.id} value={s.id}>
                        Run “{s.name}”
                      </option>
                    ))}
                  </select>
                </label>
                <label className="check-sm" title="If this request returns HTTP 401, automatically run a sequence to refresh env variables and retry once">
                  On 401
                  <select
                    className="select sm"
                    value={opts.refreshSequenceId ?? ''}
                    onChange={(e) => setOpt({ refreshSequenceId: e.target.value || undefined })}
                  >
                    <option value="">No macro</option>
                    {sequences.map((s) => (
                      <option key={s.id} value={s.id}>
                        Run “{s.name}”
                      </option>
                    ))}
                  </select>
                </label>
              </>
            )}
          </div>
        </div>
      )}
      {outOfScope && (
        <div className="scope-warning">
          <span className="badge out">OUT OF SCOPE</span> This host is not in the project's scope. Only send requests to systems you are authorized to test.
        </div>
      )}
      <RequestFields value={d} onChange={(r) => setDraft(id, r)} resetKey={`${id}:${item.selectedAttemptId}:${item.restoreSeq}`} />
    </div>
  )
}

const VERDICT: Record<Verdict, string> = { baseline: 'Baseline', same: 'Same', different: 'Different', error: 'Failed', inconclusive: 'Inconclusive' }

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
    showWorkspace('compare')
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
              verdict === 'different' ? (statusChanged ? 'status differs' : 'body differs') : verdict === 'inconclusive' ? 'Incomplete response body' : verdict === 'error' ? a.error : ''
            return (
              <tr key={a.id} className={`${cls}${a.id === attempt.id ? ' selected' : ''}`} onClick={() => selectAttempt(item.replay.id, a.id)} {...clickableRowProps(() => selectAttempt(item.replay.id, a.id))}>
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
        <span className="muted mono">{r.httpVersion} · {formatBytes(r.size)} · {formatDuration(attempt.durationMs)}</span>
        <button className="btn sm ghost rp-pane-end" onClick={() => saveAttempt(item, attempt)} title="Save this attempt to the Notebook">
          Save…
        </button>
      </div>
      {(r.redirects?.length || attempt.appliedRules?.length) ? (
        <div className="rp-meta-banner">
          {r.redirects?.length ? (
            <span className="muted small mono" aria-description={r.redirects.map((h) => `${h.status} ${h.url} → ${h.location ?? ''}`).join('\n')}>
              Followed {r.redirects.length} redirect{r.redirects.length === 1 ? '' : 's'}: {r.redirects.map((h) => h.status).join(' → ')} → {r.status}
            </span>
          ) : null}
          {attempt.appliedRules?.length ? (
            <span className="tag" aria-description={attempt.appliedRules.join('\n')}>
              Rules: {attempt.appliedRules.join(', ')}
            </span>
          ) : null}
        </div>
      ) : null}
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
            <BodyView text={r.body} bodyBase64={r.bodyBase64} mime={r.mimeType} pretty={pretty} onPretty={setPretty} label="Response body" />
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
    showWorkspace('compare')
  }
  const validChecked = checked.filter((id) => item.attempts.some((a) => a.id === id))
  const byId = (id: string) => item.attempts.find((a) => a.id === id)
  const toggle = (id: string) => setChecked((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c.filter((x) => item.attempts.some((a) => a.id === x)), id].slice(-2)))
  const idx = item.attempts.findIndex((a) => a.id === item.selectedAttemptId)
  const prev = idx > 0 ? item.attempts[idx - 1] : undefined

  return (
    <div className="attempts">
      <div className="pane-title">
        History
        <span className="grow" />
        <button
          className="btn sm"
          disabled={validChecked.length !== 2}
          onClick={() => {
            const a = byId(validChecked[0])
            const b = byId(validChecked[1])
            if (a && b) compare(a, b)
          }}
        >
          Compare selected
        </button>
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
            <div key={a.id} className={`attempt ${cls}${a.id === item.selectedAttemptId ? ' selected' : ''}`} onClick={() => selectAttempt(item.replay.id, a.id)} {...clickableRowProps(() => selectAttempt(item.replay.id, a.id))} title={new Date(a.sentAt).toLocaleString()}>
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

/** Repeater's environment: the project's `{{variables}}`. */
function EnvChip() {
  const vars = useEnv((s) => s.vars)
  const openSettings = useUi((s) => s.openSettings)
  const n = vars.filter((v) => v.enabled && v.name).length
  return (
    <button className="btn sm ghost" onClick={() => openSettings('environment')} title="Variables you can use as {{name}} in requests">
      Environment: {n ? `${n} variable${n === 1 ? '' : 's'}` : 'none'}
    </button>
  )
}

function CopyRequestMenu({ req }: { req: ReplayRequestSnapshot }) {
  const menu = useMenu()
  const items: MenuItem[] = [
    { label: 'Copy Raw Request', onClick: () => copyText(formatRawRequest(req), 'Request copied') },
    { label: 'Copy as cURL', onClick: () => copyText(toCurl(req), 'cURL copied') },
    { label: 'Copy as Python (requests)', onClick: () => copyText(toPythonRequests(req), 'Python snippet copied') },
    { label: 'Copy as fetch', onClick: () => copyText(toFetch(req), 'fetch snippet copied') },
    { label: 'Copy as ffuf', onClick: () => copyText(toFfuf(req), 'ffuf command copied') }
  ]
  return (
    <>
      <button className="btn sm ghost" onClick={(e) => menu.openBelow(e.currentTarget)}>
        <Icon name="copy" size={11} /> Copy as…
      </button>
      {menu.node(items)}
    </>
  )
}

export function ReplayView({ lead }: { lead?: ReactNode }) {
  const { items, activeId, setActive, remove, rename, send, add } = useReplay()
  const workspaceTab = useUi((s) => s.workspaceTab)
  const openDialog = useUi((s) => s.openDialog)
  const notify = useUi((s) => s.notify)
  const item = items.find((i) => i.replay.id === activeId)
  const importOpenApi = () => {
    const gen = projectGeneration()
    void window.wirestoat.replay
      .importOpenApi()
      .then((res) => {
        if (!res || !isCurrentProject(gen)) return
        for (const r of res.replays) add(r)
        notify(`Imported ${res.replays.length} OpenAPI operation(s)`, 'success')
      })
      .catch((e) => isCurrentProject(gen) && notify(ipcMessage(e), 'error'))
  }

  useEffect(() => {
    if (workspaceTab !== 'replay') return
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return
      const ui = useUi.getState()
      if (ui.dialog || ui.paletteOpen || ui.overlays > 0 || ui.busy) return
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
            <p className="muted" style={{ margin: '0 0 12px' }}>Right-click a request in Traffic and choose <b>Send to Repeater</b>, or press <span className="kbd">{formatShortcut('⇧⌘R')}</span> with one selected.</p>
            <div style={{ display: 'flex', gap: 8, justifyContent: 'center' }}>
              <button className="btn" onClick={() => void newBlankReplay()}>New blank request</button>
              <button className="btn" onClick={() => openDialog({ kind: 'importCurl' })}>Import cURL…</button>
              <button className="btn" onClick={importOpenApi}>Import OpenAPI…</button>
            </div>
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
          <div key={i.replay.id} className={`rp-tab${i.replay.id === activeId ? ' on' : ''}`} onClick={() => setActive(i.replay.id)} {...clickableRowProps(() => setActive(i.replay.id))}>
            <input
              className="rp-name"
              aria-description={i.replay.name}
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
        <button className="btn sm ghost" onClick={() => openDialog({ kind: 'importCurl' })} title="Import a cURL command as a new Repeater tab">
          Import cURL…
        </button>
        <button className="btn sm ghost" onClick={importOpenApi} title="Import OpenAPI 3.x or Swagger 2.0 JSON into Repeater tabs">
          Import OpenAPI…
        </button>
        <EnvChip />
        {item && <CopyRequestMenu req={item.draft} />}
      </div>
      {item && (
        <div className="rp-body">
          <div className="rp-left">
            <RequestEditor item={item} />
            <Attempts key={item.replay.id} item={item} />
          </div>
          <ResponseViewer item={item} attempt={attempt} />
        </div>
      )}
    </div>
  )
}
