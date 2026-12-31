import { create } from 'zustand'
import type { Sequence, SequenceOptions, SequenceRunProgress, SequenceRunRecord, SequenceStep, SequenceStepResult } from '@shared/types'
import { useUi } from './store'
import { useEnv } from './envStore'
import { ipcMessage } from './replayStore'
import { notifyFlusherState, registerFlusher } from './lib/drafts'
import { projectGeneration, isCurrentProject } from './lib/projectGeneration'

interface SequenceState {
  sequences: Sequence[]
  runs: SequenceRunRecord[]
  activeId: string | null
  running: boolean
  runId: string | null
  /** Which sequence the current `results`/`vars` belong to. */
  resultsSequenceId: string | null
  runningSequenceId: string | null
  /** Step results of the current / last run, by step index. */
  results: SequenceStepResult[]
  vars: Record<string, string>
  error: string | null
  load(): Promise<void>
  loadRuns(sequenceId?: string): Promise<void>
  reset(): void
  select(id: string | null): void
  create(): Promise<void>
  rename(id: string, name: string): void
  setSteps(id: string, steps: SequenceStep[]): void
  setOptions(id: string, options: SequenceOptions): void
  remove(id: string): Promise<void>
  run(id: string): Promise<void>
  stop(): void
  viewRun(record: SequenceRunRecord): void
  deleteRun(runId: string): Promise<void>
  exportVarsToEnv(vars: Record<string, string>): Promise<void>
  _ingest(p: SequenceRunProgress): void
}

function patch(list: Sequence[], id: string, fn: (s: Sequence) => Sequence): Sequence[] {
  return list.map((s) => (s.id === id ? fn(s) : s))
}

const saveTimers = new Map<string, ReturnType<typeof setTimeout>>()
const pendingStepSaves = new Map<string, SequenceStep[]>()
let bufferedEvents: SequenceRunProgress[] = []
let seqStopRequested = false

function clearPendingSteps(id: string): void {
  clearTimeout(saveTimers.get(id))
  saveTimers.delete(id)
  if (pendingStepSaves.delete(id)) notifyFlusherState()
}

registerFlusher(
  async () => {
    const entries = [...pendingStepSaves.entries()]
    for (const [id] of entries) {
      clearTimeout(saveTimers.get(id))
      saveTimers.delete(id)
      pendingStepSaves.delete(id)
    }
    notifyFlusherState()
    if (!entries.length) return
    await Promise.allSettled(entries.map(([id, steps]) => window.wirestoat.sequence.update(id, { steps })))
  },
  () => pendingStepSaves.size > 0
)

