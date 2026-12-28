import { create } from 'zustand'
import type { LocalProxyConfig, LocalProxyState } from '@shared/types'
import { ipcMessage } from './replayStore'
import { useUi } from './store'

interface ProxyStore extends LocalProxyState {
  _apply(state: LocalProxyState): void
  load(): Promise<void>
  setConfig(patch: Partial<LocalProxyConfig>): Promise<void>
  exportCa(): Promise<void>
}

export const useProxy = create<ProxyStore>((set) => ({
  enabled: false,
  host: '127.0.0.1',
  port: 8080,
  mitmTls: true,
  running: false,
  caPath: undefined,
  error: null,

  _apply: (state) => set({ ...state }),

  load: async () => {
    try {
      const state = await window.wirestoat.proxy.state()
      set({ ...state })
    } catch {
      /* ignore during boot */
    }
  },

  setConfig: async (patch) => {
    try {
      const state = await window.wirestoat.proxy.setConfig(patch)
      set({ ...state })
      useUi.getState().notify(state.running ? `Local proxy listening on ${state.host}:${state.port}` : 'Local proxy stopped')
    } catch (e) {
      const state = await window.wirestoat.proxy.state().catch(() => null)
      if (state) set({ ...state })
      else set({ error: ipcMessage(e), running: false })
      useUi.getState().notify(`Local proxy: ${ipcMessage(e)}`, 'error')
    }
  },

  exportCa: async () => {
    try {
      const res = await window.wirestoat.proxy.exportCa()
      if (res) useUi.getState().notify(`Saved local CA certificate to ${res.path}`, 'success')
    } catch (e) {
      useUi.getState().notify(`Export CA failed: ${ipcMessage(e)}`, 'error')
    }
  }
}))
