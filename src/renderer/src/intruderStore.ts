import { create } from 'zustand'
import type { IntruderConfig, IntruderProgress, IntruderResult, IntruderRunSummary } from '@shared/types'
import {
  countPositions,
  jobCount,
  MAX_PAYLOADS,
  type AttackMode,
  type GrepExtractRule,
  type GrepMatchRule,
  type PayloadProcessor
} from '@shared/intruder'
import { useUi } from './store'
import { ipcMessage } from './lib/ipcError'
import { projectGeneration, isCurrentProject } from './lib/projectGeneration'

export interface IntruderDraft {
  template: string
  baseUrl: string
  mode: AttackMode
  payloadTexts: string[]
  processors: PayloadProcessor[][]
  grepMatch: GrepMatchRule[]
  grepExtract: GrepExtractRule[]
  showGrep: boolean
  encode: boolean
  delayMs: number
  concurrency: number
  parallelBurst: boolean
  preRequestSequenceId: string
}

export const defaultIntruderDraft = (): IntruderDraft => ({
  template: '',
  baseUrl: '',
  mode: 'sniper',
  payloadTexts: [''],
  processors: [[]],
  grepMatch: [],
  grepExtract: [],
  showGrep: false,
  encode: true,
  delayMs: 0,
  concurrency: 5,
  parallelBurst: false,
  preRequestSequenceId: ''
})

let bufferedIntruderEvents: IntruderProgress[] = []
let stopRequested = false
let openRunSeq = 0

interface IntruderState {
  running: boolean
  runId: string | null
  /** The replay the current/last run was launched from. */
  replayId: string | null
  /** Active attack editor configuration (persisted across workspace tab switches). */
  draft: IntruderDraft
  /** Replay id the current draft was initialized from (prevents re-initializing on remount). */
  draftReplayId: string | null
  results: IntruderResult[]
  /** Incremented whenever `results` changes in place (avoids O(N^2) copies during 50k streaming runs). */
  resultsVersion: number
  total: number
  selectedId: string | null
  error: string | null
  /** Non-null while a persisted run is being viewed (rather than a fresh/live one). */
  loadedRunId: string | null
  loadedRunName: string | null
  /** Past runs for this project, newest first. */
  runs: IntruderRunSummary[]
  setDraft(patch: Partial<IntruderDraft> | ((prev: IntruderDraft) => IntruderDraft)): void
  initDraftFor(replayId: string, template: string, baseUrl: string): void
  start(replayId: string, config: IntruderConfig): Promise<void>
  stop(): void
  select(id: string | null): void
  clearRun(keepDraft?: boolean): void
  reset(): void
  loadRuns(): Promise<void>
  openRun(id: string): Promise<void>
  deleteRun(id: string): Promise<void>
  /** Internal: fold a streamed update into state. */
  _ingest(p: IntruderProgress): void
}

