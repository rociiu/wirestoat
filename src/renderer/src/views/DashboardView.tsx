import { WrappingInput } from '@/components/WrappingInput'
import { useMemo, useState } from 'react'
import { buildEndpoints, isApiRequest } from '@shared/endpoints'
import { formatAge } from '@shared/format'
import { activeRuleCount } from '@/rulesStore'
import { hasScope } from '@shared/scope'
import { buildSites } from '@shared/sites'
import { authzBypassCount, useAuthz } from '@/authzStore'
import { useIntercept } from '@/interceptStore'
import { useNotebook } from '@/notebookStore'
import { useNotes } from '@/notesStore'
import { useOast } from '@/oastStore'
import { useProxy } from '@/proxyStore'
import { ipcMessage, newBlankReplay, sendToReplay, useReplay } from '@/replayStore'
import { isCurrentProject, projectGeneration } from '@/lib/projectGeneration'
import { useRules } from '@/rulesStore'
import { useSequences } from '@/sequenceStore'
import { useSites } from '@/sitesStore'
import { activeTab, useUi } from '@/store'
import { useTraffic } from '@/traffic'
import { Icon } from '@/components/Icon'
import { useMenu, type MenuItem } from '@/components/Menu'
import { compactCount } from '@/components/Sidebar'
import * as actions from '@/lib/actions'
import { methodClass, statusText } from '@/lib/requests'
import { formatShortcut } from '@/lib/theme'
import { useObservations } from './page/useObservations'

const SEVERITY_ORDER = ['Critical', 'High', 'Medium', 'Low', 'Informational'] as const

