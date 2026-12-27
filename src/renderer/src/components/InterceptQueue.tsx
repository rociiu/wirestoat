import { useEffect, useState } from 'react'
import type { ReplayRequestSnapshot } from '@shared/types'
import {
  DEFAULT_MOCK_RESPONSE,
  formatRawResponse,
  parseRawResponse,
  type InterceptResponseSnapshot,
  type InterceptStage
} from '@shared/intercept'
import { RequestFields } from './request/RequestFields'
import { hasScope } from '@shared/scope'
import { siteOf } from '@shared/sites'
import { useUi } from '@/store'
import { interceptActions, useIntercept } from '@/interceptStore'
import { createReplayFrom } from '@/replayStore'
import { Icon } from './Icon'
import { useOverlay } from './Menu'

const STAGES: Array<{ id: InterceptStage; label: string; title: string }> = [
  { id: 'request', label: 'Requests', title: 'Pause outgoing requests before sending' },
  { id: 'response', label: 'Responses', title: 'Pause incoming responses before the browser renders them' },
  { id: 'both', label: 'Both', title: 'Pause both outgoing requests and incoming responses' }
]

/**
 * The intercept queue: held requests & responses, an editor for the selected one,
 * Send to Repeater, Mock Drop, and Forward / Drop.
 */
