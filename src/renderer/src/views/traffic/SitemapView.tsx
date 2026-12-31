import { useMemo, useState, type ReactNode } from 'react'
import { buildSitemap, type SitemapNode, type SitemapSite } from '@shared/sitemap'
import type { Endpoint } from '@shared/endpoints'
import type { NetworkRequest } from '@shared/types'
import { useUi } from '@/store'
import { useNet } from '@/netStore'
import { useTraffic } from '@/traffic'
import { replayAsFromRequest, sendToIntruder, sendToReplay } from '@/replayStore'
import { Icon } from '@/components/Icon'
import { clickableRowProps } from '@/lib/a11y'
import { methodClass } from '@/lib/requests'
import { endpointLabel, saveEndpoint } from '@/lib/evidence'
import { addEndpointToNote } from '@/lib/noteLinks'
import { RequestSplit, useAllRequests } from '../network/RequestSplit'
import { MasterPane, matchesWords } from './MasterPane'

const SCOPE_LABEL: Record<SitemapSite['scope'], string> = { in: 'in scope', partial: 'partial', out: 'out', none: '' }

function statusCls(s: number): string {
  return s >= 500 ? 's-5xx' : s >= 400 ? 's-4xx' : s >= 300 ? 's-3xx' : s > 0 ? 's-2xx' : 's-pending'
}

function EndpointLeaf({ e, selected, onSelect, depth }: { e: Endpoint; selected: boolean; onSelect: () => void; depth: number }) {
  const statuses = Object.keys(e.statuses).map(Number).sort((a, b) => a - b)
  return (
    <div className={`mrow sm-leaf${selected ? ' selected' : ''}`} style={{ paddingLeft: 10 + depth * 14 }} onClick={onSelect} {...clickableRowProps(onSelect)}>
      {e.kind === 'graphql' ? (
        <span className="ep-method gql">{e.operationType === 'mutation' ? 'MUT' : e.operationType === 'subscription' ? 'SUB' : 'QRY'}</span>
      ) : (
        <span className={`ep-method c-method ${methodClass(e.method)}`}>{e.kind === 'websocket' ? 'WS' : e.method}</span>
      )}
      <span className="mlabel mono">{e.kind === 'graphql' ? <b>{e.operation}</b> : e.template.split('/').pop() || '/'}</span>
      <span className="grow" />
      <span className="ep-statuses">
        {statuses.slice(0, 3).map((s) => (
          <span key={s} className={`mstatus ${statusCls(s)}`}>{s || '—'}</span>
        ))}
      </span>
      <span className="muted small ep-count">×{e.count}</span>
    </div>
  )
}

function TreeNode({ siteHost, node, depth, selectedKey, onSelect, collapsed, toggle }: {
  siteHost: string
  node: SitemapNode
  depth: number
  selectedKey: string | null
  onSelect: (key: string) => void
  collapsed: Set<string>
  toggle: (key: string) => void
}) {
  const hasChildren = node.children.length > 0
  const nodeKey = `${siteHost}:${node.path}`
  const open = !collapsed.has(nodeKey)
  return (
    <>
      {node.path !== '' && (hasChildren || node.endpoints.length !== 1) && (
        <div
          className={hasChildren ? 'sm-branch clickable' : 'sm-branch'}
          style={{ paddingLeft: 6 + depth * 14 }}
          onClick={() => hasChildren && toggle(nodeKey)}
          {...(hasChildren ? clickableRowProps(() => toggle(nodeKey)) : {})}
        >
          {hasChildren ? (
            <span className={`chev${open ? '' : ' closed'}`}><Icon name="chevron" size={11} /></span>
          ) : (
            <span className="chev-spacer" />
          )}
          <span className="mono">/{node.label}</span>
          <span className="grow" />
          <span className="muted small">{node.count}</span>
        </div>
      )}
      {open && node.endpoints.map((e) => <EndpointLeaf key={e.key} e={e} depth={node.path === '' ? depth : depth + 1} selected={e.key === selectedKey} onSelect={() => onSelect(e.key)} />)}
      {open && node.children.map((c) => (
        <TreeNode key={c.path} siteHost={siteHost} node={c} depth={node.path === '' ? depth : depth + 1} selectedKey={selectedKey} onSelect={onSelect} collapsed={collapsed} toggle={toggle} />
      ))}
    </>
  )
}

