import { useEnv } from '@/envStore'
import { substitute } from '@shared/env'
import { useMemo, useRef, useState } from 'react'
import type { IntruderResult } from '@shared/types'
import { formatRawRequest } from '@shared/http'
import { formatBytes, formatDuration } from '@shared/format'
import { hasScope, isInScope } from '@shared/scope'
import {
  clearMarkers,
  countPositions,
  markedSpan,
  markSelection,
  MAX_PAYLOADS,
  parsePayloads,
  PAYLOAD_PRESETS,
  summarizeResults
} from '@shared/intruder'
import { useUi } from '@/store'
import { useReplay } from '@/replayStore'
import { useIntruder } from '@/intruderStore'
import { createReplayFrom } from '@/replayStore'
import { addToScope } from '@/lib/actions'
import { copyText } from '@/lib/clipboard'
import { useOverlay } from '@/components/Menu'
import { Icon } from '@/components/Icon'
import { BodyView, HeadBlock } from '../network/parts'

/**
 * If nothing is marked yet, bracket a sensible default in the request line only
 * (never inside a header value): the first query-string value, else a trailing
 * path id like `/orders/1001`.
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

export function IntruderDialog({ replayId }: { replayId: string }) {
  const { openDialog, scope } = useUi()
  const item = useReplay((s) => s.items.find((i) => i.replay.id === replayId))
  const { running, results, total, selectedId, error, start, stop, select } = useIntruder()
  useOverlay(true)
  const close = () => openDialog(null)

  const baseUrl = item?.draft.url ?? ''
  const [template, setTemplate] = useState(() => suggestMarker(formatRawRequest(item?.draft ?? { method: 'GET', url: baseUrl, headers: [], body: '' })))
  const [payloadText, setPayloadText] = useState('')
  const [encode, setEncode] = useState(true)
  const [delayMs, setDelayMs] = useState(0)
  const [pretty, setPretty] = useState(true)
  const taRef = useRef<HTMLTextAreaElement>(null)
  const [sel, setSel] = useState<[number, number]>([0, 0])

  const positions = countPositions(template)
  const span = markedSpan(template)
  const payloads = useMemo(() => parsePayloads(payloadText), [payloadText])
  const summary = useMemo(() => summarizeResults(results), [results])
  const selected = results.find((r) => r.id === selectedId)

  // `{{vars}}` are resolved in the main process; resolve here too, only for the host / scope check.
  const env = useEnv((s) => s.vars)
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
    if (a === b) return
    const next = markSelection(template, a, b)
    setTemplate(next)
  }

  const applyPreset = (id: string) => {
    const preset = PAYLOAD_PRESETS.find((p) => p.id === id)
    if (!preset) return
    setPayloadText((prev) => (prev.trim() ? `${prev.replace(/\n*$/, '')}\n${preset.payloads.join('\n')}` : preset.payloads.join('\n')))
  }

  const canStart = !blocked && positions === 1 && payloads.length > 0 && !running
  const run = () => void start(replayId, { rawTemplate: template, baseUrl, payloads, encode, delayMs })

  const done = results.length
  const pct = total ? Math.round((done / total) * 100) : 0

  if (!item) return null
  return (
    <div className="overlay-backdrop dim" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="dialog intruder" role="dialog" aria-label="Intruder">
        <div className="in-head">
          <h2>Intruder</h2>
          <p className="muted">Send this request once per payload, each spliced into the marked spot, and compare the responses.</p>
          <button className="icon-btn" aria-label="Close" onClick={close}><Icon name="close" /></button>
        </div>

        <div className="in-body">
          <div className="in-config">
            <div className="in-step">
              <div className="in-label">
                <span>1 · Insertion point</span>
                <span className={`in-pos ${positions === 1 ? 'ok' : 'warn'}`}>
                  {positions === 1 ? `payloads go in §${span}§` : positions === 0 ? 'select text, then Mark' : 'mark only one spot'}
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
                <button className="btn sm" disabled={sel[0] === sel[1]} onClick={mark} title="Wrap the selected text as the insertion point">Mark selection §</button>
                <button className="btn sm ghost" disabled={positions === 0} onClick={() => setTemplate(clearMarkers(template))}>Clear</button>
              </div>
            </div>

            <div className="in-step">
              <div className="in-label">
                <span>2 · Payloads</span>
                <span className="muted">{payloads.length} payload{payloads.length === 1 ? '' : 's'}{payloads.length > MAX_PAYLOADS ? ` (first ${MAX_PAYLOADS} used)` : ''}</span>
              </div>
              <textarea
                className="textarea mono in-payloads"
                value={payloadText}
                spellCheck={false}
                onChange={(e) => setPayloadText(e.target.value)}
                placeholder="One payload per line"
                aria-label="Payloads"
              />
              <div className="in-tools">
                <select className="select sm" value="" onChange={(e) => (applyPreset(e.target.value), (e.target.value = ''))} aria-label="Add preset payloads">
                  <option value="">Add preset…</option>
                  {PAYLOAD_PRESETS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                </select>
                <button className="btn sm ghost" disabled={!payloadText} onClick={() => setPayloadText('')}>Clear</button>
                <span className="grow" />
                <label className="check-sm" title="URL-encode each payload before inserting it">
                  <input type="checkbox" checked={encode} onChange={(e) => setEncode(e.target.checked)} /> URL-encode
                </label>
                <label className="check-sm" title="Pause between requests">
                  Delay
                  <input className="input sm in-delay" type="number" min={0} max={5000} step={50} value={delayMs} onChange={(e) => setDelayMs(Number(e.target.value))} /> ms
                </label>
              </div>
            </div>

            {blocked && blocked !== 'url' && (
              <div className="scope-warning">
                <span className="grow">
                  {blocked === 'noscope' ? 'No scope is set.' : `${host} is outside the project scope.`} Intruder sends many requests, so it only runs against in-scope hosts.
                </span>
                {host && <button className="btn sm" onClick={() => addToScope(host)}>Add {host} to scope</button>}
              </div>
            )}
            {blocked === 'url' && <div className="scope-warning"><span className="grow">Enter a valid URL in the request first.</span></div>}
            {error && !running && <div className="scope-warning"><span className="grow">{error}</span></div>}

            <div className="in-run">
              {running ? (
                <button className="btn danger" onClick={stop}><Icon name="stop" size={12} /> Stop</button>
              ) : (
                <button className="btn primary" disabled={!canStart} onClick={run}>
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
          </div>

          <div className="in-results">
            {results.length === 0 ? (
              <div className="panel-empty"><div className="muted">Results appear here as the attack runs. Rows that stand out — a different status or a one-of-a-kind length — are highlighted.</div></div>
            ) : (
              <>
                <div className="in-table-wrap">
                  <table className="in-table">
                    <thead>
                      <tr><th>#</th><th>Payload</th><th>Status</th><th>Length</th><th>Time</th></tr>
                    </thead>
                    <tbody>
                      {results.map((r) => (
                        <tr
                          key={r.id}
                          className={`${statusClass(r)}${r.id === selectedId ? ' selected' : ''}${summary.anomalies.has(r.id) ? ' anomaly' : ''}`}
                          onClick={() => select(r.id)}
                        >
                          <td className="in-idx">{r.index + 1}</td>
                          <td className="in-payload mono" title={r.payload}>{r.payload || '∅'}</td>
                          <td className="in-status">{r.error ? 'ERR' : r.response?.status}</td>
                          <td className="in-len">{r.response ? formatBytes(r.response.size) : ''}</td>
                          <td className="in-time">{formatDuration(r.durationMs)}</td>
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
                        <button className="btn sm" onClick={() => void createReplayFrom(selected.request, `Intruder: ${selected.payload || 'empty'}`).then(close)} title="Open this exact request as a Replay tab">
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
    </div>
  )
}
