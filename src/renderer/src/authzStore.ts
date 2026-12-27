import { create } from 'zustand'
import { DEFAULT_AUTHZ_CONFIG, type AuthzConfig, type AuthzEntry, type AuthzState } from '@shared/authz'
import { ipcMessage } from './replayStore'
import { useUi } from './store'

interface AuthzStore extends AuthzState {
  selectedId: string | null
  _apply(state: AuthzState): void
  load(): Promise<void>
  select(id: string | null): void
  setConfig(patch: Partial<AuthzConfig>): Promise<void>
  toggle(): Promise<void>
  clear(): Promise<void>
  retest(entryId: string): Promise<void>
  testRequest(requestId: string): Promise<void>
  reset(): void
}

const run = async <T,>(p: Promise<T>): Promise<T | undefined> => {
  try {
    return await p
  } catch (e) {
    useUi.getState().notify(ipcMessage(e))
    return undefined
  }
}

export const useAuthz = create<AuthzStore>((set, get) => ({
  config: DEFAULT_AUTHZ_CONFIG,
  entries: [],
  activeCount: 0,
  selectedId: null,

  _apply: (state) => {
    const prev = get().selectedId
    const selectedId = prev && state.entries.some((e) => e.id === prev) ? prev : (state.entries[0]?.id ?? null)
    set({ ...state, selectedId })
  },

  load: async () => {
    const state = await run(window.tracebit.authz.state())
    if (state) get()._apply(state)
  },

  select: (selectedId) => set({ selectedId }),

  setConfig: async (patch) => {
    const state = await run(window.tracebit.authz.setConfig(patch))
    if (state) get()._apply(state)
  },

  toggle: async () => {
    const next = !get().config.enabled
    const state = await run(window.tracebit.authz.setConfig({ enabled: next }))
    if (state) {
      get()._apply(state)
      useUi.getState().notify(state.config.enabled ? 'Auto-Authz enabled: testing in-scope requests in background' : 'Auto-Authz paused')
    }
  },

  clear: async () => {
    const state = await run(window.tracebit.authz.clear())
    if (state) get()._apply(state)
  },

  retest: async (entryId) => {
    await run(window.tracebit.authz.retest(entryId))
  },

  testRequest: async (requestId) => {
    const ok = await run(window.tracebit.authz.testRequest(requestId))
    if (ok !== undefined) useUi.getState().notify('Queued request for Auto-Authz testing')
  },

  reset: () => set({ config: DEFAULT_AUTHZ_CONFIG, entries: [], activeCount: 0, selectedId: null })
}))

export function authzBypassCount(entries: AuthzEntry[]): number {
  let n = 0
  for (const e of entries) if (e.overall === 'bypassed') n++
  return n
}
