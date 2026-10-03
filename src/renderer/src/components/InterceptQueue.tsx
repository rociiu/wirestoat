import { useEffect, useState } from 'react'
import type { ReplayRequestSnapshot } from '@shared/types'
import { RequestFields } from './request/RequestFields'
import { hasScope } from '@shared/scope'
import { siteOf } from '@shared/sites'
import { useUi } from '@/store'
import { interceptActions, useIntercept } from '@/interceptStore'
import { Icon } from './Icon'
import { useOverlay } from './Menu'

/**
 * The intercept queue: held requests, an editor for the selected one, and Forward / Drop.
 * A drawer over the workspace, reachable from the top bar wherever you are.
 */
export function InterceptQueue() {
  const { open, enabled, onlyInScope, queue, selectedId, select, setOpen, toggle } = useIntercept()
  const scoped = useUi((s) => hasScope(s.scope))
  const sessions = useUi((s) => s.sessions)
  const selected = queue.find((q) => q.id === selectedId) ?? null
  const [draft, setDraft] = useState<ReplayRequestSnapshot | null>(null)
  const [dirty, setDirty] = useState(false)
  useOverlay(open)

  useEffect(() => {
    setDraft(selected ? selected.request : null)
    setDirty(false)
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
    void interceptActions.forward(selected.id, dirty && draft ? draft : undefined)
  }

  return (
    <div className="overlay-backdrop" onMouseDown={(e) => e.target === e.currentTarget && setOpen(false)}>
      <aside className="intercept-drawer" role="dialog" aria-label="Intercepted requests">
        <header className="ic-head">
          <h2>Intercept</h2>
          <button className={`tb-toggle${enabled ? ' intercepting' : ''}`} onClick={() => void toggle()}>
            <span className={`dot${enabled ? ' hold' : ''}`} />
            {enabled ? 'On' : 'Off'}
          </button>
          {scoped && (
            <label className="check-sm" title="Hold only requests to in-scope hosts">
              <input type="checkbox" checked={onlyInScope} onChange={(e) => void interceptActions.setOnlyInScope(e.target.checked)} />
              In scope only
            </label>
          )}
          <span className="grow" />
          <span className="muted">{queue.length} held</span>
          <button className="icon-btn sm" onClick={() => setOpen(false)} aria-label="Close" title="Close (Esc). Held requests stay held.">
            <Icon name="close" size={12} />
          </button>
        </header>
        {queue.length === 0 ? (
          <div className="ic-empty">
            {enabled
              ? 'Waiting for requests. Page loads and API calls are held here until you forward or drop them. Images, fonts and styles pass through.'
              : 'Intercept is off. Turn it on to hold requests before they are sent.'}
          </div>
        ) : (
          <div className="ic-body">
            <ul className="ic-list">
              {queue.map((q) => (
                <li key={q.id} className={q.id === selectedId ? 'on' : ''} onClick={() => select(q.id)}>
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
                  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) (e.preventDefault(), forward())
                }}
              >
                <div className="rp-line">
                  <input className="select mono method" value={draft.method} spellCheck={false} aria-label="HTTP method" onChange={(e) => (setDraft({ ...draft, method: e.target.value.toUpperCase() }), setDirty(true))} />
                  <input className="input mono grow" value={draft.url} spellCheck={false} aria-label="URL" onChange={(e) => (setDraft({ ...draft, url: e.target.value }), setDirty(true))} />
                </div>
                <div className="ic-fields">
                  <RequestFields value={draft} onChange={(r) => (setDraft(r), setDirty(true))} resetKey={selected.id} initialTab="raw" />
                </div>
                <div className="ic-actions">
                  {dirty && <span className="badge mod">Modified</span>}
                  <span className="grow" />
                  <button className="btn" onClick={() => void interceptActions.drop(selected.id)}>
                    Drop
                  </button>
                  <button className="btn" onClick={() => void interceptActions.forwardAll()} title="Forward every held request unchanged">
                    Forward All
                  </button>
                  <button className="btn primary" onClick={forward} title="Forward (⌘↩)">
                    Forward
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </aside>
    </div>
  )
}
