import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { DomEventKind, DomMonitorState } from '@shared/types'
import { formatClock } from '@shared/format'
import { activeTab, useUi } from '@/store'
import { clickableRowProps } from '@/lib/a11y'
import { ipcMessage } from '@/replayStore'
import { Toggle } from '../network/parts'

const KIND_LABELS: Record<DomEventKind, string> = {
  'postMessage-listener': 'Listener',
  'postMessage-event': 'Message',
  'dom-sink': 'DOM Sink'
}

/** Page → DOM & postMessage: explicit per-tab opt-in passive monitor for postMessage and DOM sinks. */
export function DomMonitorView({ lead }: { lead?: ReactNode }) {
  const tab = useUi(activeTab)
  const notify = useUi((s) => s.notify)
  const tabId = tab?.id ?? null
  const activeTabIdRef = useRef<string | null>(tabId)
  activeTabIdRef.current = tabId
  const [state, setState] = useState<DomMonitorState | null>(null)
  const [kind, setKind] = useState<'all' | DomEventKind>('all')
  const [selectedId, setSelectedId] = useState<string | null>(null)

  useEffect(() => {
    setState(null)
    setSelectedId(null)
    if (!tabId) return
    let live = true
    void window.wirestoat.domMonitor
      .state(tabId)
      .then((s) => {
        if (live && activeTabIdRef.current === tabId) setState(s)
      })
      .catch(() => {})
    const off = window.wirestoat.on.domMonitor((s) => {
      if (live && s.tabId === tabId && activeTabIdRef.current === tabId) setState(s)
    })
    return () => {
      live = false
      off()
    }
  }, [tabId])

  if (!tab || !tabId) {
    return (
      <div className="net-view">
        <div className="net-toolbar">{lead}</div>
        <div className="panel-empty">No active tab.</div>
      </div>
    )
  }

  const enabled = !!state?.enabled
  const events = (state?.events ?? []).filter((e) => kind === 'all' || e.kind === kind)
  const selected = events.find((e) => e.id === selectedId) ?? events[0] ?? null

  const toggle = async () => {
    const targetTabId = tabId
    try {
      const next = await window.wirestoat.domMonitor.setEnabled(targetTabId, !enabled)
      if (activeTabIdRef.current === targetTabId) setState(next)
    } catch (e) {
      notify(ipcMessage(e), 'error')
    }
  }

  const clear = async () => {
    const targetTabId = tabId
    try {
      const next = await window.wirestoat.domMonitor.clear(targetTabId)
      if (activeTabIdRef.current === targetTabId) setState(next)
    } catch (e) {
      notify(ipcMessage(e), 'error')
    }
  }

  return (
    <div className="net-view">
      <div className="net-toolbar">
        {lead}
        <button className={`tb-toggle${enabled ? ' az-live' : ''}`} onClick={() => void toggle()} title="Opt-in passive instrumentation for this tab only">
          <span className={`dot${enabled ? ' live' : ' off'}`} />
          {enabled ? 'Monitoring Tab' : 'Monitor Off'}
        </button>
        <Toggle
          value={kind}
          onChange={(v) => setKind(v as 'all' | DomEventKind)}
          options={[
            { id: 'all', label: `All (${state?.events.length ?? 0})` },
            { id: 'postMessage-listener', label: 'Listeners' },
            { id: 'postMessage-event', label: 'Messages' },
            { id: 'dom-sink', label: 'DOM Sinks' }
          ]}
        />
        <span className="grow" />
        <button className="btn sm ghost" disabled={!state?.events.length} onClick={() => void clear()}>
          Clear
        </button>
      </div>

      {!enabled && events.length === 0 ? (
        <div className="panel-empty">
          <div style={{ maxWidth: 440 }}>
            <p style={{ color: 'var(--text)', margin: '0 0 6px' }}>Opt-in DOM &amp; postMessage Inspector</p>
            <p className="muted" style={{ margin: '0 0 12px', lineHeight: 1.55 }}>
              Disabled by default so pages run completely untouched. Enable monitoring on this tab (then reload if you want to catch startup
              listeners) to passively observe <code>window.addEventListener('message', …)</code> registrations, check for <code>event.origin</code>{' '}
              validation, log incoming <code>postMessage</code> traffic, and trace <code>innerHTML</code>/<code>document.write</code> writes matching URL or{' '}
              <code>window.name</code> values.
            </p>
            <button className="btn primary" onClick={() => void toggle()}>
              Enable Monitor on This Tab
            </button>
          </div>
        </div>
      ) : (
        <div className="az-split">
          <div className="table-wrap az-table-wrap">
            <table className="data-table clickable-rows">
              <thead>
                <tr>
                  <th style={{ width: 88 }}>Time</th>
                  <th style={{ width: 92 }}>Type</th>
                  <th style={{ width: 200 }}>Subject</th>
                  <th>Flag / Source</th>
                  <th>Preview</th>
                </tr>
              </thead>
              <tbody>
                {events.map((e) => (
                  <tr key={e.id} className={selected?.id === e.id ? 'selected' : ''} onClick={() => setSelectedId(e.id)} {...clickableRowProps(() => setSelectedId(e.id))}>
                    <td className="mono small muted">{formatClock(e.timestamp).slice(0, 8)}</td>
                    <td>
                      <span className={`js-kind k-${e.kind === 'dom-sink' ? 'secret' : e.kind === 'postMessage-listener' ? 'bucket' : 'endpoint'}`}>
                        {KIND_LABELS[e.kind]}
                      </span>
                    </td>
                    <td className="mono small">{e.subject}</td>
                    <td className="small">
                      {e.flag && <span className={`az-pill ${/No \.origin|Matched/i.test(e.flag) ? 'inconclusive' : 'enforced'}`}>{e.flag}</span>}
                    </td>
                    <td className="mono small muted">
                      {e.detail}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {selected && (
            <div className="az-detail">
              <div className="az-detail-head">
                <span className="mono strong">{selected.subject}</span>
                {selected.flag && <span className="tag">{selected.flag}</span>}
                <span className="grow" />
                <span className="muted small mono">{formatClock(selected.timestamp)}</span>
              </div>
              <div className="az-detail-body">
                <div className="sec-title">Details</div>
                <pre className="dec-step-out final selectable">{selected.detail}</pre>
                {selected.stack && (
                  <>
                    <div className="sec-title">Call Stack</div>
                    <pre className="dec-step-out selectable">{selected.stack}</pre>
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
