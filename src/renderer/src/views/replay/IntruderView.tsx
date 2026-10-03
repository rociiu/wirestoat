import { useEffect, useMemo, useRef, useState } from 'react'
import type { IntruderResult } from '@shared/types'
import { formatRawRequest } from '@shared/http'
import { formatBytes, formatDuration, formatAge } from '@shared/format'
import { hasScope, isInScope } from '@shared/scope'
import { substitute } from '@shared/env'
import {
  addMark,
  ATTACK_MODES,
  clearMarkers,
  countPositions,
  jobCount,
  MAX_PAYLOADS,
  parsePayloads,
  PAYLOAD_PRESETS,
  summarizeResults,
  type AttackMode
} from '@shared/intruder'
import { useUi } from '@/store'
import { useReplay } from '@/replayStore'
import { useIntruder } from '@/intruderStore'
import { createReplayFrom } from '@/replayStore'
import { useEnv } from '@/envStore'
import { addToScope } from '@/lib/actions'
import { copyText } from '@/lib/clipboard'
import { Icon } from '@/components/Icon'
import { BodyView, HeadBlock } from '../network/parts'

/**
 * If nothing is marked yet, bracket a sensible default in the request line only:
 * the first query-string value, else a trailing path id like `/orders/1001`.
 */
function suggestMarker(raw: string): string {
  if (countPositions(raw) > 0) return raw
  const nl = raw.indexOf('\n')
  const line = nl === -1 ? raw : raw.slice(0, nl)
  const rest = nl === -1 ? '' : raw.slice(nl)
  let marked = line.replace(/([?&][^=&\s]+=)([^&\s#]+)/, (_m, lead, val) => `${lead}§${val}§`)
  if (marked === line) marked = line.replace(/\/([^/\s?]+)(\?\S*)?(\s+HTTP\/[\d.]+)?$/, (_m, seg, q = '', ver = '') => `/§${seg}§${q}${ver}`)
  return marked + rest
}

function statusClass(r: IntruderResult): string {
  if (r.error) return 's-err'
  const s = r.response?.status ?? 0
  return s >= 500 ? 's-5xx' : s >= 400 ? 's-4xx' : s >= 300 ? 's-3xx' : 's-2xx'
}

/** Full-page Intruder: Request + Positions, mode, per-position Payloads, Options, then streamed Results. */
export function IntruderView() {
  const scope = useUi((s) => s.scope)
  const showWorkspace = useUi((s) => s.showWorkspace)
  const env = useEnv((s) => s.vars)
  const { replayId, running, results, total, selectedId, error, start, stop, select, loadedRunId, seed, clearSeed, runs, openRun, deleteRun } =
    useIntruder()
  const item = useReplay((s) => s.items.find((i) => i.replay.id === replayId))

  const [template, setTemplate] = useState('')
  const [mode, setMode] = useState<AttackMode>('sniper')
  /** One payload block per position; sniper uses only block 0. */
  const [payloadTexts, setPayloadTexts] = useState<string[]>([''])
  const [encode, setEncode] = useState(true)
  const [delayMs, setDelayMs] = useState(0)
  const [pretty, setPretty] = useState(true)
  const [showHistory, setShowHistory] = useState(false)
  const taRef = useRef<HTMLTextAreaElement>(null)
  const [sel, setSel] = useState<[number, number]>([0, 0])

  // Keep the run history current whenever the Intruder view is shown.
  useEffect(() => {
    void useIntruder.getState().loadRuns()
  }, [])

  // Load the request's raw text (with a suggested position) whenever the target changes.
  useEffect(() => {
    if (item && !useIntruder.getState().seed) setTemplate(suggestMarker(formatRawRequest(item.draft)))
  }, [replayId]) // eslint-disable-line react-hooks/exhaustive-deps

  // Reloading a saved run seeds the whole editor from its stored config.
  useEffect(() => {
    if (!seed) return
    setTemplate(seed.rawTemplate)
    setMode(seed.mode)
    setPayloadTexts(seed.lists.length ? seed.lists.map((l) => l.join('\n')) : [''])
    setEncode(seed.encode)
    setDelayMs(seed.delayMs)
    clearSeed()
  }, [seed, clearSeed])

  const baseUrl = item?.draft.url ?? ''
  const positions = countPositions(template)

  // Keep one payload block per position for pitchfork / cluster bomb.
  useEffect(() => {
    if (mode === 'sniper') return
    setPayloadTexts((prev) => {
      if (prev.length === positions) return prev
      const next = prev.slice(0, Math.max(1, positions))
      while (next.length < positions) next.push('')
      return next
    })
  }, [positions, mode])

  const perPosition = mode !== 'sniper' && positions > 1
  const lists = useMemo(() => payloadTexts.map((t) => parsePayloads(t)), [payloadTexts])
  const planned = jobCount(mode, positions, lists)
  const summary = useMemo(() => summarizeResults(results), [results])
  const selected = results.find((r) => r.id === selectedId)

  const checkUrl = useMemo(() => substitute(baseUrl, new Map(env.filter((v) => v.enabled).map((v) => [v.name, v.value])), new Set()), [baseUrl, env])
  const host = useMemo(() => {
    try {
      return new URL(checkUrl).host
    } catch {
      return null
    }
  }, [checkUrl])
  const blocked = !host ? 'url' : !hasScope(scope) ? 'noscope' : !isInScope(scope, checkUrl) ? 'outscope' : null

  const mark = () => {
    const [a, b] = sel
    if (a !== b) setTemplate(addMark(template, a, b))
  }
  const setPayloadText = (i: number, text: string) => setPayloadTexts((prev) => prev.map((t, j) => (j === i ? text : t)))
  const applyPreset = (i: number, id: string) => {
    const preset = PAYLOAD_PRESETS.find((p) => p.id === id)
    if (!preset) return
    setPayloadText(i, (payloadTexts[i]?.trim() ? `${payloadTexts[i].replace(/\n*$/, '')}\n` : '') + preset.payloads.join('\n'))
  }
  const canStart = !blocked && positions >= 1 && planned > 0 && !running
  const run = () => replayId && void start(replayId, { rawTemplate: template, baseUrl, mode, lists, encode, delayMs })
  const newAttack = () => {
    useIntruder.getState().reset()
    if (item) setTemplate(suggestMarker(formatRawRequest(item.draft)))
    setPayloadTexts([''])
  }
  const done = results.length
  const pct = total ? Math.round((done / total) * 100) : 0

  if (!item) {
    return (
      <div className="intruder-view">
        <div className="view-head">
          <h2>Intruder</h2>
        </div>
        <div className="empty">
          Send a request to Intruder first. Right-click a request in Traffic and choose <b>Send to Intruder</b>, or open a Repeater tab and press <b>Intruder…</b>.
          <div style={{ marginTop: 12 }}>
            <button className="btn sm" onClick={() => showWorkspace('replay', 'requests')}>Go to Repeater</button>
          </div>
        </div>
      </div>
    )
  }

  const whyDisabled = blocked
    ? 'Fix scope / URL and mark a position'
    : positions < 1
      ? 'Mark at least one position'
      : planned < 1
        ? 'Add payloads'
        : 'Start attack'

  return (
    <div className="intruder-view">
      <div className="view-head">
        <h2>Intruder</h2>
        <span className="muted">{item.replay.name}</span>
        <span className="grow" />
        <button className={`btn sm ghost${showHistory ? ' active' : ''}`} onClick={() => setShowHistory((v) => !v)} title="Past runs">
          <Icon name="list" size={12} /> History{runs.length ? ` (${runs.length})` : ''}
        </button>
        {running ? (
          <button className="btn danger sm" onClick={stop}>
            <Icon name="stop" size={12} /> Stop
          </button>
        ) : (
          <button className="btn primary sm" disabled={!canStart} onClick={run} title={whyDisabled}>
            <Icon name="send" size={12} /> Start attack
          </button>
        )}
        {(running || done > 0) && (
          <div className="in-progress" title={`${done} of ${total}`}>
            <div className="in-bar"><div className="in-bar-fill" style={{ width: `${pct}%` }} /></div>
            <span className="muted small">{done} / {total}</span>
          </div>
        )}
      </div>

      {showHistory && (
        <div className="in-history">
          {runs.length === 0 ? (
            <span className="muted small pad">No saved runs yet. Completed and stopped runs are kept here.</span>
          ) : (
            runs.map((r) => (
              <div key={r.id} className={`in-history-row${r.id === loadedRunId ? ' selected' : ''}`}>
                <button className="in-history-open" onClick={() => void openRun(r.id)} title="Open this run">
                  <span className="mono grow">{r.name}</span>
                  <span className="tag">{r.mode}</span>
                  <span className="muted small">{r.count} req{r.status === 'stopped' ? ' · stopped' : ''}</span>
                  <span className="muted small">{formatAge(r.createdAt)}</span>
                </button>
                <button className="icon-btn sm" title="Delete run" onClick={() => void deleteRun(r.id)}>
                  <Icon name="trash" size={12} />
                </button>
              </div>
            ))
          )}
        </div>
      )}

      {loadedRunId && (
        <div className="in-loaded">
          <span className="grow">Viewing a saved run. Editing the request or payloads and starting will run a new attack.</span>
          <button className="btn sm" onClick={newAttack}>New attack from this request</button>
        </div>
      )}

      <div className="in-page">
        <div className="in-config">
          <section className="in-step">
            <div className="in-label">
              <span>Request &amp; positions</span>
              <span className={`in-pos ${positions >= 1 ? 'ok' : 'warn'}`}>
                {positions === 0 ? 'select text, then Mark' : `${positions} position${positions === 1 ? '' : 's'}`}
              </span>
            </div>
            <textarea
              ref={taRef}
              className="textarea mono in-template"
              value={template}
              spellCheck={false}
              onChange={(e) => setTemplate(e.target.value)}
              onSelect={(e) => setSel([e.currentTarget.selectionStart, e.currentTarget.selectionEnd])}
              aria-label="Request template"
            />
            <div className="in-tools">
              <button className="btn sm" disabled={sel[0] === sel[1]} onClick={mark} title="Wrap the selected text as an insertion point">Mark selection §</button>
              <button className="btn sm ghost" disabled={positions === 0} onClick={() => setTemplate(clearMarkers(template))}>Clear positions</button>
              <span className="grow" />
              <label className="check-sm" title="How payloads map onto the marked positions">
                Attack
                <select className="select sm" value={mode} onChange={(e) => setMode(e.target.value as AttackMode)} aria-label="Attack mode">
                  {ATTACK_MODES.map((m) => <option key={m.id} value={m.id} title={m.hint}>{m.label}</option>)}
                </select>
              </label>
            </div>
            <div className="muted small in-mode-hint">
              {ATTACK_MODES.find((m) => m.id === mode)?.hint}
              {positions >= 1 && <> · {planned.toLocaleString()} request{planned === 1 ? '' : 's'}{planned > MAX_PAYLOADS ? ` (capped at ${MAX_PAYLOADS})` : ''}</>}
            </div>
          </section>

          {perPosition ? (
            Array.from({ length: positions }, (_, i) => (
              <section className="in-step" key={i}>
                <div className="in-label">
                  <span>Payloads · position {i + 1}</span>
                  <span className="muted">{lists[i]?.length ?? 0} payload{(lists[i]?.length ?? 0) === 1 ? '' : 's'}</span>
                </div>
                <textarea className="textarea mono in-payloads" value={payloadTexts[i] ?? ''} spellCheck={false} onChange={(e) => setPayloadText(i, e.target.value)} placeholder="One payload per line" aria-label={`Payloads for position ${i + 1}`} />
                <div className="in-tools">
                  <select className="select sm" value="" onChange={(e) => (applyPreset(i, e.target.value), (e.target.value = ''))} aria-label="Add preset payloads">
                    <option value="">Add preset…</option>
                    {PAYLOAD_PRESETS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                  </select>
                  <button className="btn sm ghost" disabled={!payloadTexts[i]} onClick={() => setPayloadText(i, '')}>Clear</button>
                </div>
              </section>
            ))
          ) : (
            <section className="in-step">
              <div className="in-label">
                <span>Payloads</span>
                <span className="muted">{lists[0]?.length ?? 0} payload{(lists[0]?.length ?? 0) === 1 ? '' : 's'}</span>
              </div>
              <textarea className="textarea mono in-payloads" value={payloadTexts[0] ?? ''} spellCheck={false} onChange={(e) => setPayloadText(0, e.target.value)} placeholder="One payload per line" aria-label="Payloads" />
              <div className="in-tools">
                <select className="select sm" value="" onChange={(e) => (applyPreset(0, e.target.value), (e.target.value = ''))} aria-label="Add preset payloads">
                  <option value="">Add preset…</option>
                  {PAYLOAD_PRESETS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                </select>
                <button className="btn sm ghost" disabled={!payloadTexts[0]} onClick={() => setPayloadText(0, '')}>Clear</button>
              </div>
            </section>
          )}

          <section className="in-step">
            <div className="in-label"><span>Options</span></div>
            <div className="in-opts">
              <label className="check-sm" title="URL-encode each payload before inserting it">
                <input type="checkbox" checked={encode} onChange={(e) => setEncode(e.target.checked)} /> URL-encode payloads
              </label>
              <label className="check-sm" title="Pause between requests (politeness / rate limiting)">
                Delay
                <input className="input sm in-delay" type="number" min={0} max={5000} step={50} value={delayMs} onChange={(e) => setDelayMs(Number(e.target.value))} /> ms
              </label>
            </div>
          </section>

          {blocked && blocked !== 'url' && (
            <div className="scope-warning">
              <span className="grow">
                {blocked === 'noscope' ? 'No scope is set.' : `${host} is outside the project scope.`} Intruder sends many requests, so it only runs against in-scope hosts.
              </span>
              {host && <button className="btn sm" onClick={() => addToScope(host)}>Add {host}</button>}
            </div>
          )}
          {blocked === 'url' && <div className="scope-warning"><span className="grow">Enter a valid URL in the request first.</span></div>}
          {error && !running && <div className="scope-warning"><span className="grow">{error}</span></div>}
        </div>

        <div className="in-results">
          {results.length === 0 ? (
            <div className="empty"><div className="muted">Results appear here as the attack runs. Rows that stand out — a different status, a one-of-a-kind length or an unusually slow response — are highlighted. A highlight is a difference worth checking, not a confirmed finding.</div></div>
          ) : (
            <>
              <div className="in-table-wrap">
                <table className="in-table">
                  <thead>
                    <tr><th>#</th><th>Payload</th><th>Status</th><th>Length</th><th>Time</th><th>Difference</th></tr>
                  </thead>
                  <tbody>
                    {results.map((r) => (
                      <tr key={r.id} className={`${statusClass(r)}${r.id === selectedId ? ' selected' : ''}${summary.anomalies.has(r.id) ? ' anomaly' : ''}`} onClick={() => select(r.id)}>
                        <td className="in-idx">{r.index + 1}</td>
                        <td className="in-payload mono" title={r.payload}>{r.payload || '∅'}</td>
                        <td className="in-status">{r.error ? 'ERR' : r.response?.status}</td>
                        <td className="in-len">{r.response ? formatBytes(r.response.size) : ''}</td>
                        <td className="in-time">{formatDuration(r.durationMs)}</td>
                        <td className="in-diff">{summary.anomalies.has(r.id) && <span className="diff-dot">{(summary.reasons.get(r.id) ?? []).join(', ')}</span>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="in-detail">
                {selected ? (
                  <>
                    <div className="in-detail-head">
                      <span className="mono grow" title={selected.payload}>Payload: {selected.payload || '∅'}</span>
                      <button className="btn sm ghost" onClick={() => copyText(selected.payload, 'Payload copied')}><Icon name="copy" size={11} /> Payload</button>
                      <button className="btn sm" onClick={() => void createReplayFrom(selected.request, `Intruder: ${selected.payload || 'empty'}`)} title="Open this exact request as a Repeater tab">
                        <Icon name="send" size={11} /> Send to Repeater
                      </button>
                    </div>
                    {selected.error ? (
                      <div className="scope-warning"><span className="grow">{selected.error}</span></div>
                    ) : selected.response ? (
                      <>
                        <HeadBlock text={`${selected.response.status} ${selected.response.statusText} · ${formatBytes(selected.response.size)} · ${formatDuration(selected.durationMs)}`} />
                        <BodyView text={selected.response.body} mime={selected.response.mimeType} pretty={pretty} onPretty={setPretty} />
                      </>
                    ) : (
                      <div className="muted pad">No response.</div>
                    )}
                  </>
                ) : (
                  <div className="muted pad">Select a row to see its response.</div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
