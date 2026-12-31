import { modalFocus } from '@/lib/modalFocus'
import { useState } from 'react'
import type { NoteLinkInput } from '@shared/types'
import { noteLinkLabel } from '@shared/notebook'
import { useUi } from '@/store'
import { useNotes } from '@/notesStore'
import { ipcMessage } from '@/replayStore'
import { useOverlay } from '@/components/Menu'
import { WrappingInput } from '@/components/WrappingInput'

const NEW = '__new__'

/** "Add to Note…": attach the object to a new note or an existing one. */
export function AddToNoteDialog({ link, suggestedTitle }: { link: NoteLinkInput; suggestedTitle: string }) {
  const openDialog = useUi((s) => s.openDialog)
  const notify = useUi((s) => s.notify)
  const showWorkspace = useUi((s) => s.showWorkspace)
  const { notes, create, addLink, select } = useNotes()
  const [target, setTarget] = useState(NEW)
  const [title, setTitle] = useState(suggestedTitle)
  const [saving, setSaving] = useState(false)
  const close = () => {
    if (useUi.getState().dialog?.kind === 'addToNote') openDialog(null)
  }
  useOverlay(true)

  const save = async () => {
    if (saving) return
    setSaving(true)
    try {
      if (target === NEW) {
        const n = await create(title, [link])
        notify(`Added to note “${n.title}”`, 'success')
      } else {
        await addLink(target, link)
        select(target)
        notify(`Added to note “${notes.find((n) => n.id === target)?.title}”`, 'success')
      }
      showWorkspace('notes')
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
        aria-label="Add to Note"
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation()
            close()
          }
        }}
        onSubmit={(e) => (e.preventDefault(), void save())}
      >
        <h2>Add to Note</h2>
        <div className="ev-preview">
          <span className="ev-kind">{noteLinkLabel(link)}</span>
          <span className="mono small">{link.summary}</span>
        </div>
        <div className="set-list se-list">
          <label className="set-row">
            <input type="radio" name="note-target" checked={target === NEW} onChange={() => setTarget(NEW)} />
            <span className="nowrap">New note</span>
            <WrappingInput data-initial-focus className="input grow" value={title} onChange={setTitle} onFocus={() => setTarget(NEW)} spellCheck={false} aria-label="Note title" />
          </label>
          {notes.map((n) => (
            <label key={n.id} className="set-row">
              <input type="radio" name="note-target" checked={target === n.id} onChange={() => setTarget(n.id)} />
              <span className="grow">{n.title}</span>
              <span className="muted small">{n.links.length}</span>
            </label>
          ))}
        </div>
        <div className="actions">
          <button type="button" className="btn" onClick={close}>Cancel</button>
          <button type="submit" className="btn primary" disabled={saving || (target === NEW && !title.trim())}>
            {saving ? 'Saving…' : target === NEW ? 'Create note' : 'Add to note'}
          </button>
        </div>
      </form>
    </div>
  )
}
