import { create } from 'zustand'
import type { ReplayAttempt, ReplayRequest, ReplayRequestSnapshot } from '@shared/types'
import { useUi } from './store'
import { projectGeneration, isCurrentProject } from './lib/projectGeneration'
import { ipcMessage } from './lib/ipcError'
import { notifyFlusherState, registerFlusher } from './lib/drafts'
import { openIntruder } from './intruderStore'

export { ipcMessage }

export interface ReplayItem {
  replay: ReplayRequest
  /** What is currently in the editor (may differ from the last persisted request). */
  draft: ReplayRequestSnapshot
  attempts: ReplayAttempt[]
  selectedAttemptId: string | null
  /** Incremented whenever an attempt is restored so RequestFields refreshes even on re-clicking the same attempt. */
  restoreSeq: number
  sending: boolean
  loaded: boolean
}

interface ReplayState {
  items: ReplayItem[]
  activeId: string | null
  init(replays: ReplayRequest[]): void
  add(replay: ReplayRequest): void
  remove(id: string): void
  setActive(id: string): void
  setDraft(id: string, draft: ReplayRequestSnapshot): void
  rename(id: string, name: string): void
  send(id: string): Promise<void>
  sendParallel(id: string, count: number): Promise<void>
  cancel(id: string): void
  /** Replay As: send once per identity (null = no credentials). Resolves true on success. */
  sendAs(id: string, targets: Array<string | null>): Promise<boolean>
  selectAttempt(id: string, attemptId: string): void
}

const persistTimers = new Map<string, ReturnType<typeof setTimeout>>()
const pendingDrafts = new Map<string, ReplayRequestSnapshot>()
const loadingAttempts = new Map<string, Promise<ReplayAttempt[]>>()

function clearPendingDraft(id: string): void {
  clearTimeout(persistTimers.get(id))
  persistTimers.delete(id)
  if (pendingDrafts.delete(id)) notifyFlusherState()
}

registerFlusher(
  async () => {
    const entries = [...pendingDrafts.entries()]
    for (const [id] of entries) {
      clearTimeout(persistTimers.get(id))
      persistTimers.delete(id)
      pendingDrafts.delete(id)
    }
    notifyFlusherState()
    if (!entries.length) return
    await Promise.allSettled(entries.map(([id, request]) => window.wirestoat.replay.update(id, { request })))
  },
  () => pendingDrafts.size > 0
)

function patch(items: ReplayItem[], id: string, fn: (i: ReplayItem) => Partial<ReplayItem>): ReplayItem[] {
  return items.map((i) => (i.replay.id === id ? { ...i, ...fn(i) } : i))
}

