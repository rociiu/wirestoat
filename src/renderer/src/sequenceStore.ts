import { create } from 'zustand'
import type { Sequence, SequenceOptions, SequenceRunProgress, SequenceRunRecord, SequenceStep, SequenceStepResult } from '@shared/types'
import { useUi } from './store'
import { useEnv } from './envStore'
import { ipcMessage } from './replayStore'
import { projectGeneration, isCurrentProject } from './lib/projectGeneration'

interface SequenceState {
  sequences: Sequence[]
  runs: SequenceRunRecord[]
  activeId: string | null
  running: boolean
  runId: string | null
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

export const useSequences = create<SequenceState>((set, get) => ({
  sequences: [],
  runs: [],
  activeId: null,
  running: false,
  runId: null,
  results: [],
  vars: {},
  error: null,

  load: async () => {
    const generation = projectGeneration()
    const [sequences, runs] = await Promise.all([window.tracebit.sequence.list(), window.tracebit.sequence.runs()])
    if (!isCurrentProject(generation)) return
    set((s) => ({
      sequences,
      runs,
      activeId: s.activeId && sequences.some((x) => x.id === s.activeId) ? s.activeId : sequences[0]?.id ?? null
    }))
  },

  loadRuns: async (sequenceId) => {
    const generation = projectGeneration()
    const runs = await window.tracebit.sequence.runs(sequenceId)
    if (isCurrentProject(generation)) set({ runs })
  },

  reset: () => {
    for (const timer of saveTimers.values()) clearTimeout(timer)
    saveTimers.clear()
    set({ sequences: [], runs: [], activeId: null, running: false, runId: null, results: [], vars: {}, error: null })
  },

  select: (activeId) => set({ activeId, results: [], vars: {}, error: null }),

  create: async () => {
    const seq = await window.tracebit.sequence.create('New sequence')
    set((s) => ({ sequences: [...s.sequences, seq], activeId: seq.id, results: [], vars: {}, error: null }))
  },

  rename: (id, name) => {
    set((s) => ({ sequences: patch(s.sequences, id, (x) => ({ ...x, name })) }))
    void window.tracebit.sequence.update(id, { name })
  },

  setSteps: (id, steps) => {
    set((s) => ({ sequences: patch(s.sequences, id, (x) => ({ ...x, steps })) }))
    clearTimeout(saveTimers.get(id))
    saveTimers.set(id, setTimeout(() => void window.tracebit.sequence.update(id, { steps }), 400))
  },

  setOptions: (id, options) => {
    set((s) => ({ sequences: patch(s.sequences, id, (x) => ({ ...x, options })) }))
    void window.tracebit.sequence.update(id, { options })
  },

  remove: async (id) => {
    await window.tracebit.sequence.remove(id)
    set((s) => {
      const sequences = s.sequences.filter((x) => x.id !== id)
      return {
        sequences,
        runs: s.runs.filter((r) => r.sequenceId !== id),
        activeId: s.activeId === id ? sequences[0]?.id ?? null : s.activeId,
        results: [],
        vars: {}
      }
    })
  },

  run: async (id) => {
    const generation = projectGeneration()
    if (get().running) return
    clearTimeout(saveTimers.get(id))
    const seq = get().sequences.find((s) => s.id === id)
    if (seq) await window.tracebit.sequence.update(id, { steps: seq.steps, name: seq.name, options: seq.options })
    if (!isCurrentProject(generation)) return
    set({ running: true, runId: null, results: [], vars: {}, error: null })
    try {
      const runId = await window.tracebit.sequence.run(id)
      if (!isCurrentProject(generation)) return
      set({ runId })
    } catch (e) {
      if (!isCurrentProject(generation)) return
      set({ running: false, error: ipcMessage(e) })
      useUi.getState().notify(`Sequence: ${ipcMessage(e)}`)
    }
  },

  stop: () => {
    const { runId } = get()
    if (runId) void window.tracebit.sequence.stop(runId)
  },

  viewRun: (record) => {
    set({ activeId: record.sequenceId, results: record.results, vars: record.vars, error: null })
  },

  deleteRun: async (runId) => {
    await window.tracebit.sequence.deleteRun(runId)
    set((s) => ({ runs: s.runs.filter((r) => r.id !== runId) }))
  },

  exportVarsToEnv: async (vars) => {
    const updated = await window.tracebit.sequence.exportVarsToEnv(vars)
    useEnv.setState({ vars: updated })
    useUi.getState().notify(`Exported ${Object.keys(vars).length} variable(s) to Project Environment`)
  },

  _ingest: (p) => {
    if (!get().runId || p.runId !== get().runId) return
    set((s) => ({
      results: p.result ? [...s.results, p.result] : s.results,
      vars: p.vars ?? s.vars
    }))
    if (p.done) {
      set({ running: false })
      void get().loadRuns()
      if (p.error) useUi.getState().notify(`Sequence stopped: ${p.error}`)
    }
  }
}))
