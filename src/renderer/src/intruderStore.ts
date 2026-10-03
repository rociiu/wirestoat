import { create } from 'zustand'
import type { IntruderConfig, IntruderProgress, IntruderResult } from '@shared/types'
import { useUi } from './store'
import { ipcMessage } from './replayStore'

interface IntruderState {
  running: boolean
  runId: string | null
  /** The replay the current/last run was launched from. */
  replayId: string | null
  results: IntruderResult[]
  total: number
  selectedId: string | null
  error: string | null
  start(replayId: string, config: IntruderConfig): Promise<void>
  stop(): void
  select(id: string | null): void
  reset(): void
  /** Internal: fold a streamed update into state. */
  _ingest(p: IntruderProgress): void
}

export const useIntruder = create<IntruderState>((set, get) => ({
  running: false,
  runId: null,
  replayId: null,
  results: [],
  total: 0,
  selectedId: null,
  error: null,

  start: async (replayId, config) => {
    if (get().running) return
    set({ running: true, replayId, results: [], total: config.payloads.length, selectedId: null, error: null, runId: null })
    try {
      const runId = await window.tracebit.intruder.start(replayId, config)
      set({ runId })
    } catch (e) {
      set({ running: false, error: ipcMessage(e) })
      useUi.getState().notify(`Intruder: ${ipcMessage(e)}`)
    }
  },

  stop: () => {
    const { runId } = get()
    if (runId) void window.tracebit.intruder.stop(runId)
  },

  select: (selectedId) => set({ selectedId }),

  reset: () => set({ running: false, runId: null, results: [], total: 0, selectedId: null, error: null }),

  _ingest: (p) => {
    // Ignore updates from a run the store is no longer tracking (e.g. after reset).
    if (!get().runId || p.runId !== get().runId) return
    set((s) => {
      const results = p.results ? [...s.results, ...p.results] : s.results
      // Auto-select the first result so the response panel is never empty.
      const selectedId = s.selectedId ?? results[0]?.id ?? null
      return { results, total: p.total ?? s.total, selectedId }
    })
    if (p.done) {
      set({ running: false })
      if (p.error) useUi.getState().notify(`Intruder: ${p.error}`)
    }
  }
}))

/** Open the Intruder workspace for a Repeater tab, starting a fresh configuration. */
export function openIntruder(replayId: string): void {
  const s = useIntruder.getState()
  // Switching to a different request clears the previous run; re-opening the same one keeps it.
  if (s.replayId !== replayId) s.reset()
  useIntruder.setState({ replayId })
  useUi.getState().showWorkspace('intruder')
}
