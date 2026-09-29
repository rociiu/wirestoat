import { create } from 'zustand'
import type { AppSnapshot, BrowserSession, BrowserTab, Project, ScopeRule } from '@shared/types'

export type WorkspaceTab = 'network' | 'replay' | 'storage' | 'decoder' | 'compare'

export type DialogState =
  | { kind: 'newProject' }
  | { kind: 'renameProject' }
  | { kind: 'deleteProject' }
  | { kind: 'newSession' }
  | { kind: 'sessions' }
  | null

const PANEL_KEY = 'tracebit.panel'

function loadPanel(): { width: number; collapsed: boolean } {
  try {
    const v = JSON.parse(localStorage.getItem(PANEL_KEY) ?? '')
    if (typeof v.width === 'number') return { width: v.width, collapsed: !!v.collapsed }
  } catch {
    /* first run */
  }
  return { width: 560, collapsed: false }
}

interface UiState {
  ready: boolean
  projects: Project[]
  project: Project | null
  sessions: BrowserSession[]
  scope: ScopeRule[]
  tabs: BrowserTab[]
  activeTabId: string | null

  panelWidth: number
  panelCollapsed: boolean
  workspaceTab: WorkspaceTab
  overlays: number
  dialog: DialogState
  toast: string | null

  applySnapshot(s: AppSnapshot): void
  setTabs(tabs: BrowserTab[], activeTabId: string | null): void
  setScope(scope: ScopeRule[]): void
  setSessions(sessions: BrowserSession[]): void
  setProjects(projects: Project[]): void
  setPanel(width: number, collapsed?: boolean): void
  togglePanel(): void
  showWorkspace(tab: WorkspaceTab): void
  pushOverlay(): void
  popOverlay(): void
  openDialog(d: DialogState): void
  notify(message: string): void
}

let toastTimer: ReturnType<typeof setTimeout> | undefined

export const useUi = create<UiState>((set, get) => ({
  ready: false,
  projects: [],
  project: null,
  sessions: [],
  scope: [],
  tabs: [],
  activeTabId: null,

  panelWidth: loadPanel().width,
  panelCollapsed: loadPanel().collapsed,
  workspaceTab: 'network',
  overlays: 0,
  dialog: null,
  toast: null,

  applySnapshot: (s) =>
    set({
      ready: true,
      projects: s.projects,
      project: s.project,
      sessions: s.sessions,
      scope: s.scope,
      tabs: s.tabs,
      activeTabId: s.activeTabId
    }),
  setTabs: (tabs, activeTabId) => set({ tabs, activeTabId }),
  setScope: (scope) => set({ scope }),
  setSessions: (sessions) => set({ sessions }),
  setProjects: (projects) => set({ projects, project: projects.find((p) => p.id === get().project?.id) ?? get().project }),
  setPanel: (width, collapsed) => {
    const next = { width, collapsed: collapsed ?? get().panelCollapsed }
    try {
      localStorage.setItem(PANEL_KEY, JSON.stringify(next))
    } catch {
      /* storage unavailable */
    }
    set({ panelWidth: next.width, panelCollapsed: next.collapsed })
  },
  togglePanel: () => get().setPanel(get().panelWidth, !get().panelCollapsed),
  showWorkspace: (tab) => {
    const { panelCollapsed, panelWidth, setPanel } = get()
    // Replay / Compare need room for side-by-side panes.
    const minWidth = tab === 'replay' || tab === 'compare' ? Math.min(760, Math.round(window.innerWidth * 0.7)) : 0
    set({ workspaceTab: tab })
    if (panelCollapsed || panelWidth < minWidth) setPanel(Math.max(panelWidth, minWidth), false)
  },
  pushOverlay: () => set((s) => ({ overlays: s.overlays + 1 })),
  popOverlay: () => set((s) => ({ overlays: Math.max(0, s.overlays - 1) })),
  openDialog: (dialog) => set({ dialog }),
  notify: (message) => {
    set({ toast: message })
    clearTimeout(toastTimer)
    toastTimer = setTimeout(() => set({ toast: null }), 1600)
  }
}))

export function activeTab(s: Pick<UiState, 'tabs' | 'activeTabId'>): BrowserTab | undefined {
  return s.tabs.find((t) => t.id === s.activeTabId)
}
