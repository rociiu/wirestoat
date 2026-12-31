import { formatShortcut } from '@/lib/theme'
import { useEffect, useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useUi, type SubViews, type WorkspaceTab } from '@/store'
import { useTraffic } from '@/traffic'
import { useReplay } from '@/replayStore'
import { useIntruder, openIntruder } from '@/intruderStore'
import { authzBypassCount, useAuthz } from '@/authzStore'
import { useIntercept } from '@/interceptStore'
import { activeRuleCount, useRules } from '@/rulesStore'
import { useOast } from '@/oastStore'
import { useNotebook } from '@/notebookStore'
import { useNotes } from '@/notesStore'
import { useSites } from '@/sitesStore'
import { changeProject } from '@/lib/snapshot'
import { Icon, Logo } from './Icon'
import { useMenu, type MenuItem } from './Menu'

type IconName = Parameters<typeof Icon>[0]['name']

/** 1234 → "1.2K". */
export function compactCount(n: number): string {
  if (n < 1000) return String(n)
  if (n < 10_000) return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}K`
  return `${Math.round(n / 1000)}K`
}

const plural = (n: number, word: string) => `${compactCount(n)} ${word}${n === 1 ? '' : 's'}`

/** Distinct sites + untriaged site count in the current project's captured traffic (O(#sites), never scans 20k requests). */
function useSiteStats(): { total: number; discovered: number } {
  const sitesVersion = useTraffic((s) => s.sitesVersion)
  const status = useSites((s) => s.status)
  return useMemo(() => {
    const { siteCounts } = useTraffic.getState()
    let discovered = 0
    for (const host of siteCounts.keys()) {
      if (!status[host]) discovered++
    }
    return { total: siteCounts.size, discovered }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sitesVersion, status])
}

function ProjectSwitcher({ collapsed }: { collapsed: boolean }) {
  const { projects, project, projectStats, openDialog, openSettings, refreshProjectStats } = useUi(
    useShallow((s) => ({
      projects: s.projects,
      project: s.project,
      projectStats: s.projectStats,
      openDialog: s.openDialog,
      openSettings: s.openSettings,
      refreshProjectStats: s.refreshProjectStats
    }))
  )
  const requests = useTraffic((s) => (s.version >= 0 ? s.map.size : 0))
  const sites = useTraffic((s) => (s.sitesVersion >= 0 ? s.siteCounts.size : 0))
  const menu = useMenu()
  const api = window.wirestoat

  useEffect(() => {
    if (menu.isOpen) refreshProjectStats()
  }, [menu.isOpen, refreshProjectStats])

  const items: MenuItem[] = [
    { heading: 'Switch project' },
    ...projects.map((p) => {
      const st = p.id === project?.id ? { requests, sites, findings: useNotebook.getState().findings.length } : projectStats[p.id]
      return {
        label: `${p.id === project?.id ? '✓ ' : '   '}${p.name}`,
        hint: st ? `${plural(st.sites, 'site')} · ${compactCount(st.requests)} req` : undefined,
        onClick: () => {
          if (p.id !== project?.id) void changeProject(`Opening ${p.name}…`, () => api.project.open(p.id), (s) => `Opened ${s.project.name}`)
        }
      }
    }),
    { separator: true },
    { label: 'New Project…', onClick: () => openDialog({ kind: 'newProject' }), hint: formatShortcut('⇧⌘N') },
    { label: 'Manage Projects…', onClick: () => openSettings('project') }
  ]

  return (
    <>
      <button
        className="project-switcher no-drag"
        aria-label={collapsed ? 'Switch project' : undefined} aria-haspopup="menu" aria-expanded={menu.isOpen}
        onClick={(e) => menu.openBelow(e.currentTarget)}
        aria-description={project ? `${project.name} — Switch project` : 'Switch project'}
      >
        <span className="ps-icon">
          <Icon name="globe" size={14} />
        </span>
        {!collapsed && (
          <>
            <span className="ps-text">
              <span className="ps-name">{project?.name}</span>
              <span className="ps-meta">
                {plural(sites, 'site')} · {plural(requests, 'request')}
              </span>
            </span>
            <Icon name="updown" size={12} />
          </>
        )}
      </button>
      {menu.node(items)}
    </>
  )
}

interface NavItem {
  label: string
  icon: IconName
  to?: { tab: WorkspaceTab; sub?: string }
  run?: () => void
  count?: number
  badgeTone?: 'warn' | 'err' | 'ok' | 'accent'
  dot?: 'live' | 'hold' | 'err'
  hint?: string
}

function isActive(item: NavItem, tab: WorkspaceTab, subViews: SubViews): boolean {
  if (!item.to || item.to.tab !== tab) return false
  if (!item.to.sub) return true
  const sub = subViews[tab] as string
  if (tab === 'traffic' && item.to.sub === 'requests') return true
  return sub === item.to.sub
}

function goIntruder(): void {
  const ui = useUi.getState()
  const intruder = useIntruder.getState()
  const replayId = intruder.replayId ?? useReplay.getState().activeId
  if (replayId) openIntruder(replayId)
  else {
    ui.showWorkspace('intruder')
    if (!intruder.loadedRunId && intruder.runs.length === 0) {
      ui.notify('Send a request to Repeater first, then open Intruder on it', 'warning')
    }
  }
}

export function Sidebar() {
  const {
    workspaceTab,
    subViews,
    showWorkspace,
    openSettings,
    openDialog,
    sessions,
    tabs,
    browserShown,
    browserDetached,
    sidebarCollapsed,
    toggleSidebar
  } = useUi(
    useShallow((s) => ({
      workspaceTab: s.workspaceTab,
      subViews: s.subViews,
      showWorkspace: s.showWorkspace,
      openSettings: s.openSettings,
      openDialog: s.openDialog,
      sessions: s.sessions,
      tabs: s.tabs,
      browserShown: s.browserShown,
      browserDetached: s.browserDetached,
      sidebarCollapsed: s.sidebarCollapsed,
      toggleSidebar: s.toggleSidebar
    }))
  )
  const requests = useTraffic((s) => s.version && s.map.size)
  const replays = useReplay((s) => s.items.length)
  const authzEnabled = useAuthz((s) => s.config.enabled)
  const authzBypasses = useAuthz((s) => authzBypassCount(s.entries))
  const intercept = useIntercept()
  const activeRules = activeRuleCount(useRules((s) => s.rules))
  const oastHits = useOast((s) => s.callbacks.length)
  const findings = useNotebook((s) => s.findings.length)
  const notes = useNotes((s) => s.notes.length)
  const siteStats = useSiteStats()

  const groups: Array<{ title: string; items: NavItem[] }> = [
    {
      title: 'Overview',
      items: [
        { label: 'Dashboard', icon: 'dashboard', to: { tab: 'dashboard' }, hint: 'Engagement command center & live engine status' }
      ]
    },
    {
      title: 'Proxy',
      items: [
        {
          label: 'Intercept',
          icon: 'intercept',
          to: { tab: 'intercept' },
          count: intercept.queue.length || undefined,
          badgeTone: intercept.queue.length ? 'warn' : undefined,
          dot: intercept.enabled ? 'hold' : undefined,
          hint: 'Pause, edit, mock, or drop live requests & responses (⌘I)'
        },
        {
          label: 'HTTP History',
          icon: 'list',
          to: { tab: 'traffic', sub: 'requests' },
          count: requests,
          hint: 'Captured HTTP requests, Actions, Endpoints, WebSockets & JS Recon'
        },
        {
          label: 'Match & Replace',
          icon: 'sliders',
          to: { tab: 'rules' },
          count: activeRules || undefined,
          badgeTone: activeRules ? 'accent' : undefined,
          hint: 'Rewrite live browser and tool requests/responses'
        }
      ]
    },
    {
      title: 'Target',
      items: [
        { label: 'Sitemap', icon: 'tree', to: { tab: 'sitemap' }, hint: 'Site → path → endpoint tree inferred from traffic' },
        {
          label: 'Sites',
          icon: 'server',
          to: { tab: 'sites' },
          count: siteStats.total,
          badgeTone: siteStats.discovered ? 'accent' : undefined,
          hint: 'Discovered hosts, scope status, and triage'
        }
      ]
    },
    {
      title: 'Testing',
      items: [
        { label: 'Repeater', icon: 'repeat', to: { tab: 'replay', sub: 'requests' }, count: replays, hint: 'Manually craft, modify, and resend requests' },
        { label: 'Intruder', icon: 'target', to: { tab: 'intruder' }, run: goIntruder, hint: 'Parameterized fuzzing & payload runner' },
        {
          label: 'Authz',
          icon: 'shield',
          to: { tab: 'authz' },
          count: authzBypasses || undefined,
          badgeTone: authzBypasses ? 'err' : undefined,
          dot: authzBypasses ? 'err' : authzEnabled ? 'live' : undefined,
          hint: 'Live background authorization testing (Auto-Authz)'
        },
        { label: 'Automate', icon: 'bolt', to: { tab: 'automate' }, hint: 'Multi-step request sequences & login macros' }
      ]
    },
    {
      title: 'Tools',
      items: [
        { label: 'Comparer', icon: 'diff', to: { tab: 'compare' }, hint: 'Visual & structural diff for HTTP responses' },
        { label: 'Decoder', icon: 'code', to: { tab: 'decoder' }, hint: 'Chained encode/decode/hash pipeline & JWT workbench' },
        {
          label: 'OAST',
          icon: 'radio',
          to: { tab: 'oast' },
          count: oastHits || undefined,
          badgeTone: oastHits ? 'warn' : undefined,
          hint: 'BYO out-of-band callback / webhook monitor'
        }
      ]
    },
    {
      title: 'Organize',
      items: [
        { label: 'Findings', icon: 'flag', to: { tab: 'notebook' }, count: findings, hint: 'Structured vulnerability records & redacted report export' },
        { label: 'Notes', icon: 'note', to: { tab: 'notes' }, count: notes, hint: 'Linked investigation notes' }
      ]
    },
    {
      title: 'Browser',
      items: [
        {
          label: 'Browser',
          icon: 'browser',
          to: { tab: 'browser' },
          count: tabs.length > 1 ? tabs.length : undefined,
          dot: browserShown || browserDetached || workspaceTab === 'browser' ? 'live' : undefined,
          hint: 'Embedded Chromium browser — full view (⌘\\) or dock beside tools (⌘B)'
        },
        {
          label: 'Page Inspector',
          icon: 'page',
          to: { tab: 'page' },
          hint: 'Overview, passive observations, storage, and DOM/postMessage of the active browser tab'
        }
      ]
    }
  ]

  return (
    <nav className={`sidebar${sidebarCollapsed ? ' collapsed' : ''}`} aria-label="Workbench navigation">
      <div className="sb-brand drag">
        {!sidebarCollapsed && (
          <>
            <Logo size={18} />
            <span className="sb-brand-name">Wirestoat</span>
            <button
              className="icon-btn sm sb-collapse no-drag"
              onClick={toggleSidebar}
              aria-label="Collapse sidebar"
              title="Collapse sidebar"
            >
              <Icon name="sidebar" size={13} />
            </button>
          </>
        )}
      </div>
      {sidebarCollapsed && (
        <button
          className="sb-expand-btn no-drag"
          onClick={toggleSidebar}
          aria-label="Expand sidebar"
          title="Expand sidebar"
        >
          <Icon name="sidebar" size={14} />
        </button>
      )}
      <ProjectSwitcher collapsed={sidebarCollapsed} />
      <div className="sb-scroll">
        {groups.map((g) => (
          <div className="sb-group" key={g.title}>
            {!sidebarCollapsed && <div className="sb-title">{g.title}</div>}
            {g.items.map((item) => {
              const active = isActive(item, workspaceTab, subViews)
              return (
                <button
                  key={item.label}
                  className={`sb-item${active ? ' on' : ''}`}
                  aria-label={sidebarCollapsed ? item.label : undefined}
                  aria-description={collapsedTitle(sidebarCollapsed, item.label, item.hint)}
                  aria-current={active ? 'page' : undefined}
                  onClick={() => (item.run ? item.run() : item.to && showWorkspace(item.to.tab, item.to.sub as never))}
                >
                  <span className="sb-icon-wrap">
                    <Icon name={item.icon} size={14} />
                    {item.dot && <span className={`sb-dot ${item.dot}`} />}
                  </span>
                  {!sidebarCollapsed && <span className="label">{item.label}</span>}
                  {!sidebarCollapsed && !!item.count && (
                    <span className={`count${item.badgeTone ? ` tone-${item.badgeTone}` : ''}`}>{compactCount(item.count)}</span>
                  )}
                </button>
              )
            })}
          </div>
        ))}
      </div>
      <div className="sb-foot">
        <button
          className="sb-item"
          onClick={() => openSettings('identities')}
          aria-label={sidebarCollapsed ? 'Identities' : undefined}
          aria-description={collapsedTitle(sidebarCollapsed, 'Identities', 'Isolated browser identities & auth rules')}
        >
          <span className="sb-icon-wrap">
            <Icon name="users" size={14} />
          </span>
          {!sidebarCollapsed && <span className="label">Identities</span>}
          {!sidebarCollapsed && sessions.length > 0 && <span className="count">{sessions.length}</span>}
        </button>
        <button
          className="sb-item"
          onClick={() => openSettings('scope')}
          aria-label={sidebarCollapsed ? 'Settings' : undefined}
          aria-description={collapsedTitle(sidebarCollapsed, 'Settings', 'Scope, identities, environment, network & appearance')}
        >
          <span className="sb-icon-wrap">
            <Icon name="settings" size={14} />
          </span>
          {!sidebarCollapsed && <span className="label">Settings</span>}
        </button>
        <button
          className="sb-item"
          aria-label="User Guide"
          onClick={() => openDialog({ kind: 'userGuide' })}
          title="User Guide (F1)"
        >
          <Icon name="book" size={14} />
          {!sidebarCollapsed && <><span className="label">User Guide</span><span className="count">F1</span></>}
        </button>
      </div>
    </nav>
  )
}

function collapsedTitle(collapsed: boolean, label: string, hint?: string): string | undefined {
  if (hint) hint = formatShortcut(hint)
  if (!collapsed) return hint
  return hint ? `${label} — ${hint}` : label
}