export const useReplay = create<ReplayState>((set, get) => ({
  items: [],
  activeId: null,

  init: (replays) => {
    for (const timer of persistTimers.values()) clearTimeout(timer)
    persistTimers.clear()
    pendingDrafts.clear()
    loadingAttempts.clear()
    notifyFlusherState()
    set({
      items: replays.map((r) => ({ replay: r, draft: r.request, attempts: [], selectedAttemptId: null, restoreSeq: 0, sending: false, loaded: false })),
      activeId: replays[0]?.id ?? null
    })
    if (replays[0]) void loadAttempts(replays[0].id)
  },

  add: (replay) => {
    if (replay.projectId !== useUi.getState().project?.id) return
    set((s) => ({
      items: [...s.items, { replay, draft: replay.request, attempts: [], selectedAttemptId: null, restoreSeq: 0, sending: false, loaded: true }],
      activeId: replay.id
    }))
  },

  remove: (id) => {
    clearPendingDraft(id)
    void window.wirestoat.replay.remove(id)
    set((s) => {
      const items = s.items.filter((i) => i.replay.id !== id)
      return { items, activeId: s.activeId === id ? (items[items.length - 1]?.replay.id ?? null) : s.activeId }
    })
  },

  setActive: (activeId) => {
    set({ activeId })
    if (activeId) void ensureAttemptsLoaded(activeId)
  },

  setDraft: (id, draft) => {
    set((s) => ({ items: patch(s.items, id, () => ({ draft })) }))
    pendingDrafts.set(id, draft)
    notifyFlusherState()
    // Persist edits shortly after typing stops so a restart restores the editor.
    clearTimeout(persistTimers.get(id))
    persistTimers.set(
      id,
      setTimeout(() => {
        persistTimers.delete(id)
        pendingDrafts.delete(id)
        notifyFlusherState()
        void window.wirestoat.replay.update(id, { request: draft })
      }, 500)
    )
  },

  rename: (id, name) => {
    set((s) => ({ items: patch(s.items, id, (i) => ({ replay: { ...i.replay, name } })) }))
    void window.wirestoat.replay.update(id, { name })
  },

  send: async (id) => {
    const gen = projectGeneration()
    const item = get().items.find((i) => i.replay.id === id)
    if (!item || item.sending) return
    clearPendingDraft(id)
    set((s) => ({ items: patch(s.items, id, () => ({ sending: true })) }))
    try {
      const attempt = await window.wirestoat.replay.send(id, item.draft)
      if (!isCurrentProject(gen)) return
      set((s) => ({
        items: patch(s.items, id, (i) => ({ attempts: [...i.attempts, attempt], selectedAttemptId: attempt.id, sending: false }))
      }))
    } catch (e) {
      if (!isCurrentProject(gen)) return
      set((s) => ({ items: patch(s.items, id, () => ({ sending: false })) }))
      useUi.getState().notify(`Send failed: ${ipcMessage(e)}`, 'error')
    }
  },

  sendParallel: async (id, count) => {
    const gen = projectGeneration()
    const item = get().items.find((i) => i.replay.id === id)
    if (!item || item.sending) return
    clearPendingDraft(id)
    set((s) => ({ items: patch(s.items, id, () => ({ sending: true })) }))
    try {
      const attempts = await window.wirestoat.replay.sendParallel(id, item.draft, count)
      if (!isCurrentProject(gen)) return
      set((s) => ({
        items: patch(s.items, id, (i) => ({
          attempts: [...i.attempts, ...attempts],
          selectedAttemptId: attempts[attempts.length - 1]?.id ?? i.selectedAttemptId,
          sending: false
        }))
      }))
      const statuses = new Map<number, number>()
      for (const a of attempts) if (a.response) statuses.set(a.response.status, (statuses.get(a.response.status) ?? 0) + 1)
      const summary = [...statuses.entries()].map(([code, n]) => `${n}×${code}`).join(', ')
      useUi.getState().notify(`Parallel burst (${attempts.length}): ${summary || 'completed'}`, 'success')
    } catch (e) {
      if (!isCurrentProject(gen)) return
      set((s) => ({ items: patch(s.items, id, () => ({ sending: false })) }))
      useUi.getState().notify(`Parallel burst failed: ${ipcMessage(e)}`, 'error')
    }
  },

  cancel: (id) => {
    void window.wirestoat.replay.cancel(id)
  },

  sendAs: async (id, targets) => {
    const gen = projectGeneration()
    const item = get().items.find((i) => i.replay.id === id)
    if (!item || item.sending) return false
    clearPendingDraft(id)
    set((s) => ({ items: patch(s.items, id, () => ({ sending: true })) }))
    try {
      const attempts = await window.wirestoat.replay.sendAs(id, item.draft, targets)
      if (!isCurrentProject(gen)) return false
      set((s) => ({
        items: patch(s.items, id, (i) => ({ attempts: [...i.attempts, ...attempts], selectedAttemptId: attempts[0]?.id ?? i.selectedAttemptId, sending: false }))
      }))
      return true
    } catch (e) {
      if (!isCurrentProject(gen)) return false
      set((s) => ({ items: patch(s.items, id, () => ({ sending: false })) }))
      useUi.getState().notify(`Replay As failed: ${ipcMessage(e)}`, 'error')
      return false
    }
  },

  selectAttempt: (id, attemptId) => {
    const item = get().items.find((i) => i.replay.id === id)
    const attempt = item?.attempts.find((a) => a.id === attemptId)
    if (!item || !attempt) return
    clearPendingDraft(id)
    // Clicking an attempt restores both its request (into the editor) and its response.
    // Replay As attempts carry another identity's credentials, so they leave the editor alone.
    set((s) => ({
      items: patch(s.items, id, (i) =>
        attempt.identity
          ? { selectedAttemptId: attemptId }
          : { selectedAttemptId: attemptId, draft: attempt.request, restoreSeq: i.restoreSeq + 1 }
      )
    }))
    if (!attempt.identity) void window.wirestoat.replay.update(id, { request: attempt.request })
  }
}))

