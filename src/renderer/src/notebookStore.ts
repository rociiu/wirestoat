import { draftQueue, flushDrafts } from './lib/drafts'
import { create } from 'zustand'
import type { EvidenceInput, Finding, FindingSeverity } from '@shared/types'
import { useUi } from './store'

type FindingPatch = Partial<
  Omit<Pick<Finding, 'title' | 'status' | 'severity' | 'cvssScore' | 'cvssVector' | 'cwe' | 'asset' | 'steps' | 'impact' | 'remediation' | 'notes' | 'tags'>, 'severity'> & {
    severity?: FindingSeverity | null
  }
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

const enqueue = draftQueue<FindingPatch>((id, patch) => window.wirestoat.notebook.update(id, patch))

export const useNotebook = create<NotebookState>((set, get) => ({
  findings: [],
  selectedId: null,
  init: (findings) => {
    set({ findings, selectedId: findings[0]?.id ?? null })
  },
  select: (selectedId) => set({ selectedId }),
  put: (f) => {
    if (!f || f.projectId !== useUi.getState().project?.id) return
    set((s) => {
      // Link and attachment replies must never replace locally edited fields.
      const current = s.findings.find(x => x.id === f.id)
      const record = current ? { ...current, evidence: f.evidence, updatedAt: f.updatedAt } : f
      return { findings: [record, ...s.findings.filter(x => x.id !== f.id)].sort((a, b) => b.updatedAt - a.updatedAt) }
    })
  },
  create: async (title, evidence) => {
    const f = await window.wirestoat.notebook.create(title, evidence)
    get().put(f)
    if (f.projectId === useUi.getState().project?.id) set({ selectedId: f.id })
    return f
  },
  update: (id, patch) => {
    const { severity, ...rest } = patch
    const localPatch: Partial<Finding> = {
      ...rest,
      ...('severity' in patch ? { severity: severity ?? undefined } : {})
    }
    // Edits apply locally at once and reach the database shortly after typing stops.
    set((s) => ({ findings: s.findings.map((f) => (f.id === id ? { ...f, ...localPatch } : f)) }))
    const project = useUi.getState().project
    if (project) enqueue(project.id, id, patch)
  },
  addEvidence: async (id, evidence) => get().put(await window.wirestoat.notebook.addEvidence(id, evidence)),
  removeEvidence: async (id, evidenceId) => get().put(await window.wirestoat.notebook.removeEvidence(id, evidenceId)),
  remove: async (id) => {
    const project = useUi.getState().project
    if (project) enqueue.cancel(project.id, id)
    await flushDrafts()
    await window.wirestoat.notebook.remove(id)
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
