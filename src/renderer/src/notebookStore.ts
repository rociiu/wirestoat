import { create } from 'zustand'
import type { EvidenceInput, Finding } from '@shared/types'
import { useUi } from './store'

type FindingPatch = Partial<
  Pick<Finding, 'title' | 'status' | 'severity' | 'cvssScore' | 'cvssVector' | 'cwe' | 'asset' | 'steps' | 'impact' | 'remediation' | 'notes' | 'tags'>
>

interface NotebookState {
  findings: Finding[]
  selectedId: string | null
  init(findings: Finding[]): void
  select(id: string | null): void
  /** Apply a finding returned by the main process (create or update). */
  put(f: Finding | undefined): void
  create(title: string, evidence?: EvidenceInput[]): Promise<Finding>
  update(id: string, patch: FindingPatch): void
  addEvidence(id: string, evidence: EvidenceInput): Promise<void>
  removeEvidence(id: string, evidenceId: string): Promise<void>
  remove(id: string): Promise<void>
}

const saveTimers = new Map<string, ReturnType<typeof setTimeout>>()
const pending = new Map<string, FindingPatch>()

export const useNotebook = create<NotebookState>((set, get) => ({
  findings: [],
  selectedId: null,
  init: (findings) => {
    for (const timer of saveTimers.values()) clearTimeout(timer)
    saveTimers.clear()
    pending.clear()
    set({ findings, selectedId: findings[0]?.id ?? null })
  },
  select: (selectedId) => set({ selectedId }),
  put: (f) => {
    if (!f || f.projectId !== useUi.getState().project?.id) return
    set((s) => {
      const rest = s.findings.filter((x) => x.id !== f.id)
      return { findings: [f, ...rest].sort((a, b) => b.updatedAt - a.updatedAt) }
    })
  },
  create: async (title, evidence) => {
    const f = await window.tracebit.notebook.create(title, evidence)
    get().put(f)
    if (f.projectId === useUi.getState().project?.id) set({ selectedId: f.id })
    return f
  },
  update: (id, patch) => {
    // Edits apply locally at once and reach the database shortly after typing stops.
    set((s) => ({ findings: s.findings.map((f) => (f.id === id ? { ...f, ...patch } : f)) }))
    pending.set(id, { ...pending.get(id), ...patch })
    clearTimeout(saveTimers.get(id))
    saveTimers.set(
      id,
      setTimeout(() => {
        const p = pending.get(id)
        pending.delete(id)
        if (p) void window.tracebit.notebook.update(id, p)
      }, 400)
    )
  },
  addEvidence: async (id, evidence) => get().put(await window.tracebit.notebook.addEvidence(id, evidence)),
  removeEvidence: async (id, evidenceId) => get().put(await window.tracebit.notebook.removeEvidence(id, evidenceId)),
  remove: async (id) => {
    clearTimeout(saveTimers.get(id))
    pending.delete(id)
    await window.tracebit.notebook.remove(id)
    set((s) => {
      const findings = s.findings.filter((f) => f.id !== id)
      return { findings, selectedId: s.selectedId === id ? (findings[0]?.id ?? null) : s.selectedId }
    })
  }
}))

/** "Save to Notebook" from anywhere: asks which finding (or a new one) gets the evidence. */
export function saveToNotebook(evidence: EvidenceInput, suggestedTitle: string): void {
  useUi.getState().openDialog({ kind: 'saveEvidence', evidence, suggestedTitle })
}
