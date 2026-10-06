import { useState } from 'react'
import { FINDING_STATUSES, type Evidence, type Finding, type FindingStatus } from '@shared/types'
import { evidenceLabel, findingToMarkdown } from '@shared/notebook'
import { evidenceSnapshotText } from '@shared/evidence'
import { formatAge } from '@shared/format'
import { activeTab, useUi } from '@/store'
import { useNotebook } from '@/notebookStore'
import { openEvidence } from '@/lib/evidence'
import { copyText } from '@/lib/clipboard'
import { useOverlay } from '@/components/Menu'
import { Icon } from '@/components/Icon'

const STATUS_CLASS: Record<FindingStatus, string> = {
  Investigating: 'st-investigating',
  Confirmed: 'st-confirmed',
  'False Positive': 'st-fp',
  Informational: 'st-info',
  Resolved: 'st-resolved'
}

export function StatusPill({ status }: { status: FindingStatus }) {
  return <span className={`status-pill ${STATUS_CLASS[status]}`}>{status}</span>
}

/** Notebook: findings built from saved evidence. */
export function NotebookView() {
  const { findings, selectedId, select, create } = useNotebook()
  const selected = findings.find((f) => f.id === selectedId) ?? findings[0]

  if (!findings.length) {
    return (
      <div className="panel-empty">
        <div style={{ maxWidth: 380 }}>
          <p style={{ color: 'var(--text)', margin: '0 0 6px' }}>No findings yet</p>
          <p className="muted" style={{ margin: '0 0 12px', lineHeight: 1.55 }}>
            Right-click a request and choose <b>Add to Finding…</b>, or save a Repeater attempt, a Replay As comparison, an endpoint or a WebSocket
            message. Each finding keeps its evidence, status, tags and notes — all stored locally.
          </p>
          <button className="btn" onClick={() => void create('Untitled finding')}>New finding</button>
        </div>
      </div>
    )
  }

  return (
    <div className="notebook">
      <div className="nb-list">
        <div className="nb-list-head">
          <span className="pane-title-text">Findings</span>
          <span className="grow" />
          <button className="icon-btn sm" title="New finding" onClick={() => void create('Untitled finding')}>
            <Icon name="plus" size={12} />
          </button>
        </div>
        <div className="mlist">
          {findings.map((f) => (
            <div key={f.id} className={`nb-item${f.id === selected?.id ? ' selected' : ''}`} onClick={() => select(f.id)}>
              <div className="nb-item-title">{f.title}</div>
              <div className="nb-item-meta">
                <StatusPill status={f.status} />
                <span className="muted small">
                  {f.evidence.length} evidence · {formatAge(f.updatedAt)}
                </span>
              </div>
            </div>
          ))}
        </div>
      </div>
      {selected && <FindingDetail key={selected.id} f={selected} />}
    </div>
  )
}

