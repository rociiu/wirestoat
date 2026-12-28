import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import type { Note } from '@shared/types'
import { noteLinkLabel } from '@shared/notebook'
import { useNotes } from '@/notesStore'
import { openNoteLink } from '@/lib/noteLinks'
import { useUi } from '@/store'
import { Icon } from '@/components/Icon'

/** Notes: free-form investigation notes, each linking the objects it refers to. */
export function NotesView() {
  const projectId = useUi(s => s.project?.id)
  return <ProjectNotes key={projectId} />
}

function ProjectNotes() {
  const { notes, selectedId, create, update, removeLink } = useNotes()
  const [filter, setFilter] = useState('')
  const title = useRef<HTMLInputElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const note = notes.find((n) => n.id === selectedId)

  useLayoutEffect(() => {
    if (!notes.length) setFilter('')
  }, [notes.length])

  async function newNote() {
    try {
      const created = await create('Untitled note')
      setFilter('')
      requestAnimationFrame(() => {
        if (useNotes.getState().selectedId === created.id) title.current?.select()
      })
    } catch {
      useUi.getState().notify('Could not create the note. Try again.', 'error')
    }
  }

  return (
    <div className="notes-view">
      <div className="notes-list">
        <div className="nl-head">
          <div className="search sm">
            <Icon name="search" size={12} />
            <input ref={search} disabled={!notes.length} aria-label="Filter notes" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter notes…" spellCheck={false}
              onKeyDown={(event) => {
                if (event.key === 'Escape' && filter) {
                  event.stopPropagation()
                  setFilter('')
                }
              }}
            />
          </div>
          <button className="icon-btn sm" title="New note" aria-label="New note" onClick={() => void newNote()}>
            <Icon name="plus" size={13} />
          </button>
        </div>
        <NoteList notes={notes} selectedId={selectedId} filter={filter} clear={() => {
          setFilter('')
          search.current?.focus()
        }} />
      </div>
      <div className="note-body">
        {note ? (
          <>
            <div className="note-head">
              <input ref={title} className="note-title" placeholder="Untitled note" value={note.title} spellCheck={false} onChange={(e) => update(note.id, { title: e.target.value })} aria-label="Note title" />
              <DeleteNote key={note.id} id={note.id} />
            </div>
            <textarea
              className="textarea note-text"
              aria-label="Note text"
              value={note.body}
              spellCheck={false}
              placeholder="Start writing…"
              onChange={(e) => update(note.id, { body: e.target.value })}
            />
            <div className="note-links">
              <div className="nlk-title">Linked objects <span className="muted">{note.links.length}</span></div>
              {note.links.length === 0 && <div className="muted small pad-x">Nothing linked yet.</div>}
              {note.links.map((l) => (
                <div key={l.id} className="nlk-row">
                  <span className="nlk-kind">{noteLinkLabel(l)}</span>
                  <button className="nlk-open" title="Open this object" onClick={() => !openNoteLink(l) && useUi.getState().notify('That object is no longer available in this session', 'warning')}>
                    {l.summary}
                  </button>
                  <button className="icon-btn sm" aria-label="Remove link" onClick={() => void removeLink(note.id, l.id)}>
                    <Icon name="close" size={11} />
                  </button>
                </div>
              ))}
            </div>
          </>
        ) : (
          <div className="notes-empty">
            <span className="notes-mark"><Icon name="note" size={24} /></span>
            <h2>{notes.length ? 'Select a note' : 'Your project notes'}</h2>
            <p>{notes.length ? 'Choose a note from the list or start a new one.' : 'Keep ideas, decisions and reminders with this project.'}</p>
            <button className="btn primary" onClick={() => void newNote()}><Icon name="plus" size={14} />Create note</button>
          </div>
        )}
      </div>
    </div>
  )
}

// Both densities fit a single title and metadata line in this height.
const ROW_HEIGHT = 57

function NoteList({ notes, selectedId, filter, clear }: {
  notes: Note[]
  selectedId: string | null
  filter: string
  clear(): void
}) {
  const list = useRef<HTMLDivElement>(null)
  const select = useNotes(s => s.select)
  // Edits replace just one note object. Remember matches for unchanged notes
  // while this filter is active, without retaining old revisions or body copies.
  const matches = useMemo(() => {
    const query = filter.toLowerCase()
    const cache = new WeakMap<Note, boolean>()
    return (note: Note) => {
      const cached = cache.get(note)
      if (cached !== undefined) return cached
      const match = `${note.title} ${note.body}`.toLowerCase().includes(query)
      cache.set(note, match)
      return match
    }
  }, [filter])
  const shown = useMemo(() => filter ? notes.filter(matches) : notes, [notes, filter, matches])
  const selectedIndex = shown.findIndex(n => n.id === selectedId)
  const rows = useVirtualizer({
    count: shown.length,
    getScrollElement: () => list.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 5
  })

  // A selected note can be outside the mounted range after filtering or an autosave reorder.
  useLayoutEffect(() => {
    if (selectedIndex >= 0) rows.scrollToIndex(selectedIndex, { align: 'auto' })
    else rows.scrollToOffset(0)
  }, [rows, selectedId, selectedIndex, filter])

  return (
    <div className="nl-scroll" ref={list}>
      {shown.length === 0 && filter && (
        <div className="notes-no-match">
          <span role="status">No matching notes</span>
          <button className="btn sm" onClick={clear}>Clear filter</button>
        </div>
      )}
      <div style={{ height: rows.getTotalSize(), position: 'relative' }}>
        {rows.getVirtualItems().map(row => {
          const n = shown[row.index]
          return (
            <button key={n.id} aria-current={n.id === selectedId || undefined}
              className={`nl-item${n.id === selectedId ? ' on' : ''}`}
              style={{ position: 'absolute', top: row.start, height: row.size }}
              onClick={() => select(n.id)}>
              <span className="nl-title" title={n.title}>{n.title || 'Untitled note'}</span>
              <span className="nl-meta muted small">{n.links.length ? `${n.links.length} linked` : 'no links'} · {new Date(n.updatedAt).toLocaleDateString()}</span>
            </button>
          )
        })}
      </div>
    </div>
  )
}

function DeleteNote({ id }: { id: string }) {
  const [confirm, setConfirm] = useState(false)
  const cancel = useRef<HTMLButtonElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const restore = useRef(false)
  useLayoutEffect(() => {
    if (confirm) cancel.current?.focus()
    else if (restore.current) trigger.current?.focus()
    restore.current = confirm
  }, [confirm])
  const [busy, setBusy] = useState(false)

  async function remove() {
    setBusy(true)
    try {
      await useNotes.getState().remove(id)
    } catch {
      setBusy(false)
      useUi.getState().notify('Could not delete the note. Check save status and try again.', 'error')
    }
  }

  if (confirm) return (
    <div className="note-confirm" role="group" aria-label="Delete note?" onKeyDown={event => {
      if (event.key === 'Escape' && !busy) setConfirm(false)
    }}>
      <button ref={cancel} className="btn sm" disabled={busy} aria-label="Cancel deletion" onClick={() => setConfirm(false)}>Cancel</button>
      <button className="btn sm danger" disabled={busy} aria-label="Confirm deletion" onClick={() => void remove()}>Delete note</button>
    </div>
  )
  return (
    <button ref={trigger} className="icon-btn sm" title="Delete note" aria-label="Delete note" onClick={() => setConfirm(true)}>
      <Icon name="trash" size={13} />
    </button>
  )
}
