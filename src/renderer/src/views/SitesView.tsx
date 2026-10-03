import { useMemo, useState } from 'react'
import { buildSites, type Site } from '@shared/sites'
import { useUi } from '@/store'
import { useTraffic } from '@/traffic'
import { Menu, type MenuItem } from '@/components/Menu'
import * as actions from '@/lib/actions'
import { addSiteToNote } from '@/lib/noteLinks'
import { formatAge } from '@shared/format'

const SCOPE_LABEL: Record<Site['scope'], string> = { in: 'In scope', partial: 'Partly', out: 'Out', none: '—' }

/**
 * Project → Sites: every host the project's traffic reached. A site is not scope — a known site
 * can be fully, partly or not at all in scope.
 */
export function SitesView() {
  const version = useTraffic((s) => s.version)
  const scope = useUi((s) => s.scope)
  const { siteFilter, setSiteFilter, showWorkspace, openSettings } = useUi()
  const [menu, setMenu] = useState<{ site: Site; x: number; y: number } | null>(null)
  const sites = useMemo(
    () => buildSites([...useTraffic.getState().map.values()], scope),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [version, scope]
  )

  const open = (s: Site, sub: 'requests' | 'endpoints') => {
    setSiteFilter(s.host)
    showWorkspace('traffic', sub)
  }
  const items = (s: Site): MenuItem[] => [
    { label: 'View Traffic', onClick: () => open(s, 'requests') },
    { label: 'View Endpoints', onClick: () => open(s, 'endpoints') },
    { separator: true },
    { label: 'Add to Scope', disabled: s.scope === 'in', onClick: () => actions.addToScope(s.host) },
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
        <button className="btn sm" onClick={() => openSettings('scope')}>
          Edit Scope…
        </button>
      </div>
      {sites.length === 0 ? (
        <div className="empty">No sites yet. Browse a target and every host it talks to appears here.</div>
      ) : (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Site</th>
                <th>Scope</th>
                <th className="num">Requests</th>
                <th className="num">Endpoints</th>
                <th className="num">Last seen</th>
              </tr>
            </thead>
            <tbody>
              {sites.map((s) => (
                <tr
                  key={s.host}
                  className={s.host === siteFilter ? 'selected' : ''}
                  onDoubleClick={() => open(s, 'requests')}
                  onClick={() => setSiteFilter(s.host === siteFilter ? null : s.host)}
                  onContextMenu={(e) => (e.preventDefault(), setMenu({ site: s, x: e.clientX, y: e.clientY }))}
                  title="Click to filter every view to this site · double-click to open its traffic"
                >
                  <td className="mono">{s.host}</td>
                  <td>
                    <span className={`scope-pill ${s.scope}`}>
                      <span className="dot" />
                      {SCOPE_LABEL[s.scope]}
                    </span>
                  </td>
                  <td className="num">{s.requests}</td>
                  <td className="num">{s.endpoints}</td>
                  <td className="num muted">{formatAge(s.lastSeen)}</td>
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
