import { create } from 'zustand'
import type { ReplayAttempt, ReplayRequest, ReplayRequestSnapshot } from '@shared/types'
import { useUi } from './store'
import { projectGeneration, isCurrentProject } from './lib/projectGeneration'

export interface ReplayItem {
  replay: ReplayRequest
  /** What is currently in the editor (may differ from the last persisted request). */
  draft: ReplayRequestSnapshot
  attempts: ReplayAttempt[]
  selectedAttemptId: string | null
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
  cancel(id: string): void
  /** Replay As: send once per identity (null = no credentials). Resolves true on success. */
  sendAs(id: string, targets: Array<string | null>): Promise<boolean>
  selectAttempt(id: string, attemptId: string): void
}

const persistTimers = new Map<string, ReturnType<typeof setTimeout>>()

function patch(items: ReplayItem[], id: string, fn: (i: ReplayItem) => Partial<ReplayItem>): ReplayItem[] {
  return items.map((i) => (i.replay.id === id ? { ...i, ...fn(i) } : i))
}

export const useReplay = create<ReplayState>((set, get) => ({
  items: [],
  activeId: null,

  init: (replays) => {
    for (const timer of persistTimers.values()) clearTimeout(timer)
    persistTimers.clear()
    set({
      items: replays.map((r) => ({ replay: r, draft: r.request, attempts: [], selectedAttemptId: null, sending: false, loaded: false })),
      activeId: replays[0]?.id ?? null
    })
    for (const r of replays) void loadAttempts(r.id)
  },

  add: (replay) => {
    if (replay.projectId !== useUi.getState().project?.id) return
    set((s) => ({
      items: [...s.items, { replay, draft: replay.request, attempts: [], selectedAttemptId: null, sending: false, loaded: true }],
      activeId: replay.id
    }))
  },

  remove: (id) => {
    void window.tracebit.replay.remove(id)
    set((s) => {
      const items = s.items.filter((i) => i.replay.id !== id)
      return { items, activeId: s.activeId === id ? (items[items.length - 1]?.replay.id ?? null) : s.activeId }
    })
  },

  setActive: (activeId) => set({ activeId }),

  setDraft: (id, draft) => {
    set((s) => ({ items: patch(s.items, id, () => ({ draft })) }))
    // Persist edits shortly after typing stops so a restart restores the editor.
    clearTimeout(persistTimers.get(id))
    persistTimers.set(
      id,
      setTimeout(() => void window.tracebit.replay.update(id, { request: draft }), 500)
    )
  },

  rename: (id, name) => {
    set((s) => ({ items: patch(s.items, id, (i) => ({ replay: { ...i.replay, name } })) }))
    void window.tracebit.replay.update(id, { name })
  },

  send: async (id) => {
    const item = get().items.find((i) => i.replay.id === id)
    if (!item || item.sending) return
    clearTimeout(persistTimers.get(id))
    set((s) => ({ items: patch(s.items, id, () => ({ sending: true })) }))
    try {
      const attempt = await window.tracebit.replay.send(id, item.draft)
      set((s) => ({
        items: patch(s.items, id, (i) => ({ attempts: [...i.attempts, attempt], selectedAttemptId: attempt.id, sending: false }))
      }))
    } catch (e) {
      set((s) => ({ items: patch(s.items, id, () => ({ sending: false })) }))
      useUi.getState().notify(`Send failed: ${ipcMessage(e)}`)
    }
  },

  cancel: (id) => {
    void window.tracebit.replay.cancel(id)
  },

  sendAs: async (id, targets) => {
    const item = get().items.find((i) => i.replay.id === id)
    if (!item || item.sending) return false
    clearTimeout(persistTimers.get(id))
    set((s) => ({ items: patch(s.items, id, () => ({ sending: true })) }))
    try {
      const attempts = await window.tracebit.replay.sendAs(id, item.draft, targets)
      set((s) => ({
        items: patch(s.items, id, (i) => ({ attempts: [...i.attempts, ...attempts], selectedAttemptId: attempts[0]?.id ?? i.selectedAttemptId, sending: false }))
      }))
      return true
    } catch (e) {
      set((s) => ({ items: patch(s.items, id, () => ({ sending: false })) }))
      useUi.getState().notify(`Replay As failed: ${ipcMessage(e)}`)
      return false
    }
  },

  selectAttempt: (id, attemptId) => {
    const item = get().items.find((i) => i.replay.id === id)
    const attempt = item?.attempts.find((a) => a.id === attemptId)
    if (!item || !attempt) return
    // Clicking an attempt restores both its request (into the editor) and its response.
    // Replay As attempts carry another identity's credentials, so they leave the editor alone.
    set((s) => ({ items: patch(s.items, id, () => (attempt.identity ? { selectedAttemptId: attemptId } : { selectedAttemptId: attemptId, draft: attempt.request })) }))
  }
}))

async function loadAttempts(id: string): Promise<void> {
  const generation = projectGeneration()
  const attempts = await window.tracebit.replay.attempts(id)
  if (!isCurrentProject(generation)) return
  useReplay.setState((s) => ({
    items: patch(s.items, id, () => ({ attempts, loaded: true, selectedAttemptId: attempts[attempts.length - 1]?.id ?? null }))
  }))
}

/** Electron wraps errors thrown in the main process; keep only the message. */
export function ipcMessage(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e)
  return msg.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}

/** Create a Replay from a captured request and show it. */
export async function sendToReplay(requestId: string): Promise<string> {
  const replay = await window.tracebit.replay.create({ fromRequestId: requestId })
  useReplay.getState().add(replay)
  useUi.getState().showWorkspace('replay', 'requests')
  return replay.id
}

/** Traffic → "Send to Intruder": the request becomes a Repeater tab and the Intruder workspace opens. */
export async function sendToIntruder(requestId: string): Promise<void> {
  const replayId = await sendToReplay(requestId)
  const { openIntruder } = await import('./intruderStore')
  openIntruder(replayId)
}

export function openReplayAs(replayId: string): void {
  useUi.getState().openDialog({ kind: 'replayAs', replayId })
}

/** Traffic → "Replay As…": the request becomes a Replay tab, then the identity picker opens. */
export async function replayAsFromRequest(requestId: string): Promise<void> {
  openReplayAs(await sendToReplay(requestId))
}

/** Promote a concrete request (e.g. one Intruder result) into a persistent Replay tab. */
export async function createReplayFrom(request: ReplayRequestSnapshot, name?: string): Promise<void> {
  const replay = await window.tracebit.replay.create({ request, name })
  useReplay.getState().add(replay)
  useUi.getState().showWorkspace('replay', 'requests')
}

export async function newBlankReplay(): Promise<void> {
  const replay = await window.tracebit.replay.create({ request: { method: 'GET', url: 'https://', headers: [], body: '' }, name: 'New request' })
  useReplay.getState().add(replay)
  useUi.getState().showWorkspace('replay', 'requests')
}
