import { useEffect, useState } from 'react'
import type { ReplayRequestSnapshot } from '@shared/types'
import {
  activeInterceptFilterCount,
  ALL_INTERCEPT_RESOURCE_OPTIONS,
  DEFAULT_INTERCEPT_FILTER,
  DEFAULT_MOCK_RESPONSE,
  formatRawResponse,
  parseRawResponse,
  type InterceptedRequest,
  type InterceptResponseSnapshot,
  type InterceptStage
} from '@shared/intercept'
import { hasScope } from '@shared/scope'
import { siteOf } from '@shared/sites'
import { useUi } from '@/store'
import { interceptActions, useIntercept } from '@/interceptStore'
import { createReplayFrom, useReplay } from '@/replayStore'
import { openIntruder } from '@/intruderStore'
import { clickableRowProps } from '@/lib/a11y'
import { RequestFields } from '@/components/request/RequestFields'
import { Icon } from '@/components/Icon'
import { formatShortcut } from '@/lib/theme'

const STAGES: Array<{ id: InterceptStage; label: string; title: string }> = [
  { id: 'request', label: 'Requests', title: 'Pause outgoing requests before sending' },
  { id: 'response', label: 'Responses', title: 'Pause incoming responses before the browser renders them' },
  { id: 'both', label: 'Both', title: 'Pause both outgoing requests and incoming responses' }
]

/**
 * Keyed per intercepted item (`key={selected.id}`) so `draft` and `resRaw` initialize synchronously
 * on the very first render, keeping RequestFields' Raw tab always in lockstep with the selected item.
 */
function InterceptItemEditor({ selected }: { selected: InterceptedRequest }) {
  const [draft, setDraft] = useState<ReplayRequestSnapshot>(() => selected.request)
  const [resRaw, setResRaw] = useState(() =>
    selected.stage === 'response' && selected.response ? formatRawResponse(selected.response) : ''
  )
  const [dirty, setDirty] = useState(false)
  const [mockMode, setMockMode] = useState(false)
  const [mockRaw, setMockRaw] = useState(() => formatRawResponse(DEFAULT_MOCK_RESPONSE))

  const forward = () => {
    if (selected.stage === 'response') {
      const editedRes: InterceptResponseSnapshot | undefined = dirty ? parseRawResponse(resRaw, selected.response) : undefined
      void interceptActions.forward(selected.id, undefined, editedRes)
    } else {
      void interceptActions.forward(selected.id, dirty ? draft : undefined)
    }
  }

  const sendMockDrop = () => {
    const mock = parseRawResponse(mockRaw, DEFAULT_MOCK_RESPONSE)
    void interceptActions.drop(selected.id, mock)
    setMockMode(false)
  }

  const sendToRepeater = () => {
    const snap = selected.stage === 'request' ? draft : selected.request
    void createReplayFrom(snap)
  }

  const sendToIntruderView = async () => {
    const snap = selected.stage === 'request' ? draft : selected.request
    const created = await createReplayFrom(snap)
    if (created) openIntruder(created.id)
  }

  return (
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
          <div className="rp-line" style={{ padding: 0 }}>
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
            <button className="btn sm ghost" onClick={() => void sendToIntruderView()} title="Copy into Repeater and open in Intruder">
              <Icon name="target" size={12} /> Intruder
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
  )
}

/**
 * Proxy → Intercept: first-class live traffic interception workspace (Burp Proxy Intercept / Caido Intercept).
 * Lives inside the main tool pane so the Embedded Browser stays live beside it or in its own window.
 */
