import { create } from 'zustand'
import {
  DEFAULT_INTERCEPT_FILTER,
  type InterceptFilter,
  type InterceptResponseSnapshot,
  type InterceptStage,
  type InterceptState
} from '@shared/intercept'
import { ipcMessage } from './replayStore'
import { useUi } from './store'
import { isCurrentProject, projectGeneration } from './lib/projectGeneration'

interface InterceptUi extends InterceptState {
  filter: InterceptFilter
  selectedId: string | null
  _apply(s: InterceptState): void
  reset(): void
  load(): Promise<void>
  /** Jump to the dedicated Intercept workspace (never hides the docked browser). */
  focusWorkspace(): void
  select(id: string | null): void
  toggle(): Promise<void>
}

const run = (p: Promise<unknown>) => p.catch((e) => useUi.getState().notify(ipcMessage(e), 'error'))

export const useIntercept = create<InterceptUi>((set, get) => ({
  enabled: false,
  onlyInScope: true,
  stage: 'request',
  filter: { ...DEFAULT_INTERCEPT_FILTER, methods: [], resourceTypes: [...DEFAULT_INTERCEPT_FILTER.resourceTypes] },
  queue: [],
  selectedId: null,
  _apply: (s) => {
    const prev = get()
    const selectedId = s.queue.some((q) => q.id === prev.selectedId) ? prev.selectedId : (s.queue[0]?.id ?? null)
    set({ ...s, filter: s.filter ?? prev.filter, selectedId })
    // When the first item arrives in the queue, reveal the Intercept workspace while keeping the browser live beside it.
    if (s.queue.length > 0 && prev.queue.length === 0) {
      const ui = useUi.getState()
      if (ui.workspaceTab === 'browser') ui.setLayout({ browserShown: true })
      if (ui.workspaceTab !== 'intercept') ui.showWorkspace('intercept')
    }
  },
  reset: () =>
    set({
      enabled: false,
      onlyInScope: true,
      stage: 'request',
      filter: { ...DEFAULT_INTERCEPT_FILTER, methods: [], resourceTypes: [...DEFAULT_INTERCEPT_FILTER.resourceTypes] },
      queue: [],
      selectedId: null
    }),
  load: async () => {
    const gen = projectGeneration()
    try {
      const s = await window.wirestoat.intercept.state()
      if (isCurrentProject(gen)) get()._apply(s)
    } catch {
      /* ignore during boot/switch */
    }
  },
  focusWorkspace: () => {
    const ui = useUi.getState()
    if (ui.workspaceTab === 'browser') ui.setLayout({ browserShown: true })
    ui.showWorkspace('intercept')
  },
  select: (selectedId) => set({ selectedId }),
  toggle: async () => {
    const gen = projectGeneration()
    try {
      const s = await window.wirestoat.intercept.set({ enabled: !get().enabled })
      if (!isCurrentProject(gen)) return
      get()._apply(s)
      const stageLabel = s.stage === 'both' ? 'requests & responses' : s.stage === 'response' ? 'responses' : 'requests'
      useUi.getState().notify(s.enabled ? `Intercept on: ${stageLabel} are held until you forward them` : 'Intercept off: held items forwarded')
    } catch (e) {
      if (isCurrentProject(gen)) useUi.getState().notify(ipcMessage(e), 'error')
    }
  }
}))

export const interceptActions = {
  forward: (
    id: string,
    edited?: Parameters<typeof window.wirestoat.intercept.forward>[1],
    editedResponse?: InterceptResponseSnapshot
  ) => run(window.wirestoat.intercept.forward(id, edited, editedResponse)),
  drop: (id: string, mockResponse?: InterceptResponseSnapshot) => run(window.wirestoat.intercept.drop(id, mockResponse)),
  forwardAll: () => run(window.wirestoat.intercept.forwardAll()),
  setOnlyInScope: (onlyInScope: boolean) => {
    const gen = projectGeneration()
    return run(window.wirestoat.intercept.set({ onlyInScope }).then((s) => isCurrentProject(gen) && useIntercept.getState()._apply(s)))
  },
  setStage: (stage: InterceptStage) => {
    const gen = projectGeneration()
    return run(window.wirestoat.intercept.set({ stage }).then((s) => isCurrentProject(gen) && useIntercept.getState()._apply(s)))
  },
  setFilter: (filter: Partial<InterceptFilter>) => {
    const gen = projectGeneration()
    return run(window.wirestoat.intercept.set({ filter }).then((s) => isCurrentProject(gen) && useIntercept.getState()._apply(s)))
  }
}
