import { create } from 'zustand'
import { DEFAULT_OAST_CONFIG, type OastConfig, type OastPayloadRecord, type OastState } from '@shared/oast'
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
    try {
      const state = await window.tracebit.oast.state()
      set({ ...state })
    } catch {
      /* ignore during boot */
    }
  },

  setConfig: async (patch) => {
    try {
      const state = await window.tracebit.oast.setConfig(patch)
      set({ ...state })
    } catch (e) {
      useUi.getState().notify(ipcMessage(e))
    }
  },

  generate: async (label, sourceUrl) => {
    try {
      return await window.tracebit.oast.generate(label, sourceUrl)
    } catch (e) {
      useUi.getState().notify(ipcMessage(e))
      return null
    }
  },

  poll: async () => {
    if (get().polling) return
    set({ polling: true })
    try {
      const state = await window.tracebit.oast.poll()
      set({ ...state, polling: false })
    } catch (e) {
      set({ polling: false })
      useUi.getState().notify(ipcMessage(e))
    }
  },

  clear: async () => {
    const state = await window.tracebit.oast.clear()
    set({ ...state })
  },

  reset: () => set({ config: DEFAULT_OAST_CONFIG, payloads: [], callbacks: [], lastPollAt: undefined, lastError: null, polling: false })
}))
