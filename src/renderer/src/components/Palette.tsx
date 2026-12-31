import { modalFocus } from '@/lib/modalFocus'
import { useEffect, useMemo, useRef, useState } from 'react'
import { hasScope, isInScope } from '@shared/scope'
import type { NetworkRequest } from '@shared/types'
import { activeTab, useUi } from '@/store'
import { useTraffic } from '@/traffic'
import { useNet } from '@/netStore'
import { newBlankReplay, openReplayAs, replayAsFromRequest, sendToReplay, useReplay, ipcMessage } from '@/replayStore'
import { formatShortcut } from '@/lib/theme'
import { changeProject } from '@/lib/snapshot'
import { isCurrentProject, projectGeneration } from '@/lib/projectGeneration'
import { saveRequest } from '@/lib/evidence'
import { useNotebook } from '@/notebookStore'
import { useNotes } from '@/notesStore'
import { useAuthz } from '@/authzStore'
import { useIntercept } from '@/interceptStore'
import { statusText } from '@/lib/requests'
import { buildEndpoints, type Endpoint } from '@shared/endpoints'
import { endpointLabel } from '@/lib/evidence'
import * as actions from '@/lib/actions'
import { useOverlay } from './Menu'
import { Icon } from './Icon'

interface Command {
  group: string
  label: string
  detail?: string
  hint?: string
  run(): void
}

const MAX_REQUESTS = 8

