import { create } from 'zustand'
import type { AppSnapshot, BrowserSession, BrowserTab, EvidenceInput, NoteLinkInput, Project, ProjectStats, ScopeRule } from '@shared/types'

/**
 * Top-level workspaces, reached from the sidebar. 'browser' is the browser on its own (no tool);
 * every other workspace is a tool that the browser can be docked next to.
 */
export type WorkspaceTab = 'browser' | 'traffic' | 'sitemap' | 'replay' | 'intruder' | 'authz' | 'automate' | 'page' | 'notebook' | 'notes' | 'decoder' | 'oast' | 'sites'

/** The sub-view shown inside each workspace. */
export interface SubViews {
  browser: 'browser'
  traffic: 'requests' | 'actions' | 'endpoints' | 'websockets' | 'jsrecon'
  sitemap: 'sitemap'
  replay: 'requests' | 'compare'
  intruder: 'intruder'
  authz: 'authz'
  automate: 'automate'
  /** Storage kinds are sub-views of the Storage section. */
  page: 'overview' | 'observations' | 'cookies' | 'local' | 'session' | 'indexeddb' | 'caches' | 'sw' | 'dom'
  notebook: 'findings'
  notes: 'notes'
  decoder: 'decoder'
  oast: 'oast'
  sites: 'sites'
}

export type SettingsSection = 'scope' | 'identities' | 'environment' | 'rules' | 'network' | 'oast' | 'appearance' | 'project'
/** Where the browser docks relative to the active tool. */
export type BrowserDock = 'top' | 'left' | 'right'

export type DialogState =
  | { kind: 'newProject' }
  | { kind: 'deleteProject' }
  | { kind: 'newIdentity' }
  | { kind: 'importCurl' }
  | { kind: 'settings'; section: SettingsSection }
  | { kind: 'replayAs'; replayId: string }
  | { kind: 'saveEvidence'; evidence: EvidenceInput; suggestedTitle: string }
  | { kind: 'addToNote'; link: NoteLinkInput; suggestedTitle: string }
  | null

const LAYOUT_KEY = 'tracebit.layout'

export interface WorkspaceLayout {
  /** Browser shown next to the tool (⌘B). Hiding it keeps its tabs and state alive. */
  browserShown: boolean
  browserDock: BrowserDock
  /** Browser size along the split axis, as a fraction of the workspace. */
  browserFraction: number
  sidebarCollapsed: boolean
}

function loadLayout(): WorkspaceLayout {
  const fallback: WorkspaceLayout = { browserShown: true, browserDock: 'top', browserFraction: 0.45, sidebarCollapsed: false }
  try {
    const v = JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? '')
    return {
      browserShown: typeof v.browserShown === 'boolean' ? v.browserShown : fallback.browserShown,
      browserDock: ['top', 'left', 'right'].includes(v.browserDock) ? v.browserDock : fallback.browserDock,
      browserFraction: typeof v.browserFraction === 'number' ? Math.min(0.85, Math.max(0.15, v.browserFraction)) : fallback.browserFraction,
      sidebarCollapsed: !!v.sidebarCollapsed
    }
  } catch {
    /* first run */
  }
  return fallback
}

const initialLayout = loadLayout()

interface UiState extends WorkspaceLayout {
  ready: boolean
  projects: Project[]
  project: Project | null
  projectStats: Record<string, ProjectStats>
  sessions: BrowserSession[]
  scope: ScopeRule[]
  tabs: BrowserTab[]
  activeTabId: string | null

  workspaceTab: WorkspaceTab
  /** The tool shown before switching to the browser-only workspace, so ⌘\\ can go back. */
  lastTool: WorkspaceTab
  subViews: SubViews
  /** Project-wide Site filter (a host, or null for all sites). */
  siteFilter: string | null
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
  refreshProjectStats(): void
  setLayout(patch: Partial<WorkspaceLayout>): void
  /** ⌘B: show or hide the browser next to the current tool. */
  toggleBrowser(): void
  /** ⌘\\: switch between the browser-only workspace and the last tool. */
  toggleBrowserOnly(): void
  /** ⇧⌘\\: focus mode: the tool alone. */
  toggleFocus(): void
  /** Browser is popped out into its own window (main-process truth; not persisted). */
  browserDetached: boolean
  setBrowserDetached(on: boolean): void
  toggleBrowserDetached(): void
  showWorkspace<T extends WorkspaceTab>(tab: T, sub?: SubViews[T]): void
  setSubView<T extends WorkspaceTab>(tab: T, sub: SubViews[T]): void
  setSiteFilter(site: string | null): void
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

  ...initialLayout,
  projectStats: {},
  workspaceTab: 'traffic',
  browserDetached: false,
  lastTool: 'traffic',
  subViews: { browser: 'browser', traffic: 'requests', sitemap: 'sitemap', replay: 'requests', intruder: 'intruder', authz: 'authz', automate: 'automate', page: 'overview', notebook: 'findings', notes: 'notes', decoder: 'decoder', oast: 'oast', sites: 'sites' },
  siteFilter: null,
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
      activeTabId: s.activeTabId,
      browserDetached: s.browserDetached,
      siteFilter: null
    }),
  setTabs: (tabs, activeTabId) => set({ tabs, activeTabId }),
  setScope: (scope) => set({ scope }),
  setSessions: (sessions) => set({ sessions }),
  setProjects: (projects) => set({ projects, project: projects.find((p) => p.id === get().project?.id) ?? get().project }),
  refreshProjectStats: () => void window.tracebit.project.stats().then((projectStats) => set({ projectStats })),
  setLayout: (patch) => {
    const { browserShown, browserDock, browserFraction, sidebarCollapsed } = get()
    const next: WorkspaceLayout = { browserShown, browserDock, browserFraction, sidebarCollapsed, ...patch }
    try {
      localStorage.setItem(LAYOUT_KEY, JSON.stringify(next))
    } catch {
      /* storage unavailable */
    }
    set(next)
  },
  toggleBrowser: () => {
    const { workspaceTab, browserShown, lastTool, setLayout } = get()
    // In the browser-only workspace ⌘B means "back to the tool, browser hidden".
    if (workspaceTab === 'browser') return set({ workspaceTab: lastTool }), setLayout({ browserShown: false })
    setLayout({ browserShown: !browserShown })
  },
  toggleBrowserOnly: () => {
    const { workspaceTab, lastTool } = get()
    if (workspaceTab === 'browser') set({ workspaceTab: lastTool })
    else get().showWorkspace('browser')
  },
  toggleFocus: () => {
    const { workspaceTab, lastTool, browserShown, setLayout } = get()
    if (workspaceTab === 'browser') set({ workspaceTab: lastTool })
    setLayout({ browserShown: workspaceTab === 'browser' ? false : !browserShown })
  },
  setBrowserDetached: (browserDetached) => set({ browserDetached }),
  toggleBrowserDetached: () => void window.tracebit.browser.setDetached(!get().browserDetached),
  showWorkspace: (tab, sub) =>
    set((s) => ({
      workspaceTab: tab,
      lastTool: tab === 'browser' ? s.lastTool : tab,
      subViews: sub ? { ...s.subViews, [tab]: sub } : s.subViews
    })),
  setSubView: (tab, sub) => set((s) => ({ subViews: { ...s.subViews, [tab]: sub } })),
  setSiteFilter: (siteFilter) => set({ siteFilter }),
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
