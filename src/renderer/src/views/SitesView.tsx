import { useMemo, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { buildSites, type Site } from '@shared/sites'
import { useUi } from '@/store'
import { useTraffic } from '@/traffic'
import { useSites } from '@/sitesStore'
import { Menu, type MenuItem } from '@/components/Menu'
import { clickableRowProps } from '@/lib/a11y'
import { addSiteToNote } from '@/lib/noteLinks'
import { formatAge } from '@shared/format'

const SCOPE_LABEL: Record<Site['scope'], string> = { in: 'In scope', partial: 'Partly', out: 'Out', none: '—' }
const STATUS_LABEL: Record<Site['status'], string> = { new: 'New', known: 'Known', ignored: 'Ignored' }

/**
 * Project → Sites: every host the project's traffic reached. A site is not scope — a known site
 * can be fully, partly or not at all in scope. Newly seen hosts are "discovered" until triaged
 * (kept as known, or ignored). Ignored sites are hidden unless shown.
 */
export function SitesView() {
  const version = useTraffic((s) => s.version)
  const { scope, siteFilter, setSiteFilter, showWorkspace, openSettings } = useUi(
    useShallow((s) => ({
      scope: s.scope,
      siteFilter: s.siteFilter,
      setSiteFilter: s.setSiteFilter,
      showWorkspace: s.showWorkspace,
      openSettings: s.openSettings
    }))
  )
  const status = useSites((s) => s.status)
  const triage = useSites((s) => s.triage)
  const [menu, setMenu] = useState<{ site: Site; x: number; y: number } | null>(null)
  const [showIgnored, setShowIgnored] = useState(false)
  const sites = useMemo(
    () => buildSites([...useTraffic.getState().map.values()], scope, status),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [version, scope, status]
  )

  const discovered = sites.filter((s) => s.status === 'new')
  const ignoredCount = sites.filter((s) => s.status === 'ignored').length
  const shown = sites.filter((s) => s.status !== 'ignored' || showIgnored)

  const open = (s: Site, sub: 'requests' | 'endpoints') => {
    setSiteFilter(s.host)
    showWorkspace('traffic', sub)
  }
  const items = (s: Site): MenuItem[] => [
    { label: 'View Traffic', onClick: () => open(s, 'requests') },
    { label: 'View Endpoints', onClick: () => open(s, 'endpoints') },
    { separator: true },
    { label: 'Add', disabled: s.status === 'known', onClick: () => void triage(s.host, 'known') },
    { label: 'Add + In scope', disabled: s.status === 'known' && s.scope === 'in', onClick: () => void triage(s.host, 'known', true) },
    { label: 'Ignore', disabled: s.status === 'ignored', onClick: () => void triage(s.host, 'ignored') },
    ...(s.status !== 'new' ? [{ label: 'Reset triage', onClick: () => void triage(s.host, 'new') } as MenuItem] : []),
    { separator: true },
    { label: 'Edit Scope…', onClick: () => openSettings('scope') },
    { separator: true },
    { label: 'Add to Note…', onClick: () => addSiteToNote(s.host) }
  ]

  return (
    <div className="sites-view">
      <div className="view-head">
        <h2>Sites</h2>
        <span className="muted">Hosts seen in this project's traffic. Scope is set separately.</span>
        <span className="grow" />
        {ignoredCount > 0 && (
          <label className="check-sm" title="Show sites you have ignored">
            <input type="checkbox" checked={showIgnored} onChange={(e) => setShowIgnored(e.target.checked)} />
            Ignored ({ignoredCount})
          </label>
        )}
        <button className="btn sm" onClick={() => openSettings('scope')}>
          Edit Scope…
        </button>
      </div>

      {discovered.length > 0 && (
        <div className="discover-bar">
          <span className="discover-title">
            {discovered.length} new site{discovered.length === 1 ? '' : 's'} discovered
          </span>
          <span className="muted small">Triage to keep your sites list focused.</span>
        </div>
      )}

      {shown.length === 0 ? (
        <div className="empty">No sites yet. Browse a target and every host it talks to appears here.</div>
      ) : (
        <div className="table-wrap">
          <table className="data-table clickable-rows">
            <thead>
              <tr>
                <th>Site</th>
                <th>Status</th>
                <th>Scope</th>
                <th className="num">Requests</th>
                <th className="num">Endpoints</th>
                <th className="num">Last seen</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {shown.map((s) => (
                <tr
                  key={s.host}
                  className={`${s.host === siteFilter ? 'selected ' : ''}${s.status === 'ignored' ? 'row-dim' : ''}`}
                  onDoubleClick={() => open(s, 'requests')}
                  onClick={() => setSiteFilter(s.host === siteFilter ? null : s.host)}
                  {...clickableRowProps(() => setSiteFilter(s.host === siteFilter ? null : s.host))}
                  onContextMenu={(e) => (e.preventDefault(), setMenu({ site: s, x: e.clientX, y: e.clientY }))}
                  title="Click to filter every view to this site · double-click to open its traffic"
                >
                  <td className="mono">{s.host}</td>
                  <td>
                    <span className={`site-status ${s.status}`}>{STATUS_LABEL[s.status]}</span>
                  </td>
                  <td>
                    <span className={`scope-pill ${s.scope}`}>
                      <span className="dot" />
                      {SCOPE_LABEL[s.scope]}
                    </span>
                  </td>
                  <td className="num">{s.requests}</td>
                  <td className="num">{s.endpoints}</td>
                  <td className="num muted">{formatAge(s.lastSeen)}</td>
                  <td className="site-triage" onClick={(e) => e.stopPropagation()}>
                    {s.status === 'new' ? (
                      <>
                        <button className="btn xs" onClick={() => void triage(s.host, 'known')} title="Keep this site">
                          Add
                        </button>
                        <button className="btn xs" onClick={() => void triage(s.host, 'known', true)} title="Keep and add to scope">
                          + Scope
                        </button>
                        <button className="btn xs ghost" onClick={() => void triage(s.host, 'ignored')} title="Hide this site">
                          Ignore
                        </button>
                      </>
                    ) : (
                      <button className="btn xs ghost" onClick={() => void triage(s.host, 'new')} title="Move back to discovered">
                        Reset
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {menu && <Menu x={menu.x} y={menu.y} items={items(menu.site)} onClose={() => setMenu(null)} />}
    </div>
  )
}
