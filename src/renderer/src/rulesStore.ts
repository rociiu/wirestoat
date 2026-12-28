import { create } from 'zustand'
import type { Rule } from '@shared/rules'
import { projectGeneration, isCurrentProject } from './lib/projectGeneration'
import { ipcMessage } from './lib/ipcError'
import { useUi } from './store'

interface RulesState {
  rules: Rule[]
  load(): Promise<void>
  save(rules: Rule[]): Promise<void>
}

/** The current project's match/modify rules. */
export const useRules = create<RulesState>((set, get) => ({
  rules: [],
  load: async () => {
    const generation = projectGeneration()
    try {
      const rules = await window.wirestoat.rules.get()
      if (isCurrentProject(generation)) set({ rules })
    } catch {
      /* ignore during boot */
    }
  },
  save: async (rules) => {
    const generation = projectGeneration()
    const prev = get().rules
    set({ rules })
    try {
      const saved = await window.wirestoat.rules.set(rules)
      if (isCurrentProject(generation)) {
        set({ rules: saved })
        useUi.getState().notify('Rules saved', 'success')
      }
    } catch (e) {
      if (isCurrentProject(generation)) {
        set({ rules: prev })
        useUi.getState().notify(`Could not save rules: ${ipcMessage(e)}`, 'error')
      }
    }
  }
}))

export const activeRuleCount = (rules: Rule[]) => rules.filter((r) => r.enabled && r.actions.some((a) => a.name.trim())).length
