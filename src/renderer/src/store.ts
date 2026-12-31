import { create } from 'zustand'
import type { AppSnapshot, BrowserAuthPrompt, BrowserSession, BrowserTab, EvidenceInput, NoteLinkInput, Project, ProjectStats, ScopeRule } from '@shared/types'

/**
 * Top-level workspaces, reached from the sidebar. Wirestoat is a security workbench first;
 * the embedded Chromium browser is a feature within it (dockable beside any tool, pop-out
 * into its own OS window, or opened full-canvas via the Browser workspace).
 */
export type WorkspaceTab =
  | 'dashboard'
  | 'intercept'
  | 'traffic'
  | 'rules'
  | 'sitemap'
  | 'sites'
  | 'replay'
  | 'intruder'
  | 'authz'
  | 'automate'
  | 'compare'
  | 'decoder'
  | 'oast'
  | 'notebook'
  | 'notes'
  | 'browser'
  | 'page'

/** The sub-view shown inside each workspace. */
export interface SubViews {
  dashboard: 'dashboard'
  intercept: 'intercept'
  browser: 'browser'
  traffic: 'requests' | 'actions' | 'endpoints' | 'websockets' | 'jsrecon'
  rules: 'rules'
  sitemap: 'sitemap'
  sites: 'sites'
  replay: 'requests'
  compare: 'compare'
  intruder: 'intruder'
  authz: 'authz'
  automate: 'automate'
  /** Storage kinds are sub-views of the Storage section. */
  page: 'overview' | 'observations' | 'cookies' | 'local' | 'session' | 'indexeddb' | 'caches' | 'sw' | 'dom'
  notebook: 'findings'
  notes: 'notes'
  decoder: 'decoder'
  oast: 'oast'
}

export type SettingsSection = 'scope' | 'identities' | 'environment' | 'rules' | 'network' | 'oast' | 'appearance' | 'project'
/** Where the browser docks relative to the active tool. */
export type BrowserDock = 'top' | 'left' | 'right'

export type DialogState =
  | { kind: 'userGuide' }
  | { kind: 'newProject' }
  | { kind: 'deleteProject' }
  | { kind: 'newIdentity' }
  | { kind: 'importCurl' }
  | { kind: 'httpAuth'; prompt: BrowserAuthPrompt }
  | { kind: 'requestNote'; requestId: string; current: string }
  | { kind: 'settings'; section: SettingsSection }
  | { kind: 'replayAs'; replayId: string }
  | { kind: 'saveEvidence'; evidence: EvidenceInput; suggestedTitle: string }
  | { kind: 'addToNote'; link: NoteLinkInput; suggestedTitle: string }
  | null

const LAYOUT_KEY = 'wirestoat.layout.v2'

export interface WorkspaceLayout {
  /** Browser shown next to the tool (⌘B). Hiding it keeps its tabs and state alive. */
  browserShown: boolean
  browserDock: BrowserDock
  /** Browser size along the split axis, as a fraction of the workspace. */
  browserFraction: number
  sidebarCollapsed: boolean
}

function loadLayout(): WorkspaceLayout {
  // Workbench-first default: tools get the full canvas until the user summons the Embedded Browser.
  const fallback: WorkspaceLayout = { browserShown: false, browserDock: 'right', browserFraction: 0.44, sidebarCollapsed: false }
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
  toast: { message: string; tone: ToastTone } | null
  errors: string[]
  /** Shown with a spinner while a slow operation (e.g. opening a large project) runs. */
  busy: string | null

  applySnapshot(s: AppSnapshot): void
  setTabs(tabs: BrowserTab[], activeTabId: string | null): void
  setScope(scope: ScopeRule[]): void
  setSessions(sessions: BrowserSession[]): void
  setProjects(projects: Project[]): void
  refreshProjectStats(): void
  setLayout(patch: Partial<WorkspaceLayout>): void
  toggleSidebar(): void
  /** ⌘B: show or hide the browser next to the current tool. */
  toggleBrowser(): void
  /** Summon the embedded browser (docked beside tools, full workspace, or detached window) with optional URL. */
  openBrowser(mode?: 'dock' | 'tab' | 'detach', url?: string): void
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
  notify(message: string, tone?: ToastTone): void
  dismissError(): void
}

