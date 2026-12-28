import { draftQueue, flushDrafts } from './lib/drafts'
import { create } from 'zustand'
import type { Note, NoteLinkInput } from '@shared/types'
import { useUi } from './store'

interface NotesState {
  notes: Note[]
  selectedId: string | null
  init(notes: Note[]): void
  select(id: string | null): void
  put(n: Note | undefined): void
  create(title: string, links?: NoteLinkInput[]): Promise<Note>
  update(id: string, patch: { title?: string; body?: string }): void
  addLink(id: string, link: NoteLinkInput): Promise<void>
  removeLink(id: string, linkId: string): Promise<void>
  remove(id: string): Promise<void>
}

const enqueue = draftQueue<{ title?: string; body?: string }>(async (id, patch) => {
  const saved = await window.wirestoat.notes.update(id, patch)
  // A save can finish after further typing or link edits. Only accept its timestamp.
  if (saved) useNotes.setState(state => {
    const current = state.notes.find(n => n.id === id && n.projectId === saved.projectId)
    if (!current || current.updatedAt >= saved.updatedAt) return state
    const notes = state.notes.map(n => n === current ? { ...n, updatedAt: saved.updatedAt } : n)
    return { notes: notes.sort((a, b) => b.updatedAt - a.updatedAt) }
  })
  return saved
})

export const useNotes = create<NotesState>((set, get) => ({
  notes: [],
  selectedId: null,
  init: (notes) => {
    set({ notes, selectedId: notes[0]?.id ?? null })
  },
  select: (selectedId) => set({ selectedId }),
  put: (n) => {
    if (!n || n.projectId !== useUi.getState().project?.id) return
    set((s) => {
      // Link and attachment replies must never replace locally edited fields.
      const current = s.notes.find(x => x.id === n.id)
      const record = current ? { ...current, links: n.links, updatedAt: Math.max(current.updatedAt, n.updatedAt) } : n
      return { notes: [record, ...s.notes.filter(x => x.id !== n.id)].sort((a, b) => b.updatedAt - a.updatedAt) }
    })
  },
  create: async (title, links) => {
    const n = await window.wirestoat.notes.create(title, links)
    get().put(n)
    if (n.projectId === useUi.getState().project?.id) set({ selectedId: n.id })
    return n
  },
  update: (id, patch) => {
    set((s) => ({ notes: s.notes.map((n) => (n.id === id ? { ...n, ...patch } : n)) }))
    const project = useUi.getState().project
    if (project) enqueue(project.id, id, patch)
  },
  addLink: async (id, link) => get().put(await window.wirestoat.notes.addLink(id, link)),
  removeLink: async (id, linkId) => get().put(await window.wirestoat.notes.removeLink(id, linkId)),
  remove: async (id) => {
    const project = useUi.getState().project
    if (project) enqueue.cancel(project.id, id)
    await flushDrafts()
    await window.wirestoat.notes.remove(id)
    set((s) => {
      const notes = s.notes.filter((n) => n.id !== id)
      return { notes, selectedId: s.selectedId === id ? (notes[0]?.id ?? null) : s.selectedId }
    })
  }
}))

/** "Add to Note" from anywhere: opens a picker to choose a note (or a new one). */
export function addToNote(link: NoteLinkInput, suggestedTitle: string): void {
  useUi.getState().openDialog({ kind: 'addToNote', link, suggestedTitle })
}
