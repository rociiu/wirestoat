import { create } from 'zustand'
import type { InterceptResponseSnapshot, InterceptStage, InterceptState } from '@shared/intercept'
import { ipcMessage } from './replayStore'
import { useUi } from './store'

interface InterceptUi extends InterceptState {
  /** The queue drawer is open. */
  open: boolean
  selectedId: string | null
  _apply(s: InterceptState): void
  setOpen(open: boolean): void
  select(id: string | null): void
  toggle(): Promise<void>
}

const run = (p: Promise<unknown>) => p.catch((e) => useUi.getState().notify(ipcMessage(e)))

export const useIntercept = create<InterceptUi>((set, get) => ({
  enabled: false,
  onlyInScope: true,
  stage: 'request',
  queue: [],
  open: false,
  selectedId: null,
  _apply: (s) => {
    const prev = get()
    const selectedId = s.queue.some((q) => q.id === prev.selectedId) ? prev.selectedId : (s.queue[0]?.id ?? null)
    // The first held request opens the queue, so a stalled page is never a mystery.
    const open = prev.open || (s.queue.length > 0 && prev.queue.length === 0)
    set({ ...s, selectedId, open: s.enabled || s.queue.length ? open : false })
  },
  setOpen: (open) => set({ open }),
  select: (selectedId) => set({ selectedId }),
  toggle: async () => {
    const s = await window.tracebit.intercept.set({ enabled: !get().enabled })
    get()._apply(s)
    const stageLabel = s.stage === 'both' ? 'requests & responses' : s.stage === 'response' ? 'responses' : 'requests'
    useUi.getState().notify(s.enabled ? `Intercept on: ${stageLabel} are held until you forward them` : 'Intercept off: held items forwarded')
  }
}))

export const interceptActions = {
  forward: (
    id: string,
    edited?: Parameters<typeof window.tracebit.intercept.forward>[1],
    editedResponse?: InterceptResponseSnapshot
  ) => run(window.tracebit.intercept.forward(id, edited, editedResponse)),
  drop: (id: string, mockResponse?: InterceptResponseSnapshot) => run(window.tracebit.intercept.drop(id, mockResponse)),
  forwardAll: () => run(window.tracebit.intercept.forwardAll()),
  setOnlyInScope: (onlyInScope: boolean) => run(window.tracebit.intercept.set({ onlyInScope }).then((s) => useIntercept.getState()._apply(s))),
  setStage: (stage: InterceptStage) => run(window.tracebit.intercept.set({ stage }).then((s) => useIntercept.getState()._apply(s)))
}