type ToastTone = 'info' | 'success' | 'warning' | 'error'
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
  workspaceTab: 'dashboard',
  browserDetached: false,
  lastTool: 'dashboard',
  subViews: {
    dashboard: 'dashboard',
    intercept: 'intercept',
    browser: 'browser',
    traffic: 'requests',
    rules: 'rules',
    sitemap: 'sitemap',
    sites: 'sites',
    replay: 'requests',
    compare: 'compare',
    intruder: 'intruder',
    authz: 'authz',
    automate: 'automate',
    page: 'overview',
    notebook: 'findings',
    notes: 'notes',
    decoder: 'decoder',
    oast: 'oast'
  },
  siteFilter: null,
  paletteOpen: false,
  overlays: 0,
  dialog: null,
  toast: null,
  errors: [],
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
  refreshProjectStats: () => void window.wirestoat.project.stats().then((projectStats) => set({ projectStats })).catch(() => {}),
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
  toggleSidebar: () => get().setLayout({ sidebarCollapsed: !get().sidebarCollapsed }),
  toggleBrowser: () => {
    const { workspaceTab, browserShown, lastTool, setLayout } = get()
    // In the browser-only workspace ⌘B means "back to the tool, browser hidden".
    if (workspaceTab === 'browser') return set({ workspaceTab: lastTool }), setLayout({ browserShown: false })
    setLayout({ browserShown: !browserShown })
  },
  openBrowser: (mode = 'dock', url) => {
    const state = get()
    const tab = activeTab(state)
    const report = (p: Promise<unknown>) => p.catch((e) => get().notify(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e), 'error'))
    if (url) {
      if (tab && tab.url === 'about:blank') void report(window.wirestoat.tab.navigate(tab.id, url))
      else void report(window.wirestoat.tab.create({ url }))
    }
    if (mode === 'detach') {
      // Ensure tab/address bar controls remain reachable if popping out from a blank hidden browser.
      if (!url && !state.browserShown && (!tab || tab.url === 'about:blank')) state.setLayout({ browserShown: true })
      if (!state.browserDetached) void report(window.wirestoat.browser.setDetached(true))
      return
    }
    if (state.browserDetached) void report(window.wirestoat.browser.setDetached(false))
    if (mode === 'tab') {
      state.showWorkspace('browser')
    } else {
      if (state.workspaceTab === 'browser') return
      state.setLayout({ browserShown: true })
    }
  },
  toggleBrowserOnly: () => {
    const { workspaceTab, lastTool } = get()
    if (workspaceTab === 'browser') set({ workspaceTab: lastTool })
    else get().showWorkspace('browser')
  },
  toggleFocus: () => {
    const { workspaceTab, lastTool, setLayout } = get()
    if (workspaceTab === 'browser') set({ workspaceTab: lastTool })
    setLayout({ browserShown: false })
  },
  setBrowserDetached: (browserDetached) => set({ browserDetached }),
  toggleBrowserDetached: () => {
    const { browserDetached, workspaceTab, browserShown, setLayout } = get()
    const tab = activeTab(get())
    const report = (p: Promise<unknown>) => p.catch((e) => get().notify(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e), 'error'))
    if (browserDetached) {
      // Re-docking should reveal the browser pane even if the detached placeholder had been hidden.
      if (workspaceTab !== 'browser' && !browserShown) setLayout({ browserShown: true })
      void report(window.wirestoat.browser.setDetached(false))
    } else {
      if (!browserShown && (!tab || tab.url === 'about:blank')) setLayout({ browserShown: true })
      void report(window.wirestoat.browser.setDetached(true))
    }
  },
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
  dismissError: () => set(state => ({ errors: state.errors.slice(1) })),
  notify: (message, tone = 'info') => {
    if (tone === 'error') {
      set(state => state.errors.includes(message) ? state : { errors: [...state.errors, message] })
      return
    }
    set({ toast: { message, tone } })
    clearTimeout(toastTimer)
    toastTimer = setTimeout(() => set({ toast: null }), 4000)
  }
}))

export function activeTab(s: Pick<UiState, 'tabs' | 'activeTabId'>): BrowserTab | undefined {
  return s.tabs.find((t) => t.id === s.activeTabId)
}
