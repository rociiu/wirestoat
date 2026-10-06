import { create } from 'zustand'
import type { Rule } from '@shared/rules'
import { projectGeneration, isCurrentProject } from './lib/projectGeneration'

interface RulesState {
  rules: Rule[]
  load(): Promise<void>
  save(rules: Rule[]): Promise<void>
}

/** The current project's match/modify rules. */
export const useRules = create<RulesState>((set) => ({
  rules: [],
  load: async () => {
    const generation = projectGeneration()
    const rules = await window.tracebit.rules.get()
    if (isCurrentProject(generation)) set({ rules })
  },
  save: async (rules) => {
    const generation = projectGeneration()
    set({ rules })
    const saved = await window.tracebit.rules.set(rules)
    if (isCurrentProject(generation)) set({ rules: saved })
  }
}))

export const activeRuleCount = (rules: Rule[]) => rules.filter((r) => r.enabled && r.actions.some((a) => a.name.trim())).length
