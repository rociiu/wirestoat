import { create } from 'zustand'
import { DEFAULT_OAST_CONFIG, type OastConfig, type OastPayloadRecord, type OastState } from '@shared/oast'
import { isCurrentProject, projectGeneration } from './lib/projectGeneration'
import { ipcMessage } from './replayStore'
import { useUi } from './store'

interface OastStore extends OastState {
  polling: boolean
  _apply(state: OastState): void
  load(): Promise<void>
  setConfig(patch: Partial<OastConfig>): Promise<void>
  generate(label?: string, sourceUrl?: string): Promise<OastPayloadRecord | null>
  poll(): Promise<void>
  clear(): Promise<void>
  reset(): void
}

export const useOast = create<OastStore>((set, get) => ({
  config: DEFAULT_OAST_CONFIG,
  payloads: [],
  callbacks: [],
  lastPollAt: undefined,
  lastError: null,
  polling: false,

  _apply: (state) => set({ ...state }),

  load: async () => {
    const gen = projectGeneration()
    try {
      const state = await window.wirestoat.oast.state()
      if (isCurrentProject(gen)) set({ ...state })
    } catch {
      /* ignore during boot */
    }
  },

  setConfig: async (patch) => {
    const gen = projectGeneration()
    try {
      const state = await window.wirestoat.oast.setConfig(patch)
      if (isCurrentProject(gen)) set({ ...state })
    } catch (e) {
      if (isCurrentProject(gen)) useUi.getState().notify(ipcMessage(e), 'error')
    }
  },

  generate: async (label, sourceUrl) => {
    const gen = projectGeneration()
    try {
      const rec = await window.wirestoat.oast.generate(label, sourceUrl)
      return isCurrentProject(gen) ? rec : null
    } catch (e) {
      if (isCurrentProject(gen)) useUi.getState().notify(ipcMessage(e), 'error')
      return null
    }
  },

  poll: async () => {
    if (get().polling) return
    const gen = projectGeneration()
    set({ polling: true })
    try {
      const state = await window.wirestoat.oast.poll()
      if (isCurrentProject(gen)) set({ ...state, polling: false })
    } catch (e) {
      if (isCurrentProject(gen)) {
        set({ polling: false })
        useUi.getState().notify(ipcMessage(e), 'error')
      }
    }
  },

  clear: async () => {
    const gen = projectGeneration()
    try {
      const state = await window.wirestoat.oast.clear()
      if (isCurrentProject(gen)) set({ ...state })
    } catch (e) {
      if (isCurrentProject(gen)) useUi.getState().notify(ipcMessage(e), 'error')
    }
  },

  reset: () => set({ config: DEFAULT_OAST_CONFIG, payloads: [], callbacks: [], lastPollAt: undefined, lastError: null, polling: false })
}))
