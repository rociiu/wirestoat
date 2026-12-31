import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { filterRequests, matchesQuick, QUICK_FILTERS, type QuickFilter } from '@shared/filter'
import { hasScope } from '@shared/scope'
import type { BodyMatch } from '@shared/types'
import { activeTab, useUi } from '@/store'
import { useNet } from '@/netStore'
import { useTraffic } from '@/traffic'
import { Icon } from '@/components/Icon'
import { statusText } from '@/lib/requests'
import { formatShortcut } from '@/lib/theme'
import * as actions from '@/lib/actions'
import { hostOf, RequestSplit, useAllRequests } from './RequestSplit'

/** Traffic → Requests: every captured request, filterable + deep body/header search. */
export function NetworkView({ lead }: { lead?: ReactNode }) {
  const net = useNet()
  const tab = useUi(activeTab)
  const scope = useUi((s) => s.scope)
  const sessions = useUi((s) => s.sessions)
  const names = useMemo(() => Object.fromEntries(sessions.map((s) => [s.id, s.name])), [sessions])
  const search = useRef<HTMLInputElement>(null)
  const scoped = hasScope(scope)
  const all = useAllRequests()

  const [deepOpen, setDeepOpen] = useState(false)
  const [deepQuery, setDeepQuery] = useState('')
  const [deepHits, setDeepHits] = useState<BodyMatch[]>([])
  const [deepBusy, setDeepBusy] = useState(false)

  useEffect(() => {
    if (!deepOpen || deepQuery.trim().length < 2) {
      setDeepHits([])
      setDeepBusy(false)
      return
    }
    let live = true
    setDeepBusy(true)
    const t = setTimeout(() => {
      void window.wirestoat.traffic
        .searchBodies(deepQuery.trim(), 200)
        .then((hits) => {
          if (live) setDeepHits(hits)
        })
        .catch(() => {
          if (live) setDeepHits([])
        })
        .finally(() => {
          if (live) setDeepBusy(false)
        })
    }, 180)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [deepOpen, deepQuery])

  const pool = useMemo(
    () => (net.allTabs || !tab ? all : all.filter((r) => r.tabId === tab.id)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [all, net.allTabs, tab?.id]
  )
  const base = useMemo(
    () => filterRequests(pool, { query: net.query, quick: 'all', onlyInScope: net.onlyInScope && scoped, identities: names }),
    [pool, net.query, net.onlyInScope, scoped, names]
  )
  const visible = useMemo(
    () => (net.quick === 'all' ? base : base.filter((r) => matchesQuick(r, net.quick))),
    [base, net.quick]
  )
  // Compute chip counts in a single pass over `base`.
  const counts = useMemo(() => {
    const c = {} as Record<QuickFilter, number>
    for (const f of QUICK_FILTERS) c[f.id] = 0
    c.all = base.length
    for (const r of base) {
      if (matchesQuick(r, 'xhr')) c.xhr++
      if (matchesQuick(r, 'api')) c.api++
      if (matchesQuick(r, 'doc')) c.doc++
      if (matchesQuick(r, 'js')) c.js++
      if (matchesQuick(r, 'css')) c.css++
      if (matchesQuick(r, 'img')) c.img++
      if (matchesQuick(r, 'ws')) c.ws++
      if (r.response) {
        const cls = Math.floor(r.response.status / 100)
        if (cls === 2) c['2xx']++
        else if (cls === 3) c['3xx']++
        else if (cls === 4) c['4xx']++
        else if (cls === 5) c['5xx']++
      }
      if (r.tagColor || r.note?.trim()) c.tagged++
      if (r.source === 'proxy') c.proxy++
    }
    return c
  }, [base])

  const jumpToHit = (hit: BodyMatch) => {
    const req = useTraffic.getState().map.get(hit.requestId)
    if (!req) return
    actions.revealRequest(req)
    if (hit.where === 'request') net.setInspectorTab('request')
    else if (hit.where === 'header') net.setInspectorTab('headers')
    else net.setInspectorTab('response')
  }

  return (
    <div className="net-view">
      <div className="net-toolbar">
        {lead}
        <div className="search">
          <Icon name="search" size={13} />
          <input
            ref={search}
            value={net.query}
            onChange={(e) => net.setQuery(e.target.value)}
            placeholder="Filter…  method:POST  status:4xx"
            title="Filter examples: method:POST  status:4xx  body:accountId  color:red  source:proxy"
            spellCheck={false}
            onKeyDown={(e) => e.key === 'Escape' && (net.setQuery(''), search.current?.blur())}
          />
          {net.query && (
            <button className="icon-btn sm" onClick={() => net.setQuery('')} aria-label="Clear filter">
              <Icon name="close" size={11} />
            </button>
          )}
          <span className="kbd">{formatShortcut('⌘F')}</span>
        </div>
        <button
          className={`btn sm${deepOpen ? ' on' : ''}`}
          onClick={() => setDeepOpen((v) => !v)}
          title="Search across all request bodies, cached/disk response bodies, and headers (supports /regex/flags)"
        >
          <Icon name="search" size={12} /> Search Bodies
        </button>
      </div>
      {deepOpen && (
        <div className="deep-search-panel">
          <div className="deep-search-bar">
            <input
              className="input sm mono grow"
              autoFocus
              value={deepQuery}
              onChange={(e) => setDeepQuery(e.target.value)}
              placeholder="Bodies & headers (text or /regex/i)…"
              title="Search request & response bodies + headers (text or /regex/i)"
              spellCheck={false}
              onKeyDown={(e) => e.key === 'Escape' && setDeepOpen(false)}
            />
            <span className="muted small mono">
              {deepBusy ? 'Searching…' : deepQuery.trim().length >= 2 ? `${deepHits.length} hit${deepHits.length === 1 ? '' : 's'}${deepHits.length >= 200 ? ' (cap 200)' : ''}` : 'Type 2+ chars'}
            </span>
            <button className="icon-btn sm" onClick={() => setDeepOpen(false)} aria-label="Close body search">
              <Icon name="close" size={11} />
            </button>
          </div>
          {deepHits.length > 0 && (
            <div className="deep-search-list">
              {deepHits.map((h, i) => {
                const req = useTraffic.getState().map.get(h.requestId)
                if (!req) return null
                const whereLabel = h.where === 'request' ? 'REQ' : h.where === 'header' ? 'HDR' : 'RES'
                return (
                  <button key={`${h.requestId}:${h.where ?? ''}:${i}`} className="deep-hit" onClick={() => jumpToHit(h)}>
                    <span className={`tag mono deep-where w-${h.where ?? 'response'}`}>{whereLabel}</span>
                    <span className="mono strong">{req.method}</span>
                    <span className="mono deep-url" aria-description={req.url}>{req.host}{req.path}</span>
                    <span className="muted small mono">{statusText(req)}</span>
                    <span className="muted small mono deep-snip grow">{h.snippet}</span>
                  </button>
                )
              })}
            </div>
          )}
        </div>
      )}
      <div className="net-filters">
        <div className="chips">
          {QUICK_FILTERS.filter((f) => f.group !== 'meta' || counts[f.id] > 0 || net.quick === f.id).map((f, i, arr) => (
            <span key={f.id} className="chip-slot">
              {i > 0 && f.group !== arr[i - 1].group && <span className="chip-sep" />}
              <button className={`chip${net.quick === f.id ? ' on' : ''}${f.group === 'status' ? ` st-${f.id}` : ''}`} onClick={() => net.setQuick(f.id)} disabled={!counts[f.id] && net.quick !== f.id}>
                {f.label}
                {f.id !== 'all' && counts[f.id] > 0 && <span className="chip-n">{counts[f.id]}</span>}
              </button>
            </span>
          ))}
        </div>
        <span className="grow" />
        <label className="check-sm" title="Show requests from every tab, not just the active one">
          <input type="checkbox" checked={net.allTabs} onChange={(e) => net.setAllTabs(e.target.checked)} />
          All tabs
        </label>
        <span className="muted count-label">{visible.length}{visible.length !== all.length ? ` / ${all.length}` : ''}</span>
        <button className="btn xs ghost" title="Import HTTP Archive (.har) into this project" onClick={() => void actions.importHar()}>
          Import HAR…
        </button>
        <button
          className="btn xs ghost"
          disabled={visible.length === 0}
          title={visible.length !== all.length ? `Export ${visible.length} filtered request(s) as HAR 1.2 (.har)` : `Export all ${all.length} captured request(s) as HAR 1.2 (.har)`}
          onClick={() => void actions.exportHar(visible.length !== all.length ? visible.map((r) => r.id) : undefined)}
        >
          Export HAR…
        </button>
        <button className="icon-btn sm" title="Clear captured requests" onClick={actions.clearTraffic}>
          <Icon name="trash" size={13} />
        </button>
      </div>
      <RequestSplit requests={visible} all={all} pageHost={net.allTabs ? null : hostOf(tab?.url)} />
    </div>
  )
}