function mergeAttempts(loaded: ReplayAttempt[], existing: ReplayAttempt[]): ReplayAttempt[] {
  if (!existing.length) return loaded
  const byId = new Map<string, ReplayAttempt>()
  for (const a of loaded) byId.set(a.id, a)
  for (const a of existing) if (!byId.has(a.id)) byId.set(a.id, a)
  return [...byId.values()].sort((a, b) => a.number - b.number || a.sentAt - b.sentAt)
}

async function loadAttempts(id: string): Promise<ReplayAttempt[]> {
  const inflight = loadingAttempts.get(id)
  if (inflight) return inflight
  const generation = projectGeneration()
  const task = (async (): Promise<ReplayAttempt[]> => {
    try {
      const attempts = await window.wirestoat.replay.attempts(id)
      if (!isCurrentProject(generation)) return []
      let mergedResult: ReplayAttempt[] = attempts
      useReplay.setState((s) => ({
        items: patch(s.items, id, (item) => {
          const merged = mergeAttempts(attempts, item.attempts)
          mergedResult = merged
          return {
            attempts: merged,
            loaded: true,
            selectedAttemptId: item.selectedAttemptId ?? merged[merged.length - 1]?.id ?? null
          }
        })
      }))
      return mergedResult
    } catch {
      if (!isCurrentProject(generation)) return []
      return useReplay.getState().items.find((i) => i.replay.id === id)?.attempts ?? []
    }
  })()
  loadingAttempts.set(id, task)
  void task.finally(() => {
    if (loadingAttempts.get(id) === task) loadingAttempts.delete(id)
  })
  return task
}

export async function ensureAttemptsLoaded(id: string): Promise<ReplayAttempt[]> {
  const item = useReplay.getState().items.find((i) => i.replay.id === id)
  if (!item) return []
  if (item.loaded) return item.attempts
  return loadAttempts(id)
}

/** Create a Replay from a captured request and show it. */
export async function sendToReplay(requestId: string): Promise<string | null> {
  const gen = projectGeneration()
  try {
    const replay = await window.wirestoat.replay.create({ fromRequestId: requestId })
    if (!isCurrentProject(gen)) return null
    useReplay.getState().add(replay)
    useUi.getState().showWorkspace('replay', 'requests')
    return replay.id
  } catch (e) {
    if (isCurrentProject(gen)) useUi.getState().notify(ipcMessage(e), 'error')
    return null
  }
}

/** Traffic → "Send to Intruder": the request becomes a Repeater tab and the Intruder workspace opens. */
export async function sendToIntruder(requestId: string): Promise<void> {
  const replayId = await sendToReplay(requestId)
  if (replayId) openIntruder(replayId)
}

export function openReplayAs(replayId: string): void {
  useUi.getState().openDialog({ kind: 'replayAs', replayId })
}

/** Traffic → "Replay As…": the request becomes a Replay tab, then the identity picker opens. */
export async function replayAsFromRequest(requestId: string): Promise<void> {
  const id = await sendToReplay(requestId)
  if (id) openReplayAs(id)
}

/** Promote a concrete request (e.g. one Intruder result) into a persistent Replay tab. */
export async function createReplayFrom(request: ReplayRequestSnapshot, name?: string): Promise<ReplayRequest | null> {
  const gen = projectGeneration()
  try {
    const replay = await window.wirestoat.replay.create({ request, name })
    if (!isCurrentProject(gen)) return null
    useReplay.getState().add(replay)
    useUi.getState().showWorkspace('replay', 'requests')
    return replay
  } catch (e) {
    if (isCurrentProject(gen)) useUi.getState().notify(ipcMessage(e), 'error')
    return null
  }
}

export async function newBlankReplay(): Promise<ReplayRequest | null> {
  const gen = projectGeneration()
  try {
    const replay = await window.wirestoat.replay.create({ request: { method: 'GET', url: 'https://', headers: [], body: '' }, name: 'New request' })
    if (!isCurrentProject(gen)) return null
    useReplay.getState().add(replay)
    useUi.getState().showWorkspace('replay', 'requests')
    return replay
  } catch (e) {
    if (isCurrentProject(gen)) useUi.getState().notify(ipcMessage(e), 'error')
    return null
  }
}