function FindingDetail({ f }: { f: Finding }) {
  const { update, removeEvidence, addEvidence, remove } = useNotebook()
  const notify = useUi((s) => s.notify)
  const tab = useUi(activeTab)
  const [tags, setTags] = useState(f.tags.join(', '))
  const [viewing, setViewing] = useState<Extract<Evidence, { kind: 'screenshot' }> | null>(null)
  const [savedEvidence, setSavedEvidence] = useState<Evidence | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)

  const screenshot = async () => {
    if (!tab) return
    const shot = await window.tracebit.notebook.screenshot(tab.id)
    if (!shot) return notify('Open a web page to take a screenshot')
    await addEvidence(f.id, { kind: 'screenshot', dataUrl: shot.dataUrl, url: shot.url, summary: tab.title || shot.url })
    notify('Screenshot added')
  }

  return (
    <div className="nb-detail">
      <div className="nb-head">
        <input className="nb-title" value={f.title} onChange={(e) => update(f.id, { title: e.target.value })} spellCheck={false} aria-label="Finding title" />
        <select className="select" value={f.status} onChange={(e) => update(f.id, { status: e.target.value as FindingStatus })} aria-label="Status">
          {FINDING_STATUSES.map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
      </div>
      <div className="nb-fields">
        <label className="nb-label">Tags</label>
        <input
          className="input grow"
          value={tags}
          placeholder="idor, authz, orders"
          spellCheck={false}
          onChange={(e) => setTags(e.target.value)}
          onBlur={() => update(f.id, { tags: tags.split(',').map((t) => t.trim()).filter(Boolean) })}
        />
      </div>
      <textarea
        className="textarea nb-notes"
        value={f.notes}
        placeholder="What did you observe? How to reproduce, impact, next steps…"
        onChange={(e) => update(f.id, { notes: e.target.value })}
      />
      <div className="pane-title">
        Evidence
        <span className="grow" />
        <button className="btn sm ghost" onClick={() => void screenshot()} title="Capture the current page into this finding">
          + Screenshot of page
        </button>
      </div>
      <div className="nb-evidence">
        {f.evidence.length === 0 && <div className="muted pad">No evidence yet. Use “Add to Finding…” on a request, attempt, endpoint or message.</div>}
        {f.evidence.map((e) => (
          <div key={e.id} className="ev-row">
            <span className="ev-kind">{evidenceLabel(e)}</span>
            {e.kind === 'screenshot' ? (
              <button className="ev-shot" onClick={() => setViewing(e)} title="View screenshot">
                <img src={e.dataUrl} alt="" />
                <span className="ev-summary">{e.summary}</span>
              </button>
            ) : (
              <button className="ev-summary link-like" onClick={() => e.snapshot ? setSavedEvidence(e) : openEvidence(e) || notify('That item is no longer available in this session')} title={e.snapshot ? 'Open saved evidence' : 'Open'}>
                {e.summary}
              </button>
            )}
            <button className="icon-btn sm" title="Remove from finding" onClick={() => void removeEvidence(f.id, e.id)}>
              <Icon name="close" size={11} />
            </button>
          </div>
        ))}
      </div>
      <div className="nb-foot">
        <button className="btn sm" onClick={() => copyText(findingToMarkdown(f), 'Finding copied as Markdown')}>
          <Icon name="copy" size={11} /> Copy as Markdown
        </button>
        <span className="grow" />
        {confirmDelete ? (
          <>
            <span className="muted small">Delete this finding?</span>
            <button className="btn sm" onClick={() => setConfirmDelete(false)}>Cancel</button>
            <button className="btn sm danger" onClick={() => void remove(f.id)}>Delete</button>
          </>
        ) : (
          <button className="btn sm ghost" onClick={() => setConfirmDelete(true)}>Delete finding</button>
        )}
      </div>
      {viewing && <Lightbox shot={viewing} onClose={() => setViewing(null)} />}
      {savedEvidence?.snapshot && <SavedEvidence evidence={savedEvidence} onClose={() => setSavedEvidence(null)} />}
    </div>
  )
}

function SavedEvidence({ evidence, onClose }: { evidence: Evidence; onClose: () => void }) {
  useOverlay(true)
  const text = evidenceSnapshotText(evidence.snapshot!)
  return <div className="overlay-backdrop dim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
    <div className="dialog" role="dialog" aria-label="Saved evidence" style={{ width: 'min(1000px, 90vw)', maxHeight: '85vh', overflow: 'auto' }}>
      <h2>{evidence.summary}</h2>
      <button className="btn" onClick={() => copyText(text, 'Saved evidence copied')}>Copy evidence</button>
      <button className="btn" onClick={onClose}>Close</button>
      {text.length > 1024 * 1024 && <p className="notice">Preview limited to 1 MiB. Copy evidence or export the project for the saved content.</p>}
      <pre className="code selectable" style={{ whiteSpace: 'pre-wrap' }}>{text.slice(0, 1024 * 1024)}</pre>
    </div>
  </div>
}

function Lightbox({ shot, onClose }: { shot: { dataUrl: string; url: string }; onClose: () => void }) {
  useOverlay(true)
  return (
    <div className="overlay-backdrop dim" onMouseDown={onClose}>
      <figure className="lightbox">
        <img src={shot.dataUrl} alt="" />
        <figcaption className="muted small mono">{shot.url}</figcaption>
      </figure>
    </div>
  )
}
