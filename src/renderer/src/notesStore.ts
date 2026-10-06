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

const saveTimers = new Map<string, ReturnType<typeof setTimeout>>()
const pending = new Map<string, { title?: string; body?: string }>()

export const useNotes = create<NotesState>((set, get) => ({
  notes: [],
  selectedId: null,
  init: (notes) => {
    for (const timer of saveTimers.values()) clearTimeout(timer)
    saveTimers.clear()
    pending.clear()
    set({ notes, selectedId: notes[0]?.id ?? null })
  },
  select: (selectedId) => set({ selectedId }),
  put: (n) => {
    if (!n || n.projectId !== useUi.getState().project?.id) return
    set((s) => ({ notes: [n, ...s.notes.filter((x) => x.id !== n.id)].sort((a, b) => b.updatedAt - a.updatedAt) }))
  },
  create: async (title, links) => {
    const n = await window.tracebit.notes.create(title, links)
    get().put(n)
    if (n.projectId === useUi.getState().project?.id) set({ selectedId: n.id })
    return n
  },
  update: (id, patch) => {
    set((s) => ({ notes: s.notes.map((n) => (n.id === id ? { ...n, ...patch } : n)) }))
    pending.set(id, { ...pending.get(id), ...patch })
    clearTimeout(saveTimers.get(id))
    saveTimers.set(
      id,
      setTimeout(() => {
        const p = pending.get(id)
        pending.delete(id)
        if (p) void window.tracebit.notes.update(id, p)
      }, 400)
    )
  },
  addLink: async (id, link) => get().put(await window.tracebit.notes.addLink(id, link)),
  removeLink: async (id, linkId) => get().put(await window.tracebit.notes.removeLink(id, linkId)),
  remove: async (id) => {
    clearTimeout(saveTimers.get(id))
    pending.delete(id)
    await window.tracebit.notes.remove(id)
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
