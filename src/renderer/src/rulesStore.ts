import { create } from 'zustand'
import type { Rule } from '@shared/rules'

interface RulesState {
  rules: Rule[]
  load(): Promise<void>
  save(rules: Rule[]): Promise<void>
}

/** The current project's match/modify rules. */
export const useRules = create<RulesState>((set) => ({
  rules: [],
  load: async () => set({ rules: await window.tracebit.rules.get() }),
  save: async (rules) => {
    set({ rules })
    set({ rules: await window.tracebit.rules.set(rules) })
  }
}))

export const activeRuleCount = (rules: Rule[]) => rules.filter((r) => r.enabled && r.actions.some((a) => a.name.trim())).length
