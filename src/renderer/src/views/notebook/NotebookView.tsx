import { modalFocus } from '@/lib/modalFocus'
import { flushDrafts } from '@/lib/drafts'
import { useEffect, useMemo, useState } from 'react'
import { FINDING_SEVERITIES, FINDING_STATUSES, type Evidence, type Finding, type FindingSeverity, type FindingStatus } from '@shared/types'
import { evidenceLabel, findingToMarkdown, projectReportToMarkdown } from '@shared/notebook'
import { calculateCvss31, DEFAULT_CVSS_METRICS, parseCvss31, redactText, type CvssMetrics } from '@shared/redaction'
import { evidenceSnapshotText } from '@shared/evidence'
import { formatAge } from '@shared/format'
import { activeTab, useUi } from '@/store'
import { useNotebook } from '@/notebookStore'
import { ipcMessage } from '@/replayStore'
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

function CvssCalculator({
  vector,
  onApply
}: {
  vector?: string
  onApply: (res: { score: number; severity: FindingSeverity; vector: string }) => void
}) {
  const [m, setM] = useState<CvssMetrics>(() => parseCvss31(vector) ?? { ...DEFAULT_CVSS_METRICS })
  const calc = useMemo(() => calculateCvss31(m), [m])
  const set = <K extends keyof CvssMetrics>(k: K, v: CvssMetrics[K]) => {
    const next = { ...m, [k]: v }
    setM(next)
    onApply(calculateCvss31(next))
  }

  return (
    <div className="cvss-box">
      <div className="cvss-head">
        <span className="strong">CVSS v3.1 Base Score:</span>
        <span className={`sev-pill sev-${calc.severity.toLowerCase()}`}>
          {calc.score.toFixed(1)} · {calc.severity}
        </span>
        <span className="mono small muted grow">{calc.vector}</span>
        <button type="button" className="btn xs primary" onClick={() => onApply(calc)}>
          Apply
        </button>
      </div>
      <div className="cvss-grid">
        <label className="small">
          AV
          <select className="select xs" value={m.AV} onChange={(e) => set('AV', e.target.value as CvssMetrics['AV'])}>
            <option value="N">Network (N)</option>
            <option value="A">Adjacent (A)</option>
            <option value="L">Local (L)</option>
            <option value="P">Physical (P)</option>
          </select>
        </label>
        <label className="small">
          AC
          <select className="select xs" value={m.AC} onChange={(e) => set('AC', e.target.value as CvssMetrics['AC'])}>
            <option value="L">Low (L)</option>
            <option value="H">High (H)</option>
          </select>
        </label>
        <label className="small">
          PR
          <select className="select xs" value={m.PR} onChange={(e) => set('PR', e.target.value as CvssMetrics['PR'])}>
            <option value="N">None (N)</option>
            <option value="L">Low (L)</option>
            <option value="H">High (H)</option>
          </select>
        </label>
        <label className="small">
          UI
          <select className="select xs" value={m.UI} onChange={(e) => set('UI', e.target.value as CvssMetrics['UI'])}>
            <option value="N">None (N)</option>
            <option value="R">Required (R)</option>
          </select>
        </label>
        <label className="small">
          Scope
          <select className="select xs" value={m.S} onChange={(e) => set('S', e.target.value as CvssMetrics['S'])}>
            <option value="U">Unchanged (U)</option>
            <option value="C">Changed (C)</option>
          </select>
        </label>
        <label className="small">
          Conf
          <select className="select xs" value={m.C} onChange={(e) => set('C', e.target.value as CvssMetrics['C'])}>
            <option value="N">None (N)</option>
            <option value="L">Low (L)</option>
            <option value="H">High (H)</option>
          </select>
        </label>
        <label className="small">
          Integ
          <select className="select xs" value={m.I} onChange={(e) => set('I', e.target.value as CvssMetrics['I'])}>
            <option value="N">None (N)</option>
            <option value="L">Low (L)</option>
            <option value="H">High (H)</option>
          </select>
        </label>
        <label className="small">
          Avail
          <select className="select xs" value={m.A} onChange={(e) => set('A', e.target.value as CvssMetrics['A'])}>
            <option value="N">None (N)</option>
            <option value="L">Low (L)</option>
            <option value="H">High (H)</option>
          </select>
        </label>
      </div>
    </div>
  )
}

