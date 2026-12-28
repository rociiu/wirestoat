import { create } from 'zustand'
import { DEFAULT_AUTHZ_CONFIG, type AuthzConfig, type AuthzEntry, type AuthzState } from '@shared/authz'
import { isCurrentProject, projectGeneration } from './lib/projectGeneration'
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

const run = async <T,>(gen: number, p: Promise<T>): Promise<T | undefined> => {
  try {
    const res = await p
    return isCurrentProject(gen) ? res : undefined
  } catch (e) {
    if (isCurrentProject(gen)) useUi.getState().notify(ipcMessage(e), 'error')
    return undefined
  }
}

export const useAuthz = create<AuthzStore>((set, get) => ({
  config: DEFAULT_AUTHZ_CONFIG,
  entries: [],
  activeCount: 0,
  selectedId: null,

  _apply: (state) => {
    const cur = get()
    const prev = cur.selectedId
    const selectedId = prev && state.entries.some((e) => e.id === prev) ? prev : (state.entries[0]?.id ?? null)
    // Preserve `config` reference when unchanged so background entry updates never reset in-progress ConfigPanel inputs.
    const config = JSON.stringify(cur.config) === JSON.stringify(state.config) ? cur.config : state.config
    set({ config, entries: state.entries, activeCount: state.activeCount, selectedId })
  },

  load: async () => {
    const gen = projectGeneration()
    const state = await run(gen, window.wirestoat.authz.state())
    if (state) get()._apply(state)
  },

  select: (selectedId) => set({ selectedId }),

  setConfig: async (patch) => {
    const gen = projectGeneration()
    const state = await run(gen, window.wirestoat.authz.setConfig(patch))
    if (state) get()._apply(state)
  },

  toggle: async () => {
    const gen = projectGeneration()
    const next = !get().config.enabled
    const state = await run(gen, window.wirestoat.authz.setConfig({ enabled: next }))
    if (state) {
      get()._apply(state)
      useUi.getState().notify(state.config.enabled ? 'Auto-Authz enabled: testing in-scope requests in background' : 'Auto-Authz paused')
    }
  },

  clear: async () => {
    const gen = projectGeneration()
    const state = await run(gen, window.wirestoat.authz.clear())
    if (state) get()._apply(state)
  },

  retest: async (entryId) => {
    const gen = projectGeneration()
    await run(gen, window.wirestoat.authz.retest(entryId))
  },

  testRequest: async (requestId) => {
    const gen = projectGeneration()
    const ok = await run(gen, window.wirestoat.authz.testRequest(requestId))
    if (ok) useUi.getState().notify('Queued request for Auto-Authz testing')
  },

  reset: () => set({ config: DEFAULT_AUTHZ_CONFIG, entries: [], activeCount: 0, selectedId: null })
}))

export function authzBypassCount(entries: AuthzEntry[]): number {
  let n = 0
  for (const e of entries) if (e.overall === 'bypassed') n++
  return n
}