/** Project → Site → path → endpoint. The investigation map, grouped by where each call lives. */
export function SitemapView({ lead }: { lead?: ReactNode }) {
  const net = useNet()
  const scope = useUi((s) => s.scope)
  const siteFilter = useUi((s) => s.siteFilter)
  const all = useAllRequests()
  const version = useTraffic((s) => s.version)
  const [filter, setFilter] = useState('')
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())

  const sites = useMemo(
    () => buildSitemap([...useTraffic.getState().map.values()], scope).filter((s) => !siteFilter || s.host === siteFilter),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [version, scope, siteFilter]
  )

  // A flat index so the detail pane can find the selected endpoint and its requests.
  const byKey = useMemo(() => {
    const m = new Map<string, Endpoint>()
    const walk = (n: SitemapNode) => (n.endpoints.forEach((e) => m.set(e.key, e)), n.children.forEach(walk))
    sites.forEach((s) => walk(s.root))
    return m
  }, [sites])
  const selected = net.endpointKey ? byKey.get(net.endpointKey) : undefined

  const requests = useMemo(() => {
    if (!selected) return []
    const { map } = useTraffic.getState()
    return selected.requestIds.map((id) => map.get(id)).filter((r): r is NetworkRequest => !!r)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected])

  const toggle = (path: string) =>
    setCollapsed((c) => {
      const next = new Set(c)
      next.has(path) ? next.delete(path) : next.add(path)
      return next
    })

  const shownSites = useMemo(() => {
    const q = filter.trim()
    if (!q) return sites
    const matchFilter = (s: SitemapSite): SitemapSite | null => {
      if (matchesWords(q, s.host)) return s
      const prune = (n: SitemapNode): SitemapNode | null => {
        const eps = n.endpoints.filter((e) =>
          matchesWords(q, `${s.host} ${e.method} ${e.template} ${e.operation ?? ''} ${e.kind}`)
        )
        const kids = n.children.map(prune).filter((x): x is SitemapNode => !!x)
        if (!eps.length && !kids.length) return null
        const count = eps.length + kids.reduce((sum, c) => sum + c.count, 0)
        return { ...n, endpoints: eps, children: kids, count }
      }
      const root = prune(s.root)
      return root && root.count > 0 ? { ...s, root, endpoints: root.count } : null
    }
    return sites.map(matchFilter).filter((s): s is SitemapSite => !!s)
  }, [sites, filter])

  return (
    <div className="net-view">
      <div className="net-toolbar">
        {lead}
        <div className="search">
          <Icon name="search" size={13} />
          <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter sitemap…  vehicle  POST  graphql" spellCheck={false} onKeyDown={(e) => e.key === 'Escape' && setFilter('')} />
        </div>
      </div>
      <MasterPane storageKey="sitemap" initial={300}>
        {shownSites.length === 0 ? (
          <div className="panel-empty">
            {all.length ? 'No endpoints match.' : 'No endpoints yet. Browse the target — API calls are grouped here by site and path.'}
          </div>
        ) : (
          <div className="mlist sitemap">
            {shownSites.map((s) => (
              <div key={s.host}>
                <div className="ep-host" onClick={() => toggle(`site:${s.host}`)} {...clickableRowProps(() => toggle(`site:${s.host}`))}>
                  <span className={`chev${collapsed.has(`site:${s.host}`) ? ' closed' : ''}`}><Icon name="chevron" size={11} /></span>
                  <Icon name="server" size={12} />
                  <span className="mono">{s.host}</span>
                  {s.scope && s.scope !== 'none' && <span className={`tag ${s.scope === 'in' ? 'in' : ''}`}>{SCOPE_LABEL[s.scope]}</span>}
                  <span className="grow" />
                  <span className="muted small">{s.endpoints} endpoints</span>
                </div>
                {!collapsed.has(`site:${s.host}`) && (
                  <TreeNode siteHost={s.host} node={s.root} depth={0} selectedKey={net.endpointKey} onSelect={net.selectEndpoint} collapsed={collapsed} toggle={toggle} />
                )}
              </div>
            ))}
          </div>
        )}
      </MasterPane>
      {selected ? (
        <>
          <div className="detail-bar">
            <span className="detail-title mono">{endpointLabel(selected)}</span>
            <span className="muted small">
              on {selected.host} · {selected.count} request{selected.count === 1 ? '' : 's'}
              {selected.queryParams.length ? ` · params: ${selected.queryParams.join(', ')}` : ''}
            </span>
            <span className="grow" />
            <button className="btn sm" onClick={() => void sendToReplay(selected.requestIds[0])}>Send to Repeater</button>
            <button className="btn sm" onClick={() => void sendToIntruder(selected.requestIds[0])}>Send to Intruder</button>
            <button className="btn sm" onClick={() => void replayAsFromRequest(selected.requestIds[0])}>Replay As…</button>
            <button className="btn sm ghost" onClick={() => saveEndpoint(selected)}>Add to Finding…</button>
            <button className="btn sm ghost" onClick={() => addEndpointToNote(selected, endpointLabel(selected))}>Add to Note…</button>
          </div>
          <RequestSplit requests={requests} all={all} pageHost={selected.host} />
        </>
      ) : (
        shownSites.length > 0 && <div className="panel-empty">Select an endpoint to see its requests.</div>
      )}
    </div>
  )
}
