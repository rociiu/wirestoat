import { modalFocus } from '@/lib/modalFocus'
import { useState } from 'react'
import type { EvidenceInput } from '@shared/types'
import { evidenceLabel } from '@shared/notebook'
import { useUi } from '@/store'
import { useNotebook } from '@/notebookStore'
import { ipcMessage } from '@/replayStore'
import { useOverlay } from '@/components/Menu'
import { WrappingInput } from '@/components/WrappingInput'
import { StatusPill } from './NotebookView'

const NEW = '__new__'

/** "Save to Notebook…": add the evidence to a new finding or an existing one. */
export function SaveEvidenceDialog({ evidence, suggestedTitle }: { evidence: EvidenceInput; suggestedTitle: string }) {
  const openDialog = useUi((s) => s.openDialog)
  const notify = useUi((s) => s.notify)
  const { findings, create, addEvidence, select } = useNotebook()
  const [target, setTarget] = useState(NEW)
  const [title, setTitle] = useState(suggestedTitle)
  const [saving, setSaving] = useState(false)
  const close = () => {
    if (useUi.getState().dialog?.kind === 'saveEvidence') openDialog(null)
  }
  useOverlay(true)

  const save = async () => {
    if (saving) return
    setSaving(true)
    try {
      if (target === NEW) {
        const f = await create(title, [evidence])
        notify(`Saved to “${f.title}”`, 'success')
      } else {
        await addEvidence(target, evidence)
        select(target)
        notify(`Added to “${findings.find((f) => f.id === target)?.title}”`, 'success')
      }
      close()
    } catch (e) {
      notify(ipcMessage(e), 'error')
      setSaving(false)
    }
  }

  return (
    <div className="overlay-backdrop dim" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <form
        className="dialog save-evidence"
        ref={modalFocus}
        role="dialog"
        aria-modal="true"
        aria-label="Add to Finding"
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation()
            close()
          }
        }}
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        <h2>Add to Finding</h2>
        <div className="ev-preview">
          <span className="ev-kind">{evidenceLabel(evidence as never)}</span>
          <span className="mono small">{evidence.summary}</span>
        </div>
        <div className="set-list se-list">
          <label className="set-row">
            <input type="radio" name="target" checked={target === NEW} onChange={() => setTarget(NEW)} />
            <span className="nowrap">New finding</span>
            <WrappingInput data-initial-focus
              className="input grow"
              value={title}
              onChange={setTitle}
              onFocus={() => setTarget(NEW)}
              spellCheck={false}
              aria-label="Finding title"
            />
          </label>
          {findings.map((f) => (
            <label key={f.id} className="set-row">
              <input type="radio" name="target" checked={target === f.id} onChange={() => setTarget(f.id)} />
              <span className="grow">{f.title}</span>
              <StatusPill status={f.status} />
              <span className="muted small">{f.evidence.length}</span>
            </label>
          ))}
        </div>
        <div className="actions">
          <button type="button" className="btn" onClick={close}>Cancel</button>
          <button type="submit" className="btn primary" disabled={saving || (target === NEW && !title.trim())}>
            {saving ? 'Saving…' : target === NEW ? 'Create finding' : 'Add to finding'}
          </button>
        </div>
      </form>
    </div>
  )
}
