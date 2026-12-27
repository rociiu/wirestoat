import { useEffect, useMemo } from 'react'
import { useUi, type SubViews, type WorkspaceTab } from '@/store'
import { useTraffic } from '@/traffic'
import { useReplay } from '@/replayStore'
import { useIntruder, openIntruder } from '@/intruderStore'
import { authzBypassCount, useAuthz } from '@/authzStore'
import { useOast } from '@/oastStore'
import { useNotebook } from '@/notebookStore'
import { useNotes } from '@/notesStore'
import { changeProject } from '@/lib/snapshot'
import { siteOf } from '@shared/sites'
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

/** Distinct sites in the current project's captured traffic. */
function useSiteCount(): number {
  const version = useTraffic((s) => s.version)
  return useMemo(() => {
    const hosts = new Set<string>()
    for (const r of useTraffic.getState().map.values()) {
      const h = siteOf(r.url)
      if (h) hosts.add(h)
    }
    return hosts.size
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version])
}

function ProjectSwitcher() {
  const { projects, project, projectStats, openDialog, openSettings, refreshProjectStats } = useUi()
  const requests = useTraffic((s) => s.version && s.map.size)
  const sites = useSiteCount()
  const menu = useMenu()
  const api = window.tracebit

  // Counts for the other projects come from the database; refresh whenever the menu opens.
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
    { label: 'New Project…', onClick: () => openDialog({ kind: 'newProject' }), hint: '⇧⌘N' },
    { label: 'Manage Projects…', onClick: () => openSettings('project') }
  ]

  return (
    <>
      <button className="project-switcher no-drag" onClick={(e) => menu.openBelow(e.currentTarget)} title="Switch project">
        <span className="ps-icon">
          <Icon name="globe" size={15} />
        </span>
        <span className="ps-text">
          <span className="ps-name">{project?.name}</span>
          <span className="ps-meta">
            {plural(sites, 'site')} · {plural(requests, 'request')}
          </span>
        </span>
        <Icon name="updown" size={12} />
      </button>
      {menu.node(items)}
    </>
  )
}

interface NavItem {
  label: string
  icon: IconName
  /** Workspace (and sub-view) this item shows; omitted for items that run an action. */
  to?: { tab: WorkspaceTab; sub?: string }
  run?: () => void
  count?: number
  hint?: string
}

function isActive(item: NavItem, tab: WorkspaceTab, subViews: SubViews): boolean {
  if (!item.to || item.to.tab !== tab) return false
  if (!item.to.sub) return true
  const sub = subViews[tab] as string
  // Traffic's Actions / WebSockets sub-views belong to the Traffic item.
  if (tab === 'traffic' && item.to.sub === 'requests') return sub !== 'endpoints'
  return sub === item.to.sub
}

function goIntruder(): void {
  const ui = useUi.getState()
  const intruder = useIntruder.getState()
  const replayId = intruder.replayId ?? useReplay.getState().activeId
  if (replayId) openIntruder(replayId)
  else {
    ui.showWorkspace('intruder')
    ui.notify('Send a request to Repeater first, then open Intruder on it')
  }
}

export function Sidebar() {
  const { workspaceTab, subViews, showWorkspace, openSettings, sessions } = useUi()
  const requests = useTraffic((s) => s.version && s.map.size)
  const replays = useReplay((s) => s.items.length)
  const authzBypasses = useAuthz((s) => authzBypassCount(s.entries))
  const oastHits = useOast((s) => s.callbacks.length)
  const findings = useNotebook((s) => s.findings.length)
  const notes = useNotes((s) => s.notes.length)
  const sites = useSiteCount()

  const groups: Array<{ title: string; items: NavItem[] }> = [
    {
      title: 'Workspace',
      items: [
        { label: 'Browser', icon: 'browser', to: { tab: 'browser' }, hint: 'Browser only (⌘\\)' },
        { label: 'Traffic', icon: 'list', to: { tab: 'traffic', sub: 'requests' }, count: requests },
        { label: 'Sitemap', icon: 'tree', to: { tab: 'sitemap' }, hint: 'Site → path → endpoint, inferred from traffic' },
        { label: 'Findings', icon: 'flag', to: { tab: 'notebook' }, count: findings },
        { label: 'Notes', icon: 'note', to: { tab: 'notes' }, count: notes },
        { label: 'Page', icon: 'page', to: { tab: 'page' }, hint: 'Overview, observations and storage of the current page' }
      ]
    },
    {
      title: 'Testing',
      items: [
        { label: 'Repeater', icon: 'repeat', to: { tab: 'replay', sub: 'requests' }, count: replays },
        { label: 'Intruder', icon: 'target', to: { tab: 'intruder' }, run: goIntruder, hint: 'Send a request once per payload' },
        { label: 'Authz', icon: 'shield', to: { tab: 'authz' }, count: authzBypasses, hint: 'Live background authorization testing (Auto-Authz)' },
        { label: 'Automate', icon: 'bolt', to: { tab: 'automate' }, hint: 'Chain requests, passing values forward' }
      ]
    },
    {
      title: 'Utilities',
      items: [
        { label: 'Decoder', icon: 'code', to: { tab: 'decoder' } },
        { label: 'Comparer', icon: 'diff', to: { tab: 'replay', sub: 'compare' } },
        { label: 'OAST', icon: 'radio', to: { tab: 'oast' }, count: oastHits, hint: 'BYO callback / webhook monitor' }
      ]
    },
    {
      title: 'Project',
      items: [
        { label: 'Sites', icon: 'server', to: { tab: 'sites' }, count: sites },
        { label: 'Sessions', icon: 'users', run: () => openSettings('identities'), count: sessions.length, hint: 'Browser identities' },
        { label: 'Settings', icon: 'settings', run: () => openSettings('scope'), hint: 'Scope, identities and project' }
      ]
    }
  ]

  return (
    <nav className="sidebar">
      <div className="sb-brand drag">
        <Logo size={20} />
        <span>Tracebit</span>
      </div>
      <ProjectSwitcher />
      <div className="sb-scroll">
        {groups.map((g) => (
          <div className="sb-group" key={g.title}>
            <div className="sb-title">{g.title}</div>
            {g.items.map((item) => {
              const active = isActive(item, workspaceTab, subViews)
              return (
                <button
                  key={item.label}
                  className={`sb-item${active ? ' on' : ''}`}
                  title={item.hint}
                  aria-current={active ? 'page' : undefined}
                  onClick={() => (item.run ? item.run() : item.to && showWorkspace(item.to.tab, item.to.sub as never))}
                >
                  <Icon name={item.icon} size={14} />
                  <span className="label">{item.label}</span>
                  {!!item.count && <span className="count">{compactCount(item.count)}</span>}
                </button>
              )
            })}
          </div>
        ))}
      </div>
    </nav>
  )
}
