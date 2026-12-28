import { create } from 'zustand'
import type { EnvVar } from '@shared/env'
import { projectGeneration, isCurrentProject } from './lib/projectGeneration'

interface EnvState {
  vars: EnvVar[]
  load(): Promise<void>
  save(vars: EnvVar[]): Promise<void>
}

/** The current project's environment variables (`{{name}}` in Repeater and Intruder). */
export const useEnv = create<EnvState>((set) => ({
  vars: [],
  load: async () => {
    const generation = projectGeneration()
    const vars = await window.wirestoat.env.get()
    if (isCurrentProject(generation)) set({ vars })
  },
  save: async (vars) => {
    const generation = projectGeneration()
    set({ vars })
    const saved = await window.wirestoat.env.set(vars)
    if (isCurrentProject(generation)) set({ vars: saved })
  }
}))
