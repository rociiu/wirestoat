import { create } from 'zustand'
import type { IntruderConfig, IntruderProgress, IntruderResult, IntruderRunSummary } from '@shared/types'
import { useUi } from './store'
import { ipcMessage } from './lib/ipcError'
import { projectGeneration, isCurrentProject } from './lib/projectGeneration'

interface IntruderState {
  running: boolean
  runId: string | null
  /** The replay the current/last run was launched from. */
  replayId: string | null
  results: IntruderResult[]
  total: number
  selectedId: string | null
  error: string | null
  /** Non-null while a persisted run is being viewed (rather than a fresh/live one). */
  loadedRunId: string | null
  /** Config to seed the editor from (a reloaded run); cleared once applied. */
  seed: IntruderConfig | null
  /** Past runs for this project, newest first. */
  runs: IntruderRunSummary[]
  start(replayId: string, config: IntruderConfig): Promise<void>
  stop(): void
  select(id: string | null): void
  reset(): void
  loadRuns(): Promise<void>
  openRun(id: string): Promise<void>
  deleteRun(id: string): Promise<void>
  clearSeed(): void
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
  loadedRunId: null,
  seed: null,
  runs: [],

  start: async (replayId, config) => {
    const generation = projectGeneration()
    if (get().running) return
    const total = config.lists.reduce((n, l) => Math.max(n, l.length), 0)
    set({ running: true, replayId, results: [], total, selectedId: null, error: null, runId: null, loadedRunId: null })
    try {
      const runId = await window.tracebit.intruder.start(replayId, config)
      if (!isCurrentProject(generation)) return
      set({ runId })
    } catch (e) {
      if (!isCurrentProject(generation)) return
      set({ running: false, error: ipcMessage(e) })
      useUi.getState().notify(`Intruder: ${ipcMessage(e)}`)
    }
  },

  stop: () => {
    const { runId } = get()
    if (runId) void window.tracebit.intruder.stop(runId)
  },

  select: (selectedId) => set({ selectedId }),

  reset: () => set({ running: false, runId: null, replayId: null, results: [], runs: [], total: 0, selectedId: null, error: null, loadedRunId: null, seed: null }),

  loadRuns: async () => {
    const generation = projectGeneration()
    const runs = await window.tracebit.intruder.runs()
    if (isCurrentProject(generation)) set({ runs })
  },

  openRun: async (id) => {
    const generation = projectGeneration()
    const run = await window.tracebit.intruder.run(id)
    if (!isCurrentProject(generation)) return
    if (!run) {
      useUi.getState().notify('That run is no longer available.')
      void get().loadRuns()
      return
    }
    set({
      running: false,
      runId: null,
      replayId: run.replayId,
      results: run.results,
      total: run.results.length,
      selectedId: run.results[0]?.id ?? null,
      error: null,
      loadedRunId: id,
      seed: run.config
    })
    useUi.getState().showWorkspace('intruder')
  },

  deleteRun: async (id) => {
    await window.tracebit.intruder.deleteRun(id)
    set((s) => (s.loadedRunId === id ? { loadedRunId: null } : {}))
    void get().loadRuns()
  },

  clearSeed: () => set({ seed: null }),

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
      void get().loadRuns()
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
  void s.loadRuns()
  useUi.getState().showWorkspace('intruder')
}