export const useSequences = create<SequenceState>((set, get) => ({
  sequences: [],
  runs: [],
  activeId: null,
  running: false,
  runId: null,
  resultsSequenceId: null,
  runningSequenceId: null,
  results: [],
  vars: {},
  error: null,

  load: async () => {
    const generation = projectGeneration()
    try {
      const [sequences, runs] = await Promise.all([window.wirestoat.sequence.list(), window.wirestoat.sequence.runs()])
      if (!isCurrentProject(generation)) return
      set((s) => ({
        sequences,
        runs,
        activeId: s.activeId && sequences.some((x) => x.id === s.activeId) ? s.activeId : sequences[0]?.id ?? null
      }))
    } catch {
      /* ignore during boot/switch */
    }
  },

  loadRuns: async (sequenceId) => {
    const generation = projectGeneration()
    try {
      const runs = await window.wirestoat.sequence.runs(sequenceId)
      if (isCurrentProject(generation)) set({ runs })
    } catch {
      /* ignore */
    }
  },

  reset: () => {
    seqStopRequested = true
    for (const timer of saveTimers.values()) clearTimeout(timer)
    saveTimers.clear()
    pendingStepSaves.clear()
    notifyFlusherState()
    bufferedEvents = []
    set({
      sequences: [],
      runs: [],
      activeId: null,
      running: false,
      runId: null,
      resultsSequenceId: null,
      runningSequenceId: null,
      results: [],
      vars: {},
      error: null
    })
  },

  select: (activeId) =>
    set((s) =>
      s.running && activeId !== s.runningSequenceId
        ? { activeId }
        : s.resultsSequenceId === activeId
          ? { activeId }
          : { activeId, resultsSequenceId: activeId, results: [], vars: {}, error: null }
    ),

  create: async () => {
    const gen = projectGeneration()
    try {
      const seq = await window.wirestoat.sequence.create('New sequence')
      if (!isCurrentProject(gen)) return
      set((s) => ({ sequences: [...s.sequences, seq], activeId: seq.id, resultsSequenceId: seq.id, results: [], vars: {}, error: null }))
    } catch (e) {
      if (isCurrentProject(gen)) useUi.getState().notify(ipcMessage(e), 'error')
    }
  },

  rename: (id, name) => {
    set((s) => ({ sequences: patch(s.sequences, id, (x) => ({ ...x, name })) }))
    void window.wirestoat.sequence.update(id, { name }).catch((e) => useUi.getState().notify(ipcMessage(e), 'error'))
  },

  setSteps: (id, steps) => {
    set((s) => ({ sequences: patch(s.sequences, id, (x) => ({ ...x, steps })) }))
    pendingStepSaves.set(id, steps)
    notifyFlusherState()
    clearTimeout(saveTimers.get(id))
    saveTimers.set(
      id,
      setTimeout(() => {
        saveTimers.delete(id)
        pendingStepSaves.delete(id)
        notifyFlusherState()
        void window.wirestoat.sequence.update(id, { steps }).catch((e) => useUi.getState().notify(ipcMessage(e), 'error'))
      }, 400)
    )
  },

  setOptions: (id, options) => {
    set((s) => ({ sequences: patch(s.sequences, id, (x) => ({ ...x, options })) }))
    void window.wirestoat.sequence.update(id, { options }).catch((e) => useUi.getState().notify(ipcMessage(e), 'error'))
  },

  remove: async (id) => {
    const gen = projectGeneration()
    clearPendingSteps(id)
    try {
      await window.wirestoat.sequence.remove(id)
      if (!isCurrentProject(gen)) return
      set((s) => {
        const sequences = s.sequences.filter((x) => x.id !== id)
        const nextId = s.activeId === id ? sequences[0]?.id ?? null : s.activeId
        return {
          sequences,
          runs: s.runs.filter((r) => r.sequenceId !== id),
          activeId: nextId,
          ...(s.resultsSequenceId === id ? { resultsSequenceId: nextId, results: [], vars: {} } : {})
        }
      })
    } catch (e) {
      if (isCurrentProject(gen)) useUi.getState().notify(ipcMessage(e), 'error')
    }
  },

  run: async (id) => {
    const generation = projectGeneration()
    if (get().running) return
    seqStopRequested = false
    clearTimeout(saveTimers.get(id))
    saveTimers.delete(id)
    if (pendingStepSaves.delete(id)) notifyFlusherState()
    bufferedEvents = []
    // Set `running: true` immediately BEFORE awaiting update so rapid double-clicks cannot launch a duplicate run.
    set({ running: true, runId: null, runningSequenceId: id, resultsSequenceId: id, results: [], vars: {}, error: null })
    try {
      const seq = get().sequences.find((s) => s.id === id)
      if (seq) await window.wirestoat.sequence.update(id, { steps: seq.steps, name: seq.name, options: seq.options })
      if (!isCurrentProject(generation) || seqStopRequested) {
        seqStopRequested = false
        if (isCurrentProject(generation)) set({ running: false, runId: null, runningSequenceId: null })
        return
      }
      const runId = await window.wirestoat.sequence.run(id)
      if (!isCurrentProject(generation) || seqStopRequested) {
        seqStopRequested = false
        bufferedEvents = []
        void window.wirestoat.sequence.stop(runId).catch(() => {})
        if (isCurrentProject(generation)) set({ running: false, runId: null, runningSequenceId: null })
        return
      }
      set({ runId })
      const pending = bufferedEvents.filter((ev) => ev.runId === runId)
      bufferedEvents = []
      for (const ev of pending) get()._ingest(ev)
    } catch (e) {
      seqStopRequested = false
      bufferedEvents = []
      if (!isCurrentProject(generation)) return
      set({ running: false, runningSequenceId: null, error: ipcMessage(e) })
      useUi.getState().notify(`Sequence: ${ipcMessage(e)}`, 'error')
    }
  },

  stop: () => {
    const { running, runId } = get()
    if (running) seqStopRequested = true
    if (runId) void window.wirestoat.sequence.stop(runId).catch(() => {})
  },

  viewRun: (record) => {
    if (get().running) {
      useUi.getState().notify('Stop the active sequence run before opening a past run.', 'info')
      return
    }
    set({ activeId: record.sequenceId, resultsSequenceId: record.sequenceId, results: record.results, vars: record.vars, error: null })
  },

  deleteRun: async (runId) => {
    const gen = projectGeneration()
    try {
      await window.wirestoat.sequence.deleteRun(runId)
      if (isCurrentProject(gen)) set((s) => ({ runs: s.runs.filter((r) => r.id !== runId) }))
    } catch (e) {
      if (isCurrentProject(gen)) useUi.getState().notify(ipcMessage(e), 'error')
    }
  },

  exportVarsToEnv: async (vars) => {
    const gen = projectGeneration()
    try {
      const updated = await window.wirestoat.sequence.exportVarsToEnv(vars)
      if (!isCurrentProject(gen)) return
      useEnv.setState({ vars: updated })
      useUi.getState().notify(`Exported ${Object.keys(vars).length} variable(s) to Project Environment`, 'success')
    } catch (e) {
      if (isCurrentProject(gen)) useUi.getState().notify(ipcMessage(e), 'error')
    }
  },

  _ingest: (p) => {
    const cur = get()
    if (cur.running && !cur.runId) {
      bufferedEvents.push(p)
      return
    }
    if (!cur.runId || p.runId !== cur.runId) return
    set((s) => ({
      resultsSequenceId: s.runningSequenceId,
      results: p.result ? [...s.results, p.result] : s.results,
      vars: p.vars ?? s.vars
    }))
    if (p.done) {
      set({ running: false, runningSequenceId: null })
      void get().loadRuns()
      if (p.error) useUi.getState().notify(`Sequence stopped: ${p.error}`, 'error')
    }
  }
}))
