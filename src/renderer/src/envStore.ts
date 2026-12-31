import { create } from 'zustand'
import type { EnvVar } from '@shared/env'
import { projectGeneration, isCurrentProject } from './lib/projectGeneration'
import { ipcMessage } from './lib/ipcError'
import { useUi } from './store'

interface EnvState {
  vars: EnvVar[]
  load(): Promise<void>
  save(vars: EnvVar[]): Promise<void>
}

/** The current project's environment variables (`{{name}}` in Repeater and Intruder). */
export const useEnv = create<EnvState>((set, get) => ({
  vars: [],
  load: async () => {
    const generation = projectGeneration()
    try {
      const vars = await window.wirestoat.env.get()
      if (isCurrentProject(generation)) set({ vars })
    } catch {
      /* ignore during boot/switch */
    }
  },
  save: async (vars) => {
    const generation = projectGeneration()
    const prev = get().vars
    set({ vars })
    try {
      const saved = await window.wirestoat.env.set(vars)
      if (isCurrentProject(generation)) set({ vars: saved })
    } catch (e) {
      if (isCurrentProject(generation)) {
        set({ vars: prev })
        useUi.getState().notify(ipcMessage(e), 'error')
      }
    }
  }
}))