function commands(): Command[] {
  const ui = useUi.getState()
  const tab = activeTab(ui)
  const identity = ui.sessions.find((s) => s.id === tab?.sessionId)
  const host = actions.currentHost()
  const api = window.wirestoat
  const out: Command[] = [
    { group: 'Go to', label: 'Dashboard', detail: 'Engagement command center & engines', run: () => ui.showWorkspace('dashboard') },
    { group: 'Go to', label: 'User Guide', detail: 'Offline help, tutorial & keyboard shortcuts', hint: 'F1', run: () => ui.openDialog({ kind: 'userGuide' }) },
    { group: 'Go to', label: 'Intercept', detail: 'Pause & tamper live requests/responses', run: () => useIntercept.getState().focusWorkspace() },
    {
      group: 'Proxy',
      label: useIntercept.getState().enabled ? 'Turn Intercept off' : 'Turn Intercept on',
      detail: 'Pause live requests/responses in flight',
      hint: '⌘I',
      run: () => void useIntercept.getState().toggle()
    },
    { group: 'Go to', label: 'HTTP History', detail: 'Captured traffic', run: () => ui.showWorkspace('traffic', 'requests') },
    { group: 'Go to', label: 'Actions', detail: 'Traffic grouped by what you did', run: () => ui.showWorkspace('traffic', 'actions') },
    { group: 'Go to', label: 'Match & Replace', detail: 'Rewrite live & tool traffic', run: () => ui.showWorkspace('rules') },
    { group: 'Go to', label: 'Sitemap', detail: 'Site → path → endpoint', run: () => ui.showWorkspace('sitemap') },
    { group: 'Go to', label: 'Endpoints', detail: 'API map (flat)', run: () => ui.showWorkspace('traffic', 'endpoints') },
    { group: 'Go to', label: 'WebSockets', detail: 'Connections and messages', run: () => ui.showWorkspace('traffic', 'websockets') },
    { group: 'Go to', label: 'JS Recon', detail: 'Endpoints, routes, secrets & source maps', run: () => ui.showWorkspace('traffic', 'jsrecon') },
    { group: 'Go to', label: 'Repeater', detail: 'Edit and resend requests', run: () => ui.showWorkspace('replay', 'requests') },
    { group: 'Go to', label: 'Intruder', detail: 'Parameterized request runner & test lists', run: () => ui.showWorkspace('intruder') },
    { group: 'Go to', label: 'Authz', detail: 'Live Auto-Authz authorization matrix', run: () => ui.showWorkspace('authz') },
    { group: 'Go to', label: 'Automate', detail: 'Multi-step request sequences & macros', run: () => ui.showWorkspace('automate') },
    { group: 'Go to', label: 'OAST', detail: 'BYO callback / webhook inbox', run: () => ui.showWorkspace('oast') },
    { group: 'Go to', label: 'DOM & postMessage', detail: 'Opt-in per-tab DOM & postMessage inspector', run: () => ui.showWorkspace('page', 'dom') },
    { group: 'Go to', label: 'Comparer', detail: 'Diff two responses', run: () => ui.showWorkspace('compare') },
    { group: 'Go to', label: 'Page Inspector', detail: 'Security context of the active browser tab', run: () => ui.showWorkspace('page', 'overview') },
    { group: 'Go to', label: 'Observations', detail: 'Passive checks on captured traffic', run: () => ui.showWorkspace('page', 'observations') },
    { group: 'Go to', label: 'Cookies', detail: 'Page Inspector', run: () => ui.showWorkspace('page', 'cookies') },
    { group: 'Go to', label: 'Local Storage', detail: 'Page Inspector', run: () => ui.showWorkspace('page', 'local') },
    { group: 'Go to', label: 'Session Storage', detail: 'Page Inspector', run: () => ui.showWorkspace('page', 'session') },
    { group: 'Go to', label: 'IndexedDB', detail: 'Page Inspector · Extended storage', run: () => ui.showWorkspace('page', 'indexeddb') },
    { group: 'Go to', label: 'Cache Storage', detail: 'Page Inspector · Extended storage', run: () => ui.showWorkspace('page', 'caches') },
    { group: 'Go to', label: 'Service Workers', detail: 'Page Inspector · Extended storage', run: () => ui.showWorkspace('page', 'sw') },
    { group: 'Go to', label: 'Findings', detail: 'Vulnerability records & report export', run: () => ui.showWorkspace('notebook') },
    { group: 'Go to', label: 'Notes', detail: 'Linked investigation notes', run: () => ui.showWorkspace('notes') },
    { group: 'Go to', label: 'Decoder', detail: 'JWT, Base64, URL, HMAC', run: () => ui.showWorkspace('decoder') },
    { group: 'Go to', label: 'Sites', detail: 'Hosts seen in this project', run: () => ui.showWorkspace('sites') },
    { group: 'Go to', label: 'Embedded Browser', detail: 'Full browser workspace', run: () => ui.showWorkspace('browser') },

    { group: 'Traffic', label: 'Filter traffic', hint: '⌘F', run: actions.focusTrafficFilter },
    {
      group: 'Traffic',
      label: 'Send selected request to Repeater',
      hint: '⇧⌘R',
      run: () => {
        const id = useNet.getState().selectedId
        if (id) void sendToReplay(id)
        else ui.notify('Select a request in Traffic first', 'warning')
      }
    },
    ...(useNet.getState().selectedId
      ? [{ group: 'Traffic', label: 'Replay selected request as…', detail: 'Send it once per identity', run: () => void replayAsFromRequest(useNet.getState().selectedId!) }]
      : []),
    ...(useNet.getState().selectedId
      ? [
          {
            group: 'Traffic',
            label: 'Add selected request to a Finding…',
            run: () => {
              const r = useTraffic.getState().map.get(useNet.getState().selectedId!)
              if (r) saveRequest(r)
            }
          }
        ]
      : []),
    { group: 'Traffic', label: 'Import HAR archive…', detail: 'Load external traffic into this project', run: () => void actions.importHar() },
    { group: 'Traffic', label: 'Export HAR archive…', detail: 'Save project traffic as HAR 1.2 (.har)', run: () => void actions.exportHar() },
    { group: 'Testing', label: useAuthz.getState().config.enabled ? 'Pause Auto-Authz' : 'Enable Auto-Authz', detail: 'Background access-control testing', run: () => void useAuthz.getState().toggle() },
    { group: 'Traffic', label: 'Clear captured requests', run: actions.clearTraffic },
    {
      group: 'Notebook',
      label: 'New finding',
      run: () => void useNotebook.getState().create('Untitled finding').then(() => ui.showWorkspace('notebook'))
    },
    ...(useNotebook.getState().findings.length
      ? [
          {
            group: 'Notebook',
            label: 'Export full engagement report (HTML)…',
            detail: 'Standalone printable HTML with all findings',
            run: () =>
              void window.wirestoat.notebook
                .exportAll({ format: 'html', redact: true, includeClosed: false })
                .then((res) => res && ui.notify(`Exported ${res.count} finding(s) to ${res.path}`, 'success'))
                .catch((e) => ui.notify(ipcMessage(e), 'error'))
          }
        ]
      : []),
    { group: 'Repeater', label: 'New blank Repeater request', run: () => void newBlankReplay() },
    { group: 'Repeater', label: 'Import cURL into Repeater…', run: () => ui.openDialog({ kind: 'importCurl' }) },
    {
      group: 'Repeater',
      label: 'Import OpenAPI / Swagger JSON…',
      detail: 'Create Repeater requests from an OpenAPI spec',
      run: () => {
        const gen = projectGeneration()
        void window.wirestoat.replay
          .importOpenApi()
          .then((res) => {
            if (!res || !isCurrentProject(gen)) return
            for (const r of res.replays) useReplay.getState().add(r)
            ui.showWorkspace('replay', 'requests')
            ui.notify(`Imported ${res.replays.length} OpenAPI operation(s) into Repeater`, 'success')
          })
          .catch((e) => isCurrentProject(gen) && ui.notify(ipcMessage(e), 'error'))
      }
    },
    ...(useReplay.getState().activeId
      ? [{ group: 'Repeater', label: 'Replay As…', detail: 'Current Repeater tab, once per identity', run: () => openReplayAs(useReplay.getState().activeId!) }]
      : []),

    ...(host && tab && (!hasScope(ui.scope) || !isInScope(ui.scope, tab.url))
      ? [{ group: 'Scope', label: `Add ${host} to scope`, run: () => actions.addToScope(host) }]
      : []),
    { group: 'Scope', label: 'Edit scope…', run: () => ui.openSettings('scope') },
    { group: 'Project', label: 'Environment variables…', run: () => ui.openSettings('environment') },
    { group: 'Project', label: 'Rules…', detail: 'Rewrite outgoing requests', run: () => ui.openSettings('rules') },
    { group: 'Project', label: 'Network & Proxy…', detail: 'Upstream proxy, TLS, HTTP/2', run: () => ui.openSettings('network') },
    { group: 'Project', label: 'OAST Settings…', detail: 'BYO callback / webhook monitor', run: () => ui.openSettings('oast') },
    { group: 'Project', label: 'Appearance / Theme…', detail: 'Theme and interface density', run: () => ui.openSettings('appearance') },

    ...ui.sessions
      .filter((s) => s.id !== identity?.id)
      .flatMap((s) => [
        { group: 'Identity', label: `Use ${s.name} in this tab`, run: () => actions.setTabIdentity(s.id) },
        { group: 'Identity', label: `Open this page as ${s.name}`, run: () => actions.openPageAs(s.id) }
      ]),
    { group: 'Identity', label: 'New identity…', run: () => ui.openDialog({ kind: 'newIdentity' }) },
    { group: 'Identity', label: 'Manage identities…', run: () => ui.openSettings('identities') },

    { group: 'Browser', label: 'New tab', hint: '⌘T', run: () => void api.tab.create() },
    { group: 'Browser', label: 'Reload page', hint: '⌘R', run: () => tab && void api.tab.reload(tab.id) },
    { group: 'Browser', label: 'Toggle Page DevTools', hint: '⌥⌘I', run: () => tab && void api.tab.toggleDevTools(tab.id) },
    ...(tab?.captureError
      ? [{ group: 'Browser', label: 'Re-attach tab capture', detail: tab.captureError, run: () => void api.tab.reattachCapture(tab.id) }]
      : []),

    { group: 'Layout', label: ui.sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar', run: ui.toggleSidebar },
    { group: 'Layout', label: ui.browserShown || ui.workspaceTab === 'browser' ? 'Hide embedded browser' : 'Open embedded browser (docked)', hint: '⌘B', run: ui.toggleBrowser },
    { group: 'Layout', label: ui.workspaceTab === 'browser' ? 'Back to workbench tool' : 'Embedded browser (full view)', hint: '⌘\\', run: ui.toggleBrowserOnly },
    { group: 'Layout', label: 'Focus mode (tool only)', hint: '⇧⌘\\', run: ui.toggleFocus },
    { group: 'Layout', label: 'Browser on top', run: () => ui.setLayout({ browserDock: 'top', browserShown: true }) },
    { group: 'Layout', label: 'Browser on the left', run: () => ui.setLayout({ browserDock: 'left', browserShown: true }) },
    { group: 'Layout', label: 'Browser on the right', run: () => ui.setLayout({ browserDock: 'right', browserShown: true }) },
    { group: 'Layout', label: ui.browserDetached ? 'Re-dock browser window' : 'Pop out browser into its own window', run: ui.toggleBrowserDetached },

    ...ui.projects
      .filter((p) => p.id !== ui.project?.id)
      .map((p) => ({
        group: 'Project',
        label: `Switch to ${p.name}`,
        run: () => void changeProject(`Opening ${p.name}…`, () => api.project.open(p.id), (s) => `Opened ${s.project.name}`)
      })),
    { group: 'Project', label: 'New project…', hint: '⇧⌘N', run: () => ui.openDialog({ kind: 'newProject' }) },
    { group: 'Project', label: 'Project settings…', run: () => ui.openSettings('project') }
  ]
  return out
}

/** Every word of the query must appear somewhere in the text. */
function matches(query: string, text: string): boolean {
  const t = text.toLowerCase()
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((w) => t.includes(w))
}

/** Most recent matches, in-scope hosts first (when a scope is set). */
function searchRequests(query: string): Command[] {
  const q = query.trim().toLowerCase()
  if (q.length < 2) return []
  const { scope } = useUi.getState()
  const scoped = hasScope(scope)
  const { map, order } = useTraffic.getState()
  const inScope: NetworkRequest[] = []
  const rest: NetworkRequest[] = []
  for (let i = order.length - 1; i >= 0 && inScope.length < MAX_REQUESTS; i--) {
    const r = map.get(order[i])
    if (!r || !`${r.method} ${r.url}`.toLowerCase().includes(q)) continue
    if (!scoped || isInScope(scope, r.url)) inScope.push(r)
    else if (rest.length < MAX_REQUESTS) rest.push(r)
  }
  return [...inScope, ...rest].slice(0, MAX_REQUESTS).map((r) => ({
    group: 'Captured requests',
    label: `${r.method} ${r.path}`,
    detail: `${r.host} · ${statusText(r)}`,
    run: () => actions.revealRequest(r)
  }))
}

function searchFindings(query: string): Command[] {
  if (!query.trim()) return []
  return useNotebook
    .getState()
    .findings.filter((f) => matches(query, `${f.title} ${f.tags.join(' ')} ${f.notes}`))
    .slice(0, 5)
    .map((f) => ({
      group: 'Findings',
      label: f.title,
      detail: `${f.status} · ${f.evidence.length} evidence`,
      run: () => {
        useNotebook.getState().select(f.id)
        useUi.getState().showWorkspace('notebook')
      }
    }))
}

function searchEndpoints(query: string, endpoints: Endpoint[]): Command[] {
  const q = query.trim()
  if (q.length < 2) return []
  return endpoints
    .filter((e) => matches(q, `${e.method} ${e.host}${e.template} ${e.operation ?? ''}`))
    .slice(0, 6)
    .map((e) => ({
      group: 'Endpoints',
      label: endpointLabel(e),
      detail: `${e.host} · ${e.count} request${e.count === 1 ? '' : 's'}`,
      run: () => {
        const ui = useUi.getState()
        if (ui.siteFilter && ui.siteFilter !== e.host) ui.setSiteFilter(null)
        useNet.getState().selectEndpoint(e.key)
        ui.showWorkspace('sitemap')
      }
    }))
}

function searchNotes(query: string): Command[] {
  if (!query.trim()) return []
  return useNotes
    .getState()
    .notes.filter((n) => matches(query, `${n.title} ${n.body}`))
    .slice(0, 5)
    .map((n) => ({
      group: 'Notes',
      label: n.title || 'Untitled note',
      detail: `${n.links.length} linked`,
      run: () => {
        useNotes.getState().select(n.id)
        useUi.getState().showWorkspace('notes')
      }
    }))
}

function searchReplays(query: string): Command[] {
  if (!query.trim()) return []
  return useReplay
    .getState()
    .items.filter((i) => matches(query, `${i.replay.name} ${i.draft.method} ${i.draft.url}`))
    .slice(0, 5)
    .map((i) => ({
      group: 'Repeater requests',
      label: i.replay.name,
      detail: `${i.draft.method} ${i.draft.url}`,
      run: () => {
        useReplay.getState().setActive(i.replay.id)
        useUi.getState().showWorkspace('replay', 'requests')
      }
    }))
}

export function Palette() {
  const open = useUi((s) => s.paletteOpen)
  return open ? <PaletteDialog /> : null
}

function PaletteDialog() {
  const setOpen = useUi((s) => s.setPaletteOpen)
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const list = useRef<HTMLDivElement>(null)
  useOverlay(true)

  const [bodyHits, setBodyHits] = useState<Command[]>([])

  // Request/response bodies and headers live in the main process; search them after typing pauses.
  useEffect(() => {
    setBodyHits([])
    if (query.trim().length < 2) return
    let live = true
    const gen = projectGeneration()
    const t = setTimeout(
      () =>
        void window.wirestoat.traffic
          .searchBodies(query, 50)
          .then((hits) => {
            if (!live || !isCurrentProject(gen)) return
            const { map } = useTraffic.getState()
            setBodyHits(
              hits.flatMap((h) => {
                const r = map.get(h.requestId)
                if (!r) return []
                return [
                  {
                    group: 'In request/response bodies & headers',
                    label: `${r.method} ${r.path}`,
                    detail: h.snippet,
                    run: () => {
                      actions.revealRequest(r)
                      useNet.getState().setInspectorTab(h.where === 'request' ? 'request' : h.where === 'header' ? 'headers' : 'response')
                    }
                  }
                ]
              })
            )
          })
          .catch(() => {
            if (live) setBodyHits([])
          }),
      250
    )
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [query])

  const allEndpoints = useMemo(() => buildEndpoints([...useTraffic.getState().map.values()]), [])

  const results = useMemo(() => {
    const cmds = commands().filter((c) => !query.trim() || matches(query, `${c.group} ${c.label} ${c.detail ?? ''}`))
    return [...cmds, ...searchFindings(query), ...searchNotes(query), ...searchEndpoints(query, allEndpoints), ...searchReplays(query), ...searchRequests(query), ...bodyHits]
  }, [query, bodyHits, allEndpoints])

  useEffect(() => setIndex(0), [query])
  useEffect(() => {
    setIndex((i) => (results.length ? Math.max(0, Math.min(results.length - 1, i)) : 0))
  }, [results.length])
  useEffect(() => {
    list.current?.querySelector('.pal-item.on')?.scrollIntoView({ block: 'nearest' })
  }, [index])

  const close = () => setOpen(false)
  const run = (c: Command | undefined) => {
    if (!c) return
    close()
    c.run()
  }

  let lastGroup = ''
  return (
    <div className="overlay-backdrop dim top" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div
        className="palette"
        ref={modalFocus}
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation()
            close()
          }
        }}
      >
        <div className="pal-input">
          <Icon name="search" size={14} />
          <input
            data-initial-focus
            value={query}
            spellCheck={false}
            aria-label="Search commands and content"
            placeholder="Search captured URLs, views and commands…"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault()
                e.stopPropagation()
                close()
              } else if (e.key === 'ArrowDown') (e.preventDefault(), setIndex((i) => (results.length ? Math.min(results.length - 1, Math.max(0, i + 1)) : 0)))
              else if (e.key === 'ArrowUp') (e.preventDefault(), setIndex((i) => Math.max(0, i - 1)))
              else if (e.key === 'Enter') (e.preventDefault(), run(results[index]))
            }}
          />
        </div>
        <div className="pal-list" ref={list}>
          {results.length === 0 && <div className="muted pad">No matches. URLs of captured requests and response bodies still cached in memory are searched.</div>}
          {results.map((c, i) => {
            const heading = c.group !== lastGroup ? c.group : null
            lastGroup = c.group
            return (
              <div key={`${c.group}:${c.label}:${i}`}>
                {heading && <div className="pal-group">{heading}</div>}
                <button className={`pal-item${i === index ? ' on' : ''}`} onMouseMove={() => i !== index && setIndex(i)} onClick={() => run(c)}>
                  <span className="pal-label">{c.label}</span>
                  {c.detail && <span className="pal-detail">{c.detail}</span>}
                  {c.hint && <span className="kbd">{formatShortcut(c.hint)}</span>}
                </button>
              </div>
            )
          })}
        </div>
        <div className="pal-foot muted small">
          <span><span className="kbd">↑↓</span> move</span>
          <span><span className="kbd">↵</span> run</span>
          <span><span className="kbd">esc</span> close</span>
        </div>
      </div>
    </div>
  )
}