export const useIntruder = create<IntruderState>((set, get) => ({
  running: false,
  runId: null,
  replayId: null,
  draft: defaultIntruderDraft(),
  draftReplayId: null,
  results: [],
  resultsVersion: 0,
  total: 0,
  selectedId: null,
  error: null,
  loadedRunId: null,
  loadedRunName: null,
  runs: [],

  setDraft: (patch) =>
    set((s) => ({
      draft: typeof patch === 'function' ? patch(s.draft) : { ...s.draft, ...patch }
    })),

  initDraftFor: (replayId, template, baseUrl) =>
    set({
      draftReplayId: replayId,
      draft: { ...defaultIntruderDraft(), template, baseUrl }
    }),

  start: async (replayId, config) => {
    const generation = projectGeneration()
    if (get().running) return
    stopRequested = false
    openRunSeq++
    bufferedIntruderEvents = []
    const total = Math.min(MAX_PAYLOADS, jobCount(config.mode, countPositions(config.rawTemplate), config.lists))
    set((s) => ({ running: true, replayId: replayId || null, results: [], resultsVersion: s.resultsVersion + 1, total, selectedId: null, error: null, runId: null, loadedRunId: null, loadedRunName: null }))
    try {
      const runId = await window.wirestoat.intruder.start(replayId, config)
      if (!isCurrentProject(generation) || stopRequested || !get().running) {
        stopRequested = false
        bufferedIntruderEvents = []
        void window.wirestoat.intruder.stop(runId).catch(() => {})
        if (isCurrentProject(generation) && get().running) set({ running: false, runId: null })
        return
      }
      set({ runId })
      const pending = bufferedIntruderEvents.filter((ev) => ev.runId === runId)
      bufferedIntruderEvents = []
      for (const ev of pending) get()._ingest(ev)
    } catch (e) {
      stopRequested = false
      bufferedIntruderEvents = []
      if (!isCurrentProject(generation)) return
      set({ running: false, error: ipcMessage(e) })
      useUi.getState().notify(`Intruder: ${ipcMessage(e)}`, 'error')
    }
  },

  stop: () => {
    const { running, runId } = get()
    if (running) stopRequested = true
    if (runId) void window.wirestoat.intruder.stop(runId).catch(() => {})
  },

  select: (selectedId) => set({ selectedId }),

  clearRun: (keepDraft = false) => {
    const { running, runId } = get()
    if (running) stopRequested = true
    if (runId) void window.wirestoat.intruder.stop(runId).catch(() => {})
    bufferedIntruderEvents = []
    openRunSeq++
    set((s) => ({
      running: false,
      runId: null,
      results: [],
      resultsVersion: s.resultsVersion + 1,
      total: 0,
      selectedId: null,
      error: null,
      loadedRunId: null,
      loadedRunName: null,
      ...(keepDraft ? {} : { draft: defaultIntruderDraft(), draftReplayId: null })
    }))
  },

  reset: () => {
    stopRequested = true
    openRunSeq++
    bufferedIntruderEvents = []
    set((s) => ({
      running: false,
      runId: null,
      replayId: null,
      draft: defaultIntruderDraft(),
      draftReplayId: null,
      results: [],
      resultsVersion: s.resultsVersion + 1,
      runs: [],
      total: 0,
      selectedId: null,
      error: null,
      loadedRunId: null,
      loadedRunName: null
    }))
  },

  loadRuns: async () => {
    const generation = projectGeneration()
    try {
      const runs = await window.wirestoat.intruder.runs()
      if (isCurrentProject(generation)) set({ runs })
    } catch {
      /* ignore during boot */
    }
  },

  openRun: async (id) => {
    const generation = projectGeneration()
    const seq = ++openRunSeq
    const cur = get()
    if (cur.running) {
      stopRequested = true
      if (cur.runId) void window.wirestoat.intruder.stop(cur.runId).catch(() => {})
      bufferedIntruderEvents = []
      set({ running: false, runId: null })
    }
    try {
      const run = await window.wirestoat.intruder.run(id)
      if (!isCurrentProject(generation) || seq !== openRunSeq) return
      if (!run) {
        useUi.getState().notify('That run is no longer available.', 'warning')
        void get().loadRuns()
        return
      }
      const cfg = run.config
      const draft: IntruderDraft = {
        template: cfg.rawTemplate,
        baseUrl: cfg.baseUrl,
        mode: cfg.mode,
        payloadTexts: cfg.lists.length ? cfg.lists.map((l) => l.join('\n')) : [''],
        processors: cfg.processors?.length ? cfg.processors : [[]],
        grepMatch: cfg.grepMatch ?? [],
        grepExtract: cfg.grepExtract ?? [],
        showGrep: (cfg.grepMatch?.length ?? 0) > 0 || (cfg.grepExtract?.length ?? 0) > 0,
        encode: cfg.encode,
        delayMs: cfg.delayMs,
        concurrency: cfg.concurrency ?? 1,
        parallelBurst: !!cfg.parallelBurst,
        preRequestSequenceId: cfg.preRequestSequenceId ?? ''
      }
      set((s) => ({
        running: false,
        runId: null,
        replayId: run.replayId,
        draft,
        draftReplayId: run.replayId ?? `run:${id}`,
        results: run.results,
        resultsVersion: s.resultsVersion + 1,
        total: run.results.length,
        selectedId: run.results[0]?.id ?? null,
        error: null,
        loadedRunId: id,
        loadedRunName: run.name
      }))
      useUi.getState().showWorkspace('intruder')
    } catch (e) {
      if (isCurrentProject(generation)) useUi.getState().notify(ipcMessage(e), 'error')
    }
  },

  deleteRun: async (id) => {
    const generation = projectGeneration()
    try {
      await window.wirestoat.intruder.deleteRun(id)
      if (!isCurrentProject(generation)) return
      set((s) => (s.loadedRunId === id ? { loadedRunId: null, loadedRunName: null } : {}))
      void get().loadRuns()
    } catch (e) {
      if (isCurrentProject(generation)) useUi.getState().notify(ipcMessage(e), 'error')
    }
  },

  _ingest: (p) => {
    const cur = get()
    if (cur.running && !cur.runId) {
      bufferedIntruderEvents.push(p)
      return
    }
    // Ignore updates from a run the store is no longer tracking (e.g. after reset).
    if (!cur.runId || p.runId !== cur.runId) return
    set((s) => {
      if (p.results?.length) s.results.push(...p.results)
      // Auto-select the first result so the response panel is never empty.
      const selectedId = s.selectedId ?? s.results[0]?.id ?? null
      return {
        results: s.results,
        resultsVersion: p.results?.length ? s.resultsVersion + 1 : s.resultsVersion,
        total: p.total ?? s.total,
        selectedId
      }
    })
    if (p.done) {
      set({ running: false })
      void get().loadRuns()
      if (p.error) useUi.getState().notify(`Intruder: ${p.error}`, 'error')
    }
  }
}))

/** Open the Intruder workspace for a Repeater tab, starting a fresh configuration if switching requests. */
export function openIntruder(replayId: string): void {
  const s = useIntruder.getState()
  if (s.replayId !== replayId) {
    s.clearRun(false)
    useIntruder.setState({ replayId })
  }
  void s.loadRuns()
  useUi.getState().showWorkspace('intruder')
}
