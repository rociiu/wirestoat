import { create } from 'zustand'
import type { AppSnapshot, BrowserSession, BrowserTab, EvidenceInput, Project, ScopeRule } from '@shared/types'

/** Top-level workspaces in the security panel. New features become sub-views, not new workspaces. */
export type WorkspaceTab = 'traffic' | 'replay' | 'page' | 'notebook' | 'decoder'

/** The sub-view shown inside each workspace. */
export interface SubViews {
  traffic: 'requests' | 'actions' | 'endpoints' | 'websockets'
  replay: 'requests' | 'compare'
  /** Storage kinds are sub-views of the Storage section. */
  page: 'overview' | 'observations' | 'cookies' | 'local' | 'session'
  notebook: 'findings'
  decoder: 'decoder'
}

export type SettingsSection = 'scope' | 'identities' | 'project'
export type Dock = 'right' | 'bottom'

export type DialogState =
  | { kind: 'newProject' }
  | { kind: 'deleteProject' }
  | { kind: 'newIdentity' }
  | { kind: 'settings'; section: SettingsSection }
  | { kind: 'replayAs'; replayId: string }
  | { kind: 'intruder'; replayId: string }
  | { kind: 'saveEvidence'; evidence: EvidenceInput; suggestedTitle: string }
  | null

const PANEL_KEY = 'tracebit.panel'

interface PanelLayout {
  width: number
  height: number
  collapsed: boolean
  dock: Dock
  maximized: boolean
}

function loadPanel(): PanelLayout {
  const fallback: PanelLayout = { width: 560, height: 340, collapsed: false, dock: 'right', maximized: false }
  try {
    const v = JSON.parse(localStorage.getItem(PANEL_KEY) ?? '')
    if (typeof v.width === 'number')
      return {
        width: v.width,
        height: typeof v.height === 'number' ? v.height : fallback.height,
        collapsed: !!v.collapsed,
        dock: v.dock === 'bottom' ? 'bottom' : 'right',
        // A maximized panel hides the page; always start with the page visible.
        maximized: false
      }
  } catch {
    /* first run */
  }
  return fallback
}

const initialPanel = loadPanel()

interface UiState {
  ready: boolean
  projects: Project[]
  project: Project | null
  sessions: BrowserSession[]
  scope: ScopeRule[]
  tabs: BrowserTab[]
  activeTabId: string | null

  panelWidth: number
  panelHeight: number
  panelCollapsed: boolean
  dock: Dock
  maximized: boolean
  workspaceTab: WorkspaceTab
  subViews: SubViews
  paletteOpen: boolean
  overlays: number
  dialog: DialogState
  toast: string | null
  /** Shown with a spinner while a slow operation (e.g. opening a large project) runs. */
  busy: string | null

  applySnapshot(s: AppSnapshot): void
  setTabs(tabs: BrowserTab[], activeTabId: string | null): void
  setScope(scope: ScopeRule[]): void
  setSessions(sessions: BrowserSession[]): void
  setProjects(projects: Project[]): void
  setPanel(patch: Partial<PanelLayout>): void
  togglePanel(): void
  toggleMaximized(): void
  setDock(dock: Dock): void
  showWorkspace<T extends WorkspaceTab>(tab: T, sub?: SubViews[T]): void
  setSubView<T extends WorkspaceTab>(tab: T, sub: SubViews[T]): void
  setPaletteOpen(open: boolean): void
  openSettings(section?: SettingsSection): void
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

  panelWidth: initialPanel.width,
  panelHeight: initialPanel.height,
  panelCollapsed: initialPanel.collapsed,
  dock: initialPanel.dock,
  maximized: initialPanel.maximized,
  workspaceTab: 'traffic',
  subViews: { traffic: 'requests', replay: 'requests', page: 'overview', notebook: 'findings', decoder: 'decoder' },
  paletteOpen: false,
  overlays: 0,
  dialog: null,
  toast: null,
  busy: null,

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
  setPanel: (patch) => {
    const { panelWidth, panelHeight, panelCollapsed, dock, maximized } = get()
    const next: PanelLayout = { width: panelWidth, height: panelHeight, collapsed: panelCollapsed, dock, maximized, ...patch }
    try {
      localStorage.setItem(PANEL_KEY, JSON.stringify(next))
    } catch {
      /* storage unavailable */
    }
    set({ panelWidth: next.width, panelHeight: next.height, panelCollapsed: next.collapsed, dock: next.dock, maximized: next.maximized })
  },
  togglePanel: () => get().setPanel({ collapsed: !get().panelCollapsed }),
  toggleMaximized: () => get().setPanel({ maximized: !get().maximized, collapsed: false }),
  setDock: (dock) => get().setPanel({ dock, collapsed: false }),
  showWorkspace: (tab, sub) => {
    const { panelCollapsed, panelWidth, dock, setPanel } = get()
    // Replay / Compare need room for side-by-side panes when docked on the right.
    const minWidth = tab === 'replay' && dock === 'right' ? Math.min(760, Math.round(window.innerWidth * 0.7)) : 0
    set((s) => ({ workspaceTab: tab, subViews: sub ? { ...s.subViews, [tab]: sub } : s.subViews }))
    if (panelCollapsed || panelWidth < minWidth) setPanel({ width: Math.max(panelWidth, minWidth), collapsed: false })
  },
  setSubView: (tab, sub) => set((s) => ({ subViews: { ...s.subViews, [tab]: sub } })),
  setPaletteOpen: (paletteOpen) => set({ paletteOpen }),
  openSettings: (section = 'scope') => set({ dialog: { kind: 'settings', section } }),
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