export function InterceptView() {
  const { enabled, onlyInScope, stage, filter, queue, selectedId, select, toggle } = useIntercept()
  const { scope, sessions, browserShown, browserDetached, openBrowser, toggleBrowser, openSettings, showWorkspace } = useUi()
  const scoped = hasScope(scope)
  const selected = queue.find((q) => q.id === selectedId) ?? queue[0] ?? null
  const [showFilters, setShowFilters] = useState(false)
  const [urlDraft, setUrlDraft] = useState(filter.urlPattern)
  const [statusDraft, setStatusDraft] = useState(filter.statusFilter)
  useEffect(() => setUrlDraft(filter.urlPattern), [filter.urlPattern])
  useEffect(() => setStatusDraft(filter.statusFilter), [filter.statusFilter])
  useEffect(() => {
    if (urlDraft === filter.urlPattern) return
    const t = setTimeout(() => void interceptActions.setFilter({ urlPattern: urlDraft }), 250)
    return () => clearTimeout(t)
  }, [urlDraft, filter.urlPattern])
  useEffect(() => {
    if (statusDraft === filter.statusFilter) return
    const t = setTimeout(() => void interceptActions.setFilter({ statusFilter: statusDraft }), 250)
    return () => clearTimeout(t)
  }, [statusDraft, filter.statusFilter])
  const filterCount = activeInterceptFilterCount(filter)

  const toggleMethod = (m: string) => {
    const next = filter.methods.includes(m) ? filter.methods.filter((x) => x !== m) : [...filter.methods, m]
    void interceptActions.setFilter({ methods: next })
  }
  const toggleType = (t: string) => {
    const has = filter.resourceTypes.includes(t)
    const next = has ? filter.resourceTypes.filter((x) => x !== t) : [...filter.resourceTypes, t]
    if (!next.length) return
    void interceptActions.setFilter({ resourceTypes: next })
  }

  return (
    <div className="intercept-view">
      <header className="ic-toolbar">
        <button
          className={`tb-toggle${enabled ? ' intercepting' : ''}`}
          onClick={() => void toggle()}
          title={`Toggle interception (${formatShortcut('⌘I')})`}
        >
          <span className={`dot${enabled ? ' hold' : ' off'}`} />
          {enabled ? 'Intercept is ON' : 'Intercept is OFF'}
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

        {scoped ? (
          <label className="check-sm" title="Hold only requests to in-scope hosts">
            <input
              type="checkbox"
              checked={onlyInScope}
              onChange={(e) => void interceptActions.setOnlyInScope(e.target.checked)}
            />
            In scope only
          </label>
        ) : (
          <button className="btn xs ghost" onClick={() => openSettings('scope')}>
            Set scope…
          </button>
        )}

        <button
          className={`btn sm${showFilters || filterCount > 0 ? ' active' : ''}`}
          onClick={() => setShowFilters((v) => !v)}
          title="Configure granular breakpoint filters (methods, URL/regex, Script/resource types, response status)"
        >
          <Icon name="sliders" size={12} /> Breakpoints{filterCount ? ` (${filterCount})` : ''}
        </button>

        <span className="grow" />

        {queue.length > 0 && (
          <>
            <span className="tag mono">{queue.length} held</span>
            <button
              className="btn sm"
              onClick={() => void interceptActions.forwardAll()}
              title="Forward every held item unchanged"
            >
              Forward All
            </button>
          </>
        )}

        <button
          className={`btn sm${browserShown || browserDetached ? ' active' : ''}`}
          onClick={() => (browserShown ? toggleBrowser() : openBrowser('dock'))}
          title="Dock or hide the Embedded Browser beside Intercept"
        >
          <Icon name="browser" size={12} />
          {browserDetached ? 'Browser Window' : browserShown ? 'Hide Browser' : 'Open Browser'}
        </button>
        {!browserDetached && (
          <button
            className="btn sm ghost"
            onClick={() => openBrowser('detach')}
            title="Launch Embedded Browser in a separate window"
          >
            <Icon name="popout" size={12} />
          </button>
        )}
      </header>

      {showFilters && (
        <div className="az-config" style={{ borderBottom: '1px solid var(--border)' }}>
          <div className="az-cfg-grid">
            <div className="az-cfg-block">
              <label className="muted small">Methods (empty = all)</label>
              <div className="az-chips">
                {['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map((m) => (
                  <button
                    key={m}
                    className={`az-chip${filter.methods.includes(m) ? ' on' : ''}`}
                    onClick={() => toggleMethod(m)}
                  >
                    {m}
                  </button>
                ))}
              </div>
            </div>
            <div className="az-cfg-block grow">
              <label className="muted small">URL match (substring or regex)</label>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <input
                  className="input sm mono grow"
                  value={urlDraft}
                  placeholder="/api/checkout  or  ^https://.*\\.js$"
                  spellCheck={false}
                  onChange={(e) => setUrlDraft(e.target.value)}
                />
                <label className="check-sm">
                  <input
                    type="checkbox"
                    checked={filter.urlRegex}
                    onChange={(e) => void interceptActions.setFilter({ urlRegex: e.target.checked })}
                  />
                  Regex
                </label>
              </div>
            </div>
            <div className="az-cfg-block" style={{ width: 150, flex: 'none' }}>
              <label className="muted small">Response status</label>
              <input
                className="input sm mono"
                value={statusDraft}
                placeholder="4xx, 403, >=500"
                spellCheck={false}
                onChange={(e) => setStatusDraft(e.target.value)}
              />
            </div>
          </div>
          <div className="az-cfg-grid" style={{ alignItems: 'center' }}>
            <div className="az-cfg-block grow">
              <label className="muted small">Resource types (enable Script to patch client JS on the fly)</label>
              <div className="az-chips">
                {ALL_INTERCEPT_RESOURCE_OPTIONS.map((t) => (
                  <button
                    key={t}
                    className={`az-chip${filter.resourceTypes.includes(t) ? ' on' : ''}`}
                    onClick={() => toggleType(t)}
                  >
                    {t}
                  </button>
                ))}
              </div>
            </div>
            <button
              className="btn xs ghost"
              disabled={filterCount === 0}
              onClick={() => void interceptActions.setFilter(DEFAULT_INTERCEPT_FILTER)}
            >
              Reset breakpoints
            </button>
          </div>
        </div>
      )}

      {queue.length === 0 ? (
        <div className="ic-empty-pane">
          <div className="ic-empty-card">
            <span className={`ic-empty-icon${enabled ? ' hold' : ''}`}>
              <Icon name="intercept" size={22} />
            </span>
            <h3>{enabled ? 'Intercept is listening for traffic' : 'Intercept is paused'}</h3>
            <p className="muted">
              {enabled
                ? `Page loads and API ${stage === 'both' ? 'requests & responses' : stage === 'response' ? 'responses' : 'requests'} will pause here so you can inspect, edit, mock, or drop them in flight. Static assets (images, fonts, CSS) pass through automatically.`
                : 'Turn Intercept on to hold live requests or responses before they reach the server or render in the browser.'}
            </p>
            <div className="ic-empty-actions">
              {!enabled && (
                <button className="btn primary" onClick={() => void toggle()}>
                  Turn Intercept On <span className="kbd" style={{ color: 'inherit', borderColor: 'currentColor', opacity: 0.7 }}>{formatShortcut('⌘I')}</span>
                </button>
              )}
              <button className="btn" onClick={() => (browserShown ? toggleBrowser() : openBrowser('dock'))}>
                <Icon name="browser" size={13} /> {browserShown ? 'Hide Embedded Browser' : 'Open Embedded Browser'}
              </button>
              <button className="btn ghost" onClick={() => showWorkspace('traffic', 'requests')}>
                View HTTP History
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div className="ic-body">
          <div className="ic-queue-wrap">
            <div className="ic-queue-head">
              <span>Stage</span>
              <span>Method</span>
              <span>Host &amp; Path</span>
              <span>Type</span>
              <span>Identity</span>
            </div>
            <ul className="ic-list">
              {queue.map((q) => {
                const who = sessions.find((s) => s.id === q.sessionId)
                return (
                  <li key={q.id} className={q.id === selected?.id ? 'on' : ''} onClick={() => select(q.id)} {...clickableRowProps(() => select(q.id))}>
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
                    <span className="muted ic-meta">{q.resourceType}</span>
                    <span className="muted ic-meta ic-id">
                      {who && <span className="dot" style={{ background: who.color, width: 6, height: 6 }} />}
                      {who?.name ?? 'Default'}
                    </span>
                  </li>
                )
              })}
            </ul>
          </div>

          {selected && <InterceptItemEditor key={selected.id} selected={selected} />}
        </div>
      )}
    </div>
  )
}
