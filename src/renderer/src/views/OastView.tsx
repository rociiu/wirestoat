import { useState } from 'react'
import { formatAge, formatClock } from '@shared/format'
import { useOast } from '@/oastStore'
import { useUi } from '@/store'
import { copyText } from '@/lib/clipboard'
import { clickableRowProps } from '@/lib/a11y'
import { Icon } from '@/components/Icon'

/** Utilities → OAST: BYO callback / webhook monitor & correlation inbox. */
export function OastView() {
  const { config, payloads, callbacks, interactshDomain, lastPollAt, lastError, polling, generate, poll, clear } = useOast()
  const openSettings = useUi((s) => s.openSettings)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [label, setLabel] = useState('')

  const selected = callbacks.find((c) => c.id === selectedId) ?? callbacks[0] ?? null
  const canPoll = !!config.pollUrl || (config.mode === 'interactsh' && !!config.baseDomain)

  const createAndCopy = async () => {
    const rec = await generate(label.trim() || 'Manual')
    if (rec) {
      copyText(rec.payload, `Copied OAST payload: ${rec.payload}`)
      setLabel('')
    }
  }

  return (
    <div className="authz-view">
      <div className="az-bar">
        <span className="strong">OAST / Callback Inbox</span>
        {interactshDomain ? (
          <span className="tag mono" title="Registered native Interactsh v2 session">{interactshDomain}</span>
        ) : config.baseDomain ? (
          <span className="tag mono">{config.baseDomain}</span>
        ) : (
          <span className="muted small">Not configured</span>
        )}
        <input
          className="input sm"
          style={{ width: 170 }}
          value={label}
          placeholder="Label (optional)"
          spellCheck={false}
          onChange={(e) => setLabel(e.target.value)}
        />
        <button className="btn sm primary" disabled={!config.baseDomain} onClick={() => void createAndCopy()} title="Generate a unique correlation payload and copy it">
          <Icon name="plus" size={11} /> Generate &amp; Copy
        </button>
        <button className="btn sm" disabled={polling || !canPoll} onClick={() => void poll()}>
          <Icon name="refresh" size={11} /> {polling ? 'Polling…' : 'Poll Now'}
        </button>
        <span className="grow" />
        {lastPollAt && <span className="muted small">Last poll: {formatAge(lastPollAt)}</span>}
        <button className="btn sm" onClick={() => openSettings('oast')}>
          <Icon name="settings" size={12} /> Configure OAST
        </button>
        <button className="btn sm ghost" disabled={!payloads.length && !callbacks.length} onClick={() => void clear()}>
          Clear
        </button>
      </div>

      {lastError && <div className="notice err" style={{ margin: '8px 12px 0' }}>{lastError}</div>}

      {!config.baseDomain && !config.pollUrl && callbacks.length === 0 ? (
        <div className="panel-empty">
          <div style={{ maxWidth: 460 }}>
            <p style={{ color: 'var(--text)', margin: '0 0 6px' }}>Bring Your Own OAST / Webhook Collector</p>
            <p className="muted" style={{ margin: '0 0 12px', lineHeight: 1.55 }}>
              Configure your own Interactsh server (<code>oast.pro</code> / self-hosted) or JSON webhook polling endpoint in <b>Settings → OAST</b>. Once set,
              use <code>{'{{oast}}'}</code> anywhere in Repeater or click <b>Generate &amp; Copy</b> here — incoming callbacks are polled in the
              background and correlated back to the originating request.
            </p>
            <button className="btn primary" onClick={() => openSettings('oast')}>
              Configure OAST…
            </button>
          </div>
        </div>
      ) : (
        <div className="az-split">
          <div className="table-wrap az-table-wrap">
            {callbacks.length === 0 ? (
              <div className="panel-empty">
                Waiting for callbacks… ({payloads.length} correlation payload{payloads.length === 1 ? '' : 's'} generated; use <code>{'{{oast}}'}</code> in Repeater or click Generate &amp; Copy.)
              </div>
            ) : (
              <table className="data-table clickable-rows">
                <thead>
                  <tr>
                    <th style={{ width: 88 }}>Time</th>
                    <th style={{ width: 70 }}>Proto</th>
                    <th>Path / Host</th>
                    <th style={{ width: 130 }}>Remote IP</th>
                    <th>Correlation</th>
                  </tr>
                </thead>
                <tbody>
                  {callbacks.map((c) => (
                    <tr key={c.id} className={selected?.id === c.id ? 'selected' : ''} onClick={() => setSelectedId(c.id)} {...clickableRowProps(() => setSelectedId(c.id))}>
                      <td className="mono small muted">{formatClock(c.timestamp).slice(0, 8)}</td>
                      <td>
                        <span className="tag mono">{c.protocol.toUpperCase()}</span>
                      </td>
                      <td className="mono small">{c.method ? `${c.method} ` : ''}{c.path ?? c.tag ?? '—'}</td>
                      <td className="mono small muted">{c.remoteAddress ?? '—'}</td>
                      <td>
                        {c.matchedLabel ? (
                          <span className="az-pill bypassed" title={c.matchedSourceUrl}>
                            {c.matchedLabel}
                          </span>
                        ) : (
                          <span className="muted small">uncorrelated</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
          {selected && (
            <div className="az-detail">
              <div className="az-detail-head">
                <span className="tag mono">{selected.protocol.toUpperCase()}</span>
                <span className="mono small grow">{selected.path ?? selected.tag ?? selected.id}</span>
                {selected.matchedSourceUrl && <span className="muted small mono">From: {selected.matchedSourceUrl}</span>}
              </div>
              <div className="az-detail-body">
                <div className="sec-title">Raw Callback Request</div>
                <pre className="dec-step-out final selectable">{selected.rawRequest ?? '(empty)'}</pre>
                {selected.rawResponse && (
                  <>
                    <div className="sec-title">Raw Callback Response</div>
                    <pre className="dec-step-out selectable">{selected.rawResponse}</pre>
                  </>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