/** Central security workbench command center (Burp Dashboard + Caido Workspace Overview). */
export function DashboardView() {
  const {
    project,
    scope,
    sessions,
    tabs,
    browserShown,
    browserDetached,
    openBrowser,
    toggleBrowser,
    toggleBrowserDetached,
    showWorkspace,
    openSettings,
    openDialog,
    setSiteFilter,
    notify
  } = useUi()
  const tab = useUi(activeTab)
  const version = useTraffic((s) => s.version)
  const siteStatus = useSites((s) => s.status)
  const intercept = useIntercept()
  const proxy = useProxy()
  const rules = useRules((s) => s.rules)
  const authz = useAuthz()
  const oast = useOast()
  const replays = useReplay((s) => s.items)
  const addReplay = useReplay((s) => s.add)
  const sequences = useSequences((s) => s.sequences)
  const findings = useNotebook((s) => s.findings)
  const notes = useNotes((s) => s.notes)
  const observations = useObservations()
  const importMenu = useMenu()
  const [quickUrl, setQuickUrl] = useState('')

  const stats = useMemo(() => {
    const all = [...useTraffic.getState().map.values()]
    const sites = buildSites(all, scope, siteStatus)
    const endpoints = buildEndpoints(all)
    const apiReqs = all.filter(isApiRequest)
    const recentApi = [...(apiReqs.length ? apiReqs : all)].slice(-6).reverse()
    const newSites = sites.filter((s) => s.status === 'new').length
    const inScopeSites = sites.filter((s) => s.scope === 'in' || s.scope === 'partial').length
    const gqlCount = endpoints.filter((e) => e.kind === 'graphql').length
    const wsCount = endpoints.filter((e) => e.kind === 'websocket').length
    return {
      total: all.length,
      apiCount: apiReqs.length,
      sites,
      newSites,
      inScopeSites,
      endpoints: endpoints.length,
      gqlCount,
      wsCount,
      recentApi
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version, scope, siteStatus])

  const ruleCount = activeRuleCount(rules)
  const liveRuleCount = rules.filter((r) => r.enabled && r.live).length
  const bypasses = authzBypassCount(authz.entries)
  const noticeObs = (observations ?? []).filter((o) => o.level === 'notice').length
  const scoped = hasScope(scope)
  const activeIdentity = sessions.find((s) => s.id === tab?.sessionId) ?? sessions[0]

  const severityCounts = useMemo(() => {
    const counts: Record<string, number> = {}
    for (const f of findings) {
      const sev = f.severity || 'Medium'
      counts[sev] = (counts[sev] ?? 0) + 1
    }
    return SEVERITY_ORDER.filter((s) => counts[s] > 0).map((s) => ({ sev: s, n: counts[s] }))
  }, [findings])

  const importOpenApi = () => {
    const gen = projectGeneration()
    void window.wirestoat.replay
      .importOpenApi()
      .then((res) => {
        if (!res || !isCurrentProject(gen)) return
        for (const r of res.replays) addReplay(r)
        showWorkspace('replay', 'requests')
        notify(`Imported ${res.replays.length} OpenAPI operation(s) into Repeater`, 'success')
      })
      .catch((e) => isCurrentProject(gen) && notify(ipcMessage(e), 'error'))
  }

  const importItems: MenuItem[] = [
    { label: 'Import HAR Archive…', hint: 'Traffic', onClick: () => void actions.importHar() },
    { label: 'Import cURL into Repeater…', onClick: () => openDialog({ kind: 'importCurl' }) },
    { label: 'Import OpenAPI / Swagger JSON…', onClick: importOpenApi },
    { separator: true },
    { label: 'New Blank Repeater Request', onClick: () => void newBlankReplay() }
  ]

  const launchUrl = (e: React.FormEvent) => {
    e.preventDefault()
    const target = quickUrl.trim()
    if (target) {
      openBrowser(browserDetached ? 'detach' : 'dock', target)
      setQuickUrl('')
    } else {
      openBrowser('dock')
    }
  }

  const browserStateLabel = browserDetached
    ? 'Separate window'
    : browserShown
      ? 'Docked'
      : 'Background'

  return (
    <div className="dash-view">
      <div className="dash-scroll">
        {/* ---- Hero / Engagement Header ---- */}
        <header className="dash-hero">
          <div className="dash-hero-info">
            <div className="dash-eyebrow">
              <span>Security Engagement</span>
              <span className="dash-sep">·</span>
              <button className={`dash-inline-pill${scoped ? ' ok' : ' warn'}`} onClick={() => openSettings('scope')}>
                <span className={`dot${scoped ? ' live' : ' hold'}`} />
                {scoped ? `${scope.filter((r) => r.enabled).length} scope rule${scope.filter((r) => r.enabled).length === 1 ? '' : 's'}` : 'No scope set'}
              </button>
              {activeIdentity && (
                <button className="dash-inline-pill" onClick={() => openSettings('identities')}>
                  <span className="dot" style={{ background: activeIdentity.color }} />
                  <span aria-description={activeIdentity.name}>{activeIdentity.name}</span>
                </button>
              )}
            </div>
            <h1 aria-description={project?.name}>{project?.name || 'Wirestoat Workbench'}</h1>
          </div>

          <div className="dash-hero-actions">
            <div className="dash-btn-split">
              <button
                className="btn primary"
                onClick={() => openBrowser('dock')}
                title="Open the embedded Chromium browser beside your tools (⌘B)"
              >
                <Icon name="browser" size={13} />
                {browserShown ? 'Browser Docked' : 'Open Browser'}
              </button>
              <button
                className="btn primary dash-split-end"
                onClick={() => openBrowser('detach')}
                title="Launch the embedded browser in its own OS window"
                aria-label="Open browser in separate window"
              >
                <Icon name="popout" size={12} />
              </button>
            </div>

            <button
              className={`btn${intercept.enabled ? ' dash-btn-warn' : ''}`}
              onClick={() => void intercept.toggle()}
              title="Toggle live HTTP request/response interception (⌘I)"
            >
              <Icon name="intercept" size={13} />
              {intercept.enabled ? `Intercept ON${intercept.queue.length ? ` (${intercept.queue.length})` : ''}` : 'Intercept'}
            </button>

            <button
              className={`btn${proxy.running ? ' dash-btn-ok' : ''}`}
              onClick={() =>
                void proxy.setConfig({
                  enabled: !proxy.running,
                  host: proxy.host || '127.0.0.1',
                  port: proxy.port || 8080,
                  mitmTls: proxy.mitmTls
                })
              }
              title="Start or stop the local HTTP/HTTPS proxy listener for curl, mobile apps, or external browsers"
            >
              <Icon name="server" size={13} />
              {proxy.running ? `Proxy :${proxy.port}` : 'Start Proxy'}
            </button>

            <button className="btn" onClick={(e) => importMenu.openBelow(e.currentTarget)}>
              <Icon name="import" size={13} />
              Import
              <Icon name="chevron" size={11} />
            </button>
            {importMenu.node(importItems)}
          </div>
        </header>

        {/* ---- Live Engines & Integrated Features ---- */}
        <section className="dash-section">
          <div className="dash-sec-head">
            <h2>Workbench Engines</h2>
            <span className="muted small">Capture traffic via the built-in browser, local HTTP/HTTPS proxy, or file imports</span>
          </div>
          <div className="dash-engines">
            {/* Embedded Browser Feature Card */}
            <div className="dash-engine-card featured">
              <div className="de-head">
                <span className="de-icon accent">
                  <Icon name="browser" size={15} />
                </span>
                <div className="de-title-wrap">
                  <div className="de-title">Embedded Browser</div>
                  <div className="de-sub">
                    {tabs.length} tab{tabs.length === 1 ? '' : 's'} · {browserStateLabel}
                  </div>
                </div>
                <span className={`dash-badge${browserShown || browserDetached ? ' live' : ''}`}>
                  {browserDetached ? 'Window' : browserShown ? 'Docked' : 'Standby'}
                </span>
              </div>
              <form className="de-url-form" onSubmit={launchUrl}>
                <WrappingInput
                  className="input sm mono grow"
                  value={quickUrl}
                  onChange={(text) => setQuickUrl(text)}
                  placeholder={tab && tab.url !== 'about:blank' ? tab.url : 'https://example.com'}
                  spellCheck={false}
                  aria-label="Open URL in embedded browser"
                />
                <button className="btn sm" type="submit">Go</button>
              </form>
              <div className="de-actions">
                <button className="btn xs" onClick={toggleBrowser}>
                  {browserShown ? 'Hide' : 'Dock'}
                </button>
                <button className="btn xs" onClick={() => openBrowser('tab')}>
                  Full
                </button>
                <button className="btn xs" onClick={toggleBrowserDetached}>
                  {browserDetached ? 'Re-dock' : 'Pop Out'}
                </button>
                <button className="btn xs ghost" onClick={() => showWorkspace('page', 'overview')}>
                  Inspect
                </button>
              </div>
            </div>

            {/* Capture & Local Proxy Card */}
            <div className="dash-engine-card">
              <div className="de-head">
                <span className="de-icon ok">
                  <Icon name="list" size={15} />
                </span>
                <div className="de-title-wrap">
                  <div className="de-title">Capture &amp; Local Proxy</div>
                  <div className="de-sub">
                    CDP live · {proxy.running ? `Proxy ${proxy.host}:${proxy.port}` : 'External proxy off'}
                  </div>
                </div>
                <span className="dash-badge live">{compactCount(stats.total)} req</span>
              </div>
              <p className="de-desc">
                Zero-config Chromium capture plus an optional local proxy for <code>curl</code>, scripts, or mobile devices.
                {ruleCount > 0 ? ` ${ruleCount} Match & Replace rule${ruleCount === 1 ? '' : 's'} active (${liveRuleCount} live).` : ''}
              </p>
              <div className="de-actions">
                <button className="btn xs" onClick={() => showWorkspace('traffic', 'requests')}>
                  History
                </button>
                <button className="btn xs" onClick={() => showWorkspace('rules')}>
                  Rules{ruleCount ? ` (${ruleCount})` : ''}
                </button>
                <button className="btn xs ghost" onClick={() => openSettings('network')}>
                  Proxy &amp; CA
                </button>
              </div>
            </div>

            {/* Intercept & Auto-Authz Card */}
            <div className="dash-engine-card">
              <div className="de-head">
                <span className={`de-icon${intercept.enabled || bypasses > 0 ? ' warn' : ''}`}>
                  <Icon name="shield" size={15} />
                </span>
                <div className="de-title-wrap">
                  <div className="de-title">Intercept &amp; Auto-Authz</div>
                  <div className="de-sub">
                    {intercept.enabled ? `Holding ${intercept.stage} (${intercept.queue.length})` : 'Intercept off'} ·{' '}
                    {authz.config.enabled ? 'Auto-Authz live' : 'Auto-Authz paused'}
                  </div>
                </div>
                {bypasses > 0 && <span className="dash-badge err">{bypasses} bypass</span>}
              </div>
              <p className="de-desc">
                Hold and tamper live traffic in flight, or automatically replay in-scope API calls across multiple identities to detect IDORs.
              </p>
              <div className="de-actions">
                <button className="btn xs" onClick={() => showWorkspace('intercept')}>
                  Intercept
                </button>
                <button className="btn xs" onClick={() => showWorkspace('authz')}>
                  Auto-Authz{authz.entries.length ? ` (${authz.entries.length})` : ''}
                </button>
                <button className="btn xs ghost" onClick={() => showWorkspace('oast')}>
                  OAST{oast.callbacks.length ? ` (${oast.callbacks.length})` : ''}
                </button>
              </div>
            </div>

            {/* Scope & Identities Card */}
            <div className="dash-engine-card">
              <div className="de-head">
                <span className="de-icon">
                  <Icon name="users" size={15} />
                </span>
                <div className="de-title-wrap">
                  <div className="de-title">Identities &amp; Scope</div>
                  <div className="de-sub">
                    {sessions.length} isolated profile{sessions.length === 1 ? '' : 's'} · {scoped ? `${stats.inScopeSites} in-scope site${stats.inScopeSites === 1 ? '' : 's'}` : 'Unscoped'}
                  </div>
                </div>
              </div>
              <div className="de-identities">
                {sessions.slice(0, 5).map((s) => (
                  <button
                    key={s.id}
                    className="de-id-pill"
                    onClick={() => {
                      actions.openPageAs(s.id)
                      if (!browserDetached) openBrowser('dock')
                    }}
                    aria-description={`Open a new browser tab as ${s.name}`}
                  >
                    <span className="dot" style={{ background: s.color }} />
                    {s.name}
                  </button>
                ))}
                <button className="de-id-pill add" onClick={() => openDialog({ kind: 'newIdentity' })}>
                  <Icon name="plus" size={10} /> New
                </button>
              </div>
              <div className="de-actions">
                <button className="btn xs" onClick={() => openSettings('scope')}>
                  Scope
                </button>
                <button className="btn xs" onClick={() => openSettings('identities')}>
                  Identities
                </button>
                <button className="btn xs ghost" onClick={() => openSettings('environment')}>
                  Env Vars
                </button>
              </div>
            </div>
          </div>
        </section>

        {/* ---- Engagement Telemetry Metrics ---- */}
        <section className="dash-section">
          <div className="dash-metrics">
            <button className="dash-metric" onClick={() => showWorkspace('traffic', 'requests')}>
              <span className="dm-label">HTTP History</span>
              <span className="dm-val mono">{compactCount(stats.total)}</span>
              <span className="dm-sub">{compactCount(stats.apiCount)} API calls</span>
            </button>
            <button className="dash-metric" onClick={() => showWorkspace('sites')}>
              <span className="dm-label">Target Sites</span>
              <span className="dm-val mono">{stats.sites.length}</span>
              <span className={`dm-sub${stats.newSites ? ' accent' : ''}`}>
                {stats.newSites ? `${stats.newSites} untriaged` : `${stats.inScopeSites} in scope`}
              </span>
            </button>
            <button className="dash-metric" onClick={() => showWorkspace('sitemap')}>
              <span className="dm-label">Endpoints</span>
              <span className="dm-val mono">{stats.endpoints}</span>
              <span className="dm-sub">
                {stats.gqlCount ? `${stats.gqlCount} GraphQL · ` : ''}
                {stats.wsCount ? `${stats.wsCount} WS` : 'Sitemap tree'}
              </span>
            </button>
            <button className={`dash-metric${bypasses > 0 ? ' err' : ''}`} onClick={() => showWorkspace('authz')}>
              <span className="dm-label">Authz Bypasses</span>
              <span className="dm-val mono">{bypasses}</span>
              <span className="dm-sub">{authz.entries.length} endpoints tested</span>
            </button>
            <button className={`dash-metric${noticeObs > 0 ? ' warn' : ''}`} onClick={() => showWorkspace('page', 'observations')}>
              <span className="dm-label">Passive Leads</span>
              <span className="dm-val mono">{observations ? noticeObs : '—'}</span>
              <span className="dm-sub">{observations ? `${observations.length} total signals` : 'Scanning…'}</span>
            </button>
            <button className="dash-metric" onClick={() => showWorkspace('notebook')}>
              <span className="dm-label">Findings</span>
              <span className="dm-val mono">{findings.length}</span>
              <span className="dm-sub">
                {severityCounts.length ? severityCounts.slice(0, 2).map((x) => `${x.n} ${x.sev}`).join(' · ') : 'No findings yet'}
              </span>
            </button>
            <button className="dash-metric" onClick={() => showWorkspace('replay', 'requests')}>
              <span className="dm-label">Repeater</span>
              <span className="dm-val mono">{replays.length}</span>
              <span className="dm-sub">{sequences.length} automate macro{sequences.length === 1 ? '' : 's'}</span>
            </button>
            <button className="dash-metric" onClick={() => showWorkspace('notes')}>
              <span className="dm-label">Notes</span>
              <span className="dm-val mono">{notes.length}</span>
              <span className="dm-sub">Linked workspace notes</span>
            </button>
          </div>
        </section>

        {/* ---- Two-Column Live Workspace ---- */}
        <section className="dash-columns">
          {/* Left: Target Sites or Quick-Start Guide */}
          <div className="dash-panel">
            <div className="dp-head">
              <h3>{stats.sites.length ? 'Target Attack Surface' : 'Quick-Start Workflow'}</h3>
              <span className="grow" />
              {stats.sites.length > 0 && (
                <>
                  <button className="btn xs ghost" onClick={() => showWorkspace('sitemap')}>Sitemap</button>
                  <button className="btn xs ghost" onClick={() => showWorkspace('sites')}>All Sites →</button>
                </>
              )}
            </div>

            {stats.sites.length === 0 ? (
              <div className="dash-guide">
                <div className="dg-step">
                  <span className="dg-num">1</span>
                  <div className="dg-body">
                    <div className="dg-title">Define authorized scope</div>
                    <p>Keep Intercept, Auto-Authz, and Traffic focused on target hosts, paths, or regex rules.</p>
                  </div>
                  <button className="btn sm" onClick={() => openSettings('scope')}>Set Scope</button>
                </div>
                <div className="dg-step">
                  <span className="dg-num">2</span>
                  <div className="dg-body">
                    <div className="dg-title">Feed traffic into the workbench</div>
                    <p>
                      Open the <b>Embedded Browser</b> (zero CA setup), enable the <b>Local Proxy</b> for <code>curl</code>/mobile, or import HAR / OpenAPI specs.
                    </p>
                  </div>
                  <button className="btn sm primary" onClick={() => openBrowser('dock')}>Open Browser</button>
                </div>
                <div className="dg-step">
                  <span className="dg-num">3</span>
                  <div className="dg-body">
                    <div className="dg-title">Intercept, replay &amp; document</div>
                    <p>
                      Tamper live traffic in <b>Intercept</b>, iterate in <b>Repeater</b>, fuzz with <b>Intruder</b>, check IDORs in <b>Auto-Authz</b>, and export redacted <b>Findings</b>.
                    </p>
                  </div>
                  <button className="btn sm" onClick={() => void newBlankReplay()}>Open Repeater</button>
                </div>
              </div>
            ) : (
              <div className="dp-list">
                {stats.sites.slice(0, 8).map((s) => (
                  <div key={s.host} className="dp-row">
                    <span className={`scope-pill ${s.scope}`} title={`Scope: ${s.scope}`}>
                      <span className="dot" />
                    </span>
                    <button
                      className="dp-row-main mono"
                      onClick={() => {
                        setSiteFilter(s.host)
                        showWorkspace('traffic', 'requests')
                      }}
                      aria-description={`Filter traffic to ${s.host}`}
                    >
                      {s.host}
                    </button>
                    {s.status === 'new' && <span className="site-status new">New</span>}
                    <span className="muted small mono">{compactCount(s.requests)} req · {s.endpoints} ep</span>
                    <button
                      className="btn xs ghost"
                      onClick={() => openBrowser('dock', `${s.scheme}://${s.host}`)}
                      aria-description={`Open ${s.scheme}://${s.host} in the Embedded Browser`}
                    >
                      Browse
                    </button>
                    <button
                      className="btn xs ghost"
                      onClick={() => {
                        setSiteFilter(s.host)
                        showWorkspace('sitemap')
                      }}
                    >
                      Map
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Right: Recent Activity + Workbench Shortcuts */}
          <div className="dash-panel">
            <div className="dp-head">
              <h3>Recent Activity</h3>
              <span className="grow" />
              {findings.length > 0 && (
                <button className="btn xs ghost" onClick={() => showWorkspace('notebook')}>Findings →</button>
              )}
              {stats.recentApi.length > 0 && (
                <button className="btn xs ghost" onClick={() => showWorkspace('traffic', 'requests')}>History →</button>
              )}
            </div>

            {findings.length === 0 && stats.recentApi.length === 0 && replays.length === 0 ? (
              <div className="dash-empty-activity">
                <p className="muted">No captured requests, Repeater tabs, or findings in this project yet.</p>
                <div className="dash-quick-tools">
                  <button className="btn sm" onClick={() => showWorkspace('decoder')}>
                    <Icon name="code" size={12} /> Decoder &amp; JWT
                  </button>
                  <button className="btn sm" onClick={() => openDialog({ kind: 'importCurl' })}>
                    <Icon name="repeat" size={12} /> Import cURL
                  </button>
                  <button className="btn sm" onClick={importOpenApi}>
                    <Icon name="import" size={12} /> Import OpenAPI
                  </button>
                </div>
              </div>
            ) : (
              <div className="dp-list">
                {findings.slice(0, 3).map((f) => (
                  <div key={f.id} className="dp-row">
                    <span className={`sev-pill sev-${(f.severity || 'Medium').toLowerCase()}`}>{f.severity || 'Medium'}</span>
                    <button
                      className="dp-row-main"
                      onClick={() => {
                        useNotebook.getState().select(f.id)
                        showWorkspace('notebook')
                      }}
                    >
                      {f.title}
                    </button>
                    <span className="muted small">{f.evidence.length} evidence · {formatAge(f.updatedAt)}</span>
                  </div>
                ))}
                {stats.recentApi.map((r) => (
                  <div key={r.id} className="dp-row">
                    <span className={`c-method ${methodClass(r.method)}`} style={{ width: 44, flex: 'none' }}>
                      {r.method}
                    </span>
                    <button className="dp-row-main mono" onClick={() => actions.revealRequest(r)} aria-description={r.url}>
                      <span className="muted">{r.host}</span>
                      {r.path}
                    </button>
                    <span className="mono small muted">{statusText(r)}</span>
                    <button className="btn xs ghost" onClick={() => void sendToReplay(r.id)} title="Send to Repeater">
                      Replay
                    </button>
                  </div>
                ))}
                {replays.slice(0, 4).map((it) => (
                  <div key={it.replay.id} className="dp-row">
                    <span className={`c-method ${methodClass(it.draft.method)}`} style={{ width: 44, flex: 'none' }}>
                      {it.draft.method}
                    </span>
                    <button
                      className="dp-row-main"
                      onClick={() => {
                        useReplay.getState().setActive(it.replay.id)
                        showWorkspace('replay', 'requests')
                      }}
                      aria-description={it.draft.url}
                    >
                      {it.replay.name}
                    </button>
                    <span className="muted small">Repeater · {it.attempts.length} sent</span>
                  </div>
                ))}
              </div>
            )}

            <div className="dash-shortcuts">
              <span><kbd>{formatShortcut('⌘K')}</kbd> Command palette</span>
              <span><kbd>{formatShortcut('⌘B')}</kbd> Toggle browser</span>
              <span><kbd>{formatShortcut('⌘I')}</kbd> Toggle intercept</span>
              <span><kbd>{formatShortcut('⌘F')}</kbd> Filter history</span>
              <span><kbd>{formatShortcut('⇧⌘R')}</kbd> Send to Repeater</span>
            </div>
          </div>
        </section>
      </div>
    </div>
  )
}