export function InterceptQueue() {
  const { open, enabled, onlyInScope, stage, queue, selectedId, select, setOpen, toggle } = useIntercept()
  const scoped = useUi((s) => hasScope(s.scope))
  const sessions = useUi((s) => s.sessions)
  const selected = queue.find((q) => q.id === selectedId) ?? null
  const [draft, setDraft] = useState<ReplayRequestSnapshot | null>(null)
  const [resRaw, setResRaw] = useState('')
  const [dirty, setDirty] = useState(false)
  const [mockMode, setMockMode] = useState(false)
  const [mockRaw, setMockRaw] = useState(() => formatRawResponse(DEFAULT_MOCK_RESPONSE))
  useOverlay(open)

  useEffect(() => {
    setDraft(selected ? selected.request : null)
    setResRaw(selected?.stage === 'response' && selected.response ? formatRawResponse(selected.response) : '')
    setDirty(false)
    setMockMode(false)
  }, [selected?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, setOpen])

  if (!open) return null

  const forward = () => {
    if (!selected) return
    if (selected.stage === 'response') {
      const editedRes: InterceptResponseSnapshot | undefined = dirty ? parseRawResponse(resRaw, selected.response) : undefined
      void interceptActions.forward(selected.id, undefined, editedRes)
    } else {
      void interceptActions.forward(selected.id, dirty && draft ? draft : undefined)
    }
  }

  const sendMockDrop = () => {
    if (!selected) return
    const mock = parseRawResponse(mockRaw, DEFAULT_MOCK_RESPONSE)
    void interceptActions.drop(selected.id, mock)
    setMockMode(false)
  }

  const sendToRepeater = () => {
    if (!selected) return
    const snap = selected.stage === 'request' && draft ? draft : selected.request
    setOpen(false)
    void createReplayFrom(snap)
  }

  return (
    <div className="overlay-backdrop" onMouseDown={(e) => e.target === e.currentTarget && setOpen(false)}>
      <aside className="intercept-drawer" role="dialog" aria-label="Intercepted traffic">
        <header className="ic-head">
          <h2>Intercept</h2>
          <button className={`tb-toggle${enabled ? ' intercepting' : ''}`} onClick={() => void toggle()}>
            <span className={`dot${enabled ? ' hold' : ''}`} />
            {enabled ? 'On' : 'Off'}
          </button>
          <div className="seg" role="group" aria-label="Intercept stage">
            {STAGES.map((s) => (
              <button
                key={s.id}
                className={`btn sm${stage === s.id ? ' on' : ''}`}
                title={s.title}
                onClick={() => void interceptActions.setStage(s.id)}
              >
                {s.label}
              </button>
            ))}
          </div>
          {scoped && (
            <label className="check-sm" title="Hold only requests to in-scope hosts">
              <input type="checkbox" checked={onlyInScope} onChange={(e) => void interceptActions.setOnlyInScope(e.target.checked)} />
              In scope
            </label>
          )}
          <span className="grow" />
          <span className="muted">{queue.length} held</span>
          <button className="icon-btn sm" onClick={() => setOpen(false)} aria-label="Close" title="Close (Esc). Held items stay held.">
            <Icon name="close" size={12} />
          </button>
        </header>
        {queue.length === 0 ? (
          <div className="ic-empty">
            {enabled
              ? `Waiting for ${stage === 'both' ? 'requests & responses' : stage === 'response' ? 'responses' : 'requests'}. Page loads and API calls are held here until you forward or drop them. Images, fonts and styles pass through.`
              : 'Intercept is off. Turn it on to hold requests or responses before they are sent or rendered.'}
          </div>
        ) : (
          <div className="ic-body">
            <ul className="ic-list">
              {queue.map((q) => (
                <li key={q.id} className={q.id === selectedId ? 'on' : ''} onClick={() => select(q.id)}>
                  <span className={`ic-stage ${q.stage}`}>
                    {q.stage === 'response' ? `RES ${q.response?.status ?? ''}` : 'REQ'}
                  </span>
                  <span className={`c-method m-${q.request.method.toLowerCase()}`}>{q.request.method}</span>
                  <span className="ic-url">
                    <span className="host">{siteOf(q.request.url)}</span>
                    {(() => {
                      try {
                        const u = new URL(q.request.url)
                        return u.pathname + u.search
                      } catch {
                        return q.request.url
                      }
                    })()}
                  </span>
                  <span className="muted ic-meta">
                    {q.resourceType} · {sessions.find((s) => s.id === q.sessionId)?.name}
                  </span>
                </li>
              ))}
            </ul>
            {selected && draft && (
              <div
                className="ic-editor"
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                    e.preventDefault()
                    if (mockMode) sendMockDrop()
                    else forward()
                  }
                }}
              >
                {mockMode ? (
                  <>
                    <div className="ic-res-head">
                      <span className="badge mod">Mock response</span>
                      <span className="muted small mono grow">
                        Fulfill {selected.request.method} {selected.request.url} without reaching the server
                      </span>
                      <button className="btn sm ghost" onClick={() => setMockMode(false)}>
                        Back
                      </button>
                    </div>
                    <div className="ic-fields">
                      <textarea
                        className="textarea raw-box grow"
                        value={mockRaw}
                        spellCheck={false}
                        aria-label="Mock HTTP response"
                        onChange={(e) => setMockRaw(e.target.value)}
                      />
                    </div>
                    <div className="ic-actions">
                      <span className="muted small">Edit status line, headers, and body</span>
                      <span className="grow" />
                      <button className="btn" onClick={() => setMockMode(false)}>
                        Cancel
                      </button>
                      <button className="btn primary" onClick={sendMockDrop} title="Fulfill with mock response (⌘↩)">
                        Send Mock Response
                      </button>
                    </div>
                  </>
                ) : selected.stage === 'response' ? (
                  <>
                    <div className="ic-res-head">
                      <span className="ic-stage response">RESPONSE</span>
                      <span className={`c-method m-${selected.request.method.toLowerCase()}`}>{selected.request.method}</span>
                      <span className="mono small grow" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {selected.request.url}
                      </span>
                      {selected.response?.base64Encoded && <span className="badge">binary (base64)</span>}
                    </div>
                    <div className="ic-fields">
                      <textarea
                        className="textarea raw-box grow"
                        value={resRaw}
                        spellCheck={false}
                        aria-label="Intercepted HTTP response"
                        onChange={(e) => {
                          setResRaw(e.target.value)
                          setDirty(true)
                        }}
                      />
                    </div>
                    <div className="ic-actions">
                      {dirty && <span className="badge mod">Modified</span>}
                      <button className="btn sm ghost" onClick={sendToRepeater} title="Open this request in Repeater">
                        <Icon name="repeat" size={12} /> Send to Repeater
                      </button>
                      <span className="grow" />
                      <button className="btn" onClick={() => void interceptActions.drop(selected.id)}>
                        Drop
                      </button>
                      <button className="btn" onClick={() => void interceptActions.forwardAll()} title="Forward every held item unchanged">
                        Forward All
                      </button>
                      <button className="btn primary" onClick={forward} title="Forward response (⌘↩)">
                        Forward
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="rp-line">
                      <input
                        className="select mono method"
                        value={draft.method}
                        spellCheck={false}
                        aria-label="HTTP method"
                        onChange={(e) => (setDraft({ ...draft, method: e.target.value.toUpperCase() }), setDirty(true))}
                      />
                      <input
                        className="input mono grow"
                        value={draft.url}
                        spellCheck={false}
                        aria-label="URL"
                        onChange={(e) => (setDraft({ ...draft, url: e.target.value }), setDirty(true))}
                      />
                    </div>
                    <div className="ic-fields">
                      <RequestFields value={draft} onChange={(r) => (setDraft(r), setDirty(true))} resetKey={selected.id} initialTab="raw" />
                    </div>
                    <div className="ic-actions">
                      {dirty && <span className="badge mod">Modified</span>}
                      <button className="btn sm ghost" onClick={sendToRepeater} title="Copy this draft into a new Repeater tab">
                        <Icon name="repeat" size={12} /> Send to Repeater
                      </button>
                      <span className="grow" />
                      <button
                        className="btn"
                        onClick={() => setMockMode(true)}
                        title="Respond to the browser with a custom mock HTTP response instead of contacting the server"
                      >
                        Mock Response…
                      </button>
                      <button className="btn" onClick={() => void interceptActions.drop(selected.id)}>
                        Drop
                      </button>
                      <button className="btn" onClick={() => void interceptActions.forwardAll()} title="Forward every held item unchanged">
                        Forward All
                      </button>
                      <button className="btn primary" onClick={forward} title="Forward (⌘↩)">
                        Forward
                      </button>
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        )}
      </aside>
    </div>
  )
}
