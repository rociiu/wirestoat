import { create } from 'zustand'
import type { EnvVar } from '@shared/env'

interface EnvState {
  vars: EnvVar[]
  load(): Promise<void>
  save(vars: EnvVar[]): Promise<void>
}

/** The current project's environment variables (`{{name}}` in Repeater and Intruder). */
export const useEnv = create<EnvState>((set) => ({
  vars: [],
  load: async () => set({ vars: await window.tracebit.env.get() }),
  save: async (vars) => {
    set({ vars })
    set({ vars: await window.tracebit.env.set(vars) })
  }
}))