function ExportReportDialog({ f, onClose }: { f: Finding; onClose: () => void }) {
  useOverlay(true)
  const notify = useUi((s) => s.notify)
  const [redact, setRedact] = useState(true)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const rawMd = useMemo(() => findingToMarkdown(f, { redact: false }), [f])
  const redactedInfo = useMemo(() => redactText(rawMd), [rawMd])
  const preview = redact ? redactedInfo.text : rawMd

  const exportFolder = async () => {
    setBusy(true)
    try {
      await flushDrafts()
      const res = await window.wirestoat.notebook.exportBundle(f.id, { redact })
      if (res) {
        notify(`Exported ${res.files.length} file(s) to ${res.dir}`, 'success')
        onClose()
      }
    } catch (e) {
      notify(`Export failed: ${ipcMessage(e)}`, 'error')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="overlay-backdrop dim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog" ref={modalFocus} role="dialog" aria-modal="true" aria-label="Export Security Report" style={{ width: 'min(780px, 90vw)', maxHeight: '85vh', display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div className="set-head">
          <h2>Export Report &amp; Redaction Preview</h2>
          <button className="icon-btn sm" onClick={onClose} aria-label="Close">
            <Icon name="close" size={12} />
          </button>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <label className="check-sm">
            <input type="checkbox" checked={redact} onChange={(e) => setRedact(e.target.checked)} />
            Redact auth headers, cookies, JWTs, API keys &amp; emails
          </label>
          <span className="muted small">
            {redact ? `${redactedInfo.count} sensitive value${redactedInfo.count === 1 ? '' : 's'} masked` : 'Redaction disabled'}
          </span>
        </div>
        <pre className="dec-step-out final selectable" style={{ flex: 1, maxHeight: '52vh' }}>
          {preview}
        </pre>
        <div className="actions" style={{ marginTop: 0 }}>
          <button className="btn" onClick={() => copyText(preview, redact ? 'Redacted Markdown copied' : 'Markdown copied')}>
            <Icon name="copy" size={11} /> Copy Markdown
          </button>
          <button className="btn primary" disabled={busy} onClick={() => void exportFolder()}>
            {busy ? 'Exporting…' : 'Export Bundle Folder (MD + Screenshots)…'}
          </button>
        </div>
      </div>
    </div>
  )
}

function ExportAllReportDialog({ findings, onClose }: { findings: Finding[]; onClose: () => void }) {
  useOverlay(true)
  const notify = useUi((s) => s.notify)
  const project = useUi((s) => s.project)
  const scope = useUi((s) => s.scope)
  const [redact, setRedact] = useState(true)
  const [includeClosed, setIncludeClosed] = useState(false)
  const [busy, setBusy] = useState<'html' | 'bundle' | null>(null)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const scopePatterns = useMemo(
    () => scope.filter((r) => r.enabled).map((r) => `${r.kind === 'exclude' ? '-' : ''}${r.pattern}`),
    [scope]
  )
  const rawMd = useMemo(
    () =>
      projectReportToMarkdown(findings, {
        projectName: project?.name ?? 'Project',
        scopePatterns,
        redact: false,
        includeClosed
      }),
    [findings, project?.name, scopePatterns, includeClosed]
  )
  const redactedInfo = useMemo(() => redactText(rawMd), [rawMd])
  const preview = redact ? redactedInfo.text : rawMd

  const runExport = async (format: 'html' | 'bundle') => {
    setBusy(format)
    try {
      await flushDrafts()
      const res = await window.wirestoat.notebook.exportAll({ redact, format, includeClosed })
      if (res) {
        notify(`Exported ${res.count} finding${res.count === 1 ? '' : 's'} to ${res.path}`, 'success')
        onClose()
      }
    } catch (e) {
      notify(`Export failed: ${ipcMessage(e)}`, 'error')
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="overlay-backdrop dim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        className="dialog"
        ref={modalFocus}
        role="dialog"
        aria-modal="true"
        aria-label="Export Full Engagement Report"
        style={{ width: 'min(820px, 92vw)', maxHeight: '86vh', display: 'flex', flexDirection: 'column', gap: 10 }}
      >
        <div className="set-head">
          <h2>Export Full Engagement Report</h2>
          <button className="icon-btn sm" onClick={onClose} aria-label="Close">
            <Icon name="close" size={12} />
          </button>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12 }}>
          <label className="check-sm">
            <input type="checkbox" checked={redact} onChange={(e) => setRedact(e.target.checked)} />
            Redact auth headers, cookies, JWTs, API keys &amp; emails
          </label>
          <label className="check-sm">
            <input type="checkbox" checked={includeClosed} onChange={(e) => setIncludeClosed(e.target.checked)} />
            Include False Positive &amp; Resolved
          </label>
          <span className="muted small">
            {redact ? `${redactedInfo.count} sensitive value${redactedInfo.count === 1 ? '' : 's'} masked` : 'Redaction disabled'}
          </span>
        </div>
        <pre className="dec-step-out final selectable" style={{ flex: 1, maxHeight: '50vh' }}>
          {preview}
        </pre>
        <div className="actions" style={{ marginTop: 0 }}>
          <button className="btn" onClick={() => copyText(preview, redact ? 'Full redacted Markdown copied' : 'Full Markdown copied')}>
            <Icon name="copy" size={11} /> Copy Markdown
          </button>
          <button className="btn" disabled={busy !== null} onClick={() => void runExport('html')}>
            {busy === 'html' ? 'Exporting…' : 'Export HTML…'}
          </button>
          <button className="btn primary" disabled={busy !== null} onClick={() => void runExport('bundle')}>
            {busy === 'bundle' ? 'Exporting…' : 'Export Bundle (MD + HTML + Images)…'}
          </button>
        </div>
      </div>
    </div>
  )
}

/** Notebook: findings built from saved evidence with structured security report fields. */
export function NotebookView() {
  const { findings, selectedId, select, create } = useNotebook()
  const [showExportAll, setShowExportAll] = useState(false)
  const selected = findings.find((f) => f.id === selectedId) ?? findings[0]

  if (!findings.length) {
    return (
      <div className="panel-empty">
        <div style={{ maxWidth: 380 }}>
          <p style={{ color: 'var(--text)', margin: '0 0 6px' }}>No findings yet</p>
          <p className="muted" style={{ margin: '0 0 12px', lineHeight: 1.55 }}>
            Right-click a request and choose <b>Add to Finding…</b>, or save a Repeater attempt, an Auto-Authz result, an endpoint, or a WebSocket
            message. Each finding keeps structured report fields, CVSS score, evidence, and redacted export — all stored locally.
          </p>
          <button className="btn" onClick={() => void create('Untitled finding')}>
            New finding
          </button>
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
          <button className="btn xs ghost" title="Export all findings in this project as Markdown or HTML report" onClick={() => setShowExportAll(true)}>
            Export All…
          </button>
          <button className="icon-btn sm" title="New finding" onClick={() => void create('Untitled finding')}>
            <Icon name="plus" size={12} />
          </button>
        </div>
        <div className="mlist">
          {findings.map((f) => (
            <div key={f.id} className={`nb-item${f.id === selected?.id ? ' selected' : ''}`} onClick={() => select(f.id)}>
              <div className="nb-item-title">{f.title}</div>
              <div className="nb-item-meta">
                {f.severity && <span className={`sev-pill sev-${f.severity.toLowerCase()}`}>{f.severity}</span>}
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
      {showExportAll && <ExportAllReportDialog findings={findings} onClose={() => setShowExportAll(false)} />}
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
  const [showCvss, setShowCvss] = useState(false)
  const [showReportSections, setShowReportSections] = useState(!!(f.steps || f.impact || f.remediation))
  const [showExport, setShowExport] = useState(false)

  const screenshot = async () => {
    if (!tab) return notify('Open a web page to take a screenshot', 'warning')
    try {
      const shot = await window.wirestoat.notebook.screenshot(tab.id)
      if (!shot) return notify('Open a web page to take a screenshot', 'warning')
      await addEvidence(f.id, { kind: 'screenshot', dataUrl: shot.dataUrl, url: shot.url, summary: tab.title || shot.url })
      notify('Screenshot added', 'success')
    } catch (e) {
      notify(ipcMessage(e), 'error')
    }
  }

  const deleteFinding = async () => {
    try {
      await remove(f.id)
    } catch (e) {
      notify(ipcMessage(e), 'error')
    }
  }

  const deleteEvidence = async (evidenceId: string) => {
    try {
      await removeEvidence(f.id, evidenceId)
    } catch (e) {
      notify(ipcMessage(e), 'error')
    }
  }

  return (
    <div className="nb-detail">
      <div className="nb-head">
        <input className="nb-title" value={f.title} onChange={(e) => update(f.id, { title: e.target.value })} spellCheck={false} aria-label="Finding title" />
        <select
          className="select sm"
          value={f.severity ?? ''}
          onChange={(e) => update(f.id, { severity: (e.target.value || null) as FindingSeverity | null })}
          aria-label="Severity"
        >
          <option value="">Severity…</option>
          {FINDING_SEVERITIES.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
        <button className={`btn sm${showCvss ? ' on' : ''}`} onClick={() => setShowCvss((v) => !v)} title="Open CVSS v3.1 Base Score calculator">
          {f.cvssScore !== undefined ? `CVSS ${f.cvssScore.toFixed(1)}` : 'CVSS'}
        </button>
        <select className="select" value={f.status} onChange={(e) => update(f.id, { status: e.target.value as FindingStatus })} aria-label="Status">
          {FINDING_STATUSES.map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
      </div>

      {showCvss && (
        <CvssCalculator
          vector={f.cvssVector}
          onApply={(res) => update(f.id, { cvssScore: res.score, severity: res.severity, cvssVector: res.vector })}
        />
      )}

      <div className="nb-meta-row">
        <input
          className="input sm mono"
          style={{ width: 130 }}
          value={f.cwe ?? ''}
          placeholder="CWE-639"
          spellCheck={false}
          onChange={(e) => update(f.id, { cwe: e.target.value })}
        />
        <input
          className="input sm mono grow"
          value={f.asset ?? ''}
          placeholder="Affected asset / endpoint (e.g. api.example.com/v1/orders/:id)"
          spellCheck={false}
          onChange={(e) => update(f.id, { asset: e.target.value })}
        />
        <input
          className="input sm"
          style={{ width: 170 }}
          value={tags}
          placeholder="Tags: idor, authz"
          spellCheck={false}
          onChange={(e) => {
            setTags(e.target.value)
            update(f.id, { tags: e.target.value.split(',').map(t => t.trim()).filter(Boolean) })
          }}
        />
        <button className={`btn xs ghost${showReportSections ? ' active' : ''}`} onClick={() => setShowReportSections((v) => !v)}>
          {showReportSections ? 'Hide' : 'Show'} Steps / Impact / Fix
        </button>
      </div>

      <textarea
        className="textarea nb-notes"
        value={f.notes}
        placeholder="Summary: what did you observe?"
        onChange={(e) => update(f.id, { notes: e.target.value })}
      />

      {showReportSections && (
        <div className="nb-report-grid">
          <textarea
            className="textarea"
            rows={3}
            value={f.steps ?? ''}
            placeholder="Steps to reproduce…"
            onChange={(e) => update(f.id, { steps: e.target.value })}
          />
          <textarea
            className="textarea"
            rows={3}
            value={f.impact ?? ''}
            placeholder="Security impact…"
            onChange={(e) => update(f.id, { impact: e.target.value })}
          />
          <textarea
            className="textarea"
            rows={2}
            value={f.remediation ?? ''}
            placeholder="Recommended remediation…"
            onChange={(e) => update(f.id, { remediation: e.target.value })}
          />
        </div>
      )}

      <div className="pane-title">
        Evidence
        <span className="grow" />
        <button className="btn sm ghost" onClick={() => void screenshot()} title="Capture the current page into this finding">
          + Screenshot of page
        </button>
      </div>
      <div className="nb-evidence">
        {f.evidence.length === 0 && <div className="muted pad">No evidence yet. Use “Add to Finding…” on a request, attempt, Auto-Authz entry, endpoint or message.</div>}
        {f.evidence.map((e) => (
          <div key={e.id} className="ev-row">
            <span className="ev-kind">{evidenceLabel(e)}</span>
            {e.kind === 'screenshot' ? (
              <button className="ev-shot" onClick={() => setViewing(e)} title="View screenshot">
                {/^data:image\/(jpeg|png);base64,/i.test(e.dataUrl) && <img src={e.dataUrl} alt="" />}
                <span className="ev-summary">{e.summary}</span>
              </button>
            ) : (
              <>
                <button
                  className="ev-summary link-like"
                  onClick={() => (e.snapshot ? setSavedEvidence(e) : openEvidence(e) || notify('That item is no longer available in this session', 'warning'))}
                  title={e.snapshot ? 'View saved snapshot' : 'Open in workspace'}
                >
                  {e.summary}
                </button>
                {e.snapshot && (
                  <button
                    className="btn xs ghost"
                    onClick={() => openEvidence(e) || notify('That item is no longer available in this session', 'warning')}
                    title="Jump to live item in workspace"
                  >
                    Open
                  </button>
                )}
              </>
            )}
            <button className="icon-btn sm" title="Remove from finding" onClick={() => void deleteEvidence(e.id)}>
              <Icon name="close" size={11} />
            </button>
          </div>
        ))}
      </div>
      <div className="nb-foot">
        <button className="btn sm primary" onClick={() => setShowExport(true)}>
          <Icon name="copy" size={11} /> Export / Redact Report…
        </button>
        <button className="btn sm" onClick={() => copyText(findingToMarkdown(f, { redact: true }), 'Redacted Markdown copied')}>
          Copy Redacted MD
        </button>
        <span className="grow" />
        {confirmDelete ? (
          <>
            <span className="muted small">Delete this finding?</span>
            <button className="btn sm" onClick={() => setConfirmDelete(false)}>
              Cancel
            </button>
            <button className="btn sm danger" onClick={() => void deleteFinding()}>
              Delete
            </button>
          </>
        ) : (
          <button className="btn sm ghost" onClick={() => setConfirmDelete(true)}>
            Delete finding
          </button>
        )}
      </div>
      {viewing && <Lightbox shot={viewing} onClose={() => setViewing(null)} />}
      {savedEvidence?.snapshot && <SavedEvidence evidence={savedEvidence} onClose={() => setSavedEvidence(null)} />}
      {showExport && <ExportReportDialog f={f} onClose={() => setShowExport(false)} />}
    </div>
  )
}

function SavedEvidence({ evidence, onClose }: { evidence: Evidence; onClose: () => void }) {
  useOverlay(true)
  const notify = useUi((s) => s.notify)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  const text = evidenceSnapshotText(evidence.snapshot!)
  return (
    <div className="overlay-backdrop dim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog" ref={modalFocus} role="dialog" aria-modal="true" aria-label="Saved evidence" style={{ width: 'min(1000px, 90vw)', maxHeight: '85vh', overflow: 'auto' }}>
        <h2>{evidence.summary}</h2>
        <button className="btn" onClick={() => copyText(text, 'Saved evidence copied')}>
          Copy evidence
        </button>{' '}
        <button
          className="btn"
          onClick={() => {
            if (openEvidence(evidence)) onClose()
            else notify('That item is no longer available in this session', 'warning')
          }}
        >
          Open in workspace
        </button>{' '}
        <button className="btn" onClick={onClose}>
          Close
        </button>
        {text.length > 1024 * 1024 && <p className="notice">Preview limited to 1 MiB. Copy evidence or export the project for the saved content.</p>}
        <pre className="code selectable" style={{ whiteSpace: 'pre-wrap' }}>
          {text.slice(0, 1024 * 1024)}
        </pre>
      </div>
    </div>
  )
}

function Lightbox({ shot, onClose }: { shot: { dataUrl: string; url: string }; onClose: () => void }) {
  useOverlay(true)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <div className="overlay-backdrop dim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <figure className="lightbox" ref={modalFocus} role="dialog" aria-modal="true" aria-label="Image preview">
        {/^data:image\/(jpeg|png);base64,/i.test(shot.dataUrl) && <img src={shot.dataUrl} alt="" />}
        <figcaption className="muted small mono">{shot.url}</figcaption>
      </figure>
    </div>
  )
}
