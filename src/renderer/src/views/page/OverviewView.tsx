import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { buildEndpoints, isApiRequest } from '@shared/endpoints'
import { buildActions } from '@shared/browserActions'
import { findJwt } from '@shared/jwt'
import { getHeader, parseCookieHeader } from '@shared/http'
import { siteOf } from '@shared/identity'
import { hasScope, isInScope } from '@shared/scope'
import { activeTab, useUi, type SubViews } from '@/store'
import { useAllRequests } from '../network/RequestSplit'
import { useObservations } from './useObservations'

const SESSION_COOKIE = /sess|sid|auth|token|jwt|login/i

interface Card {
  label: string
  value: ReactNode
  note?: ReactNode
  go?: () => void
  tone?: 'ok' | 'warn'
}

/** Page → Overview: what Wirestoat knows about the current page, in one screen. */
export function OverviewView({ lead }: { lead?: ReactNode }) {
  const tab = useUi(activeTab)
  const sessions = useUi((s) => s.sessions)
  const scope = useUi((s) => s.scope)
  const showWorkspace = useUi((s) => s.showWorkspace)
  const openSettings = useUi((s) => s.openSettings)
  const all = useAllRequests()
  const obs = useObservations()
  const [storage, setStorage] = useState<{ cookies: number; local: number; session: number } | null>(null)

  const tabReqs = useMemo(() => (tab ? all.filter((r) => r.tabId === tab.id) : []), [all, tab])
  const host = useMemo(() => {
    try {
      return tab && /^https?:/.test(tab.url) ? new URL(tab.url).host : null
    } catch {
      return null
    }
  }, [tab])

  const tabId = tab?.id
  useEffect(() => {
    setStorage(null)
  }, [tabId, host])

  useEffect(() => {
    if (!tabId || !host) return
    let live = true
    const timer = setTimeout(() => {
      void Promise.all([window.wirestoat.storage.cookies(tabId), window.wirestoat.storage.domStorage(tabId)])
        .then(([c, d]) => live && setStorage({ cookies: c.length, local: d?.local.length ?? 0, session: d?.session.length ?? 0 }))
        .catch(() => {})
    }, 500)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [tabId, host, tabReqs.length])

  const stats = useMemo(() => {
    const api = tabReqs.filter(isApiRequest)
    const endpoints = buildEndpoints(tabReqs)
    const site = host ? siteOf(host) : ''
    const scripts = new Set(tabReqs.filter((r) => r.resourceType === 'Script').map((r) => r.url))
    const thirdParty = new Set(tabReqs.filter((r) => r.resourceType === 'Script' && siteOf(r.host) !== site).map((r) => r.host))
    const jwt = api.some((r) => !!findJwt(getHeader(r.headers, 'authorization') ?? ''))
    const cookieNames = new Set(api.flatMap((r) => parseCookieHeader(getHeader(r.headers, 'cookie') ?? '').map(([k]) => k)))
    const sessionCookie = [...cookieNames].find((n) => SESSION_COOKIE.test(n))
    const hosts = new Set(tabReqs.map((r) => r.host))
    return {
      api: api.length,
      endpoints: endpoints.filter((e) => e.kind !== 'websocket').length,
      graphql: endpoints.filter((e) => e.kind === 'graphql').length,
      ws: tabReqs.filter((r) => r.resourceType === 'WebSocket').length,
      scripts: scripts.size,
      thirdParty: thirdParty.size,
      auth: [jwt && 'JWT bearer token', sessionCookie && `session cookie “${sessionCookie}”`].filter(Boolean).join(' + ') || 'None seen',
      actions: buildActions(tabReqs).filter((a) => a.kind !== 'background').length,
      hosts
    }
  }, [tabReqs, host])

  if (!tab || !host) {
    return (
      <div className="net-view">
        <div className="net-toolbar">{lead}</div>
        <div className="panel-empty">
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10 }}>
            <div>Open a web page in the Embedded Browser to inspect its live page security context.</div>
            <button className="btn sm primary" onClick={() => useUi.getState().openBrowser('dock')}>
              Open Embedded Browser
            </button>
          </div>
        </div>
      </div>
    )
  }

  const identity = sessions.find((s) => s.id === tab.sessionId)
  const inScope = hasScope(scope) ? isInScope(scope, tab.url) : null
  const pageObs = (obs ?? []).filter((o) => stats.hosts.has(o.host))
  const notices = pageObs.filter((o) => o.level === 'notice').length
  const go = <T extends 'traffic' | 'page'>(ws: T, sub: SubViews[T]) => () => showWorkspace(ws, sub)

  const cards: Card[] = [
    { label: 'Identity', value: <><span className="dot" style={{ background: identity?.color }} /> {identity?.name}</>, go: () => openSettings('identities') },
    {
      label: 'Scope',
      value: inScope === null ? 'No scope set' : inScope ? 'In scope' : 'Out of scope',
      tone: inScope ? 'ok' : 'warn',
      go: () => openSettings('scope')
    },
    { label: 'Authentication', value: stats.auth },
    { label: 'API calls', value: stats.api, note: `${stats.endpoints} endpoint${stats.endpoints === 1 ? '' : 's'}`, go: go('traffic', 'endpoints') },
    { label: 'GraphQL', value: stats.graphql ? `${stats.graphql} operation${stats.graphql === 1 ? '' : 's'}` : 'No', go: stats.graphql ? go('traffic', 'endpoints') : undefined },
    { label: 'WebSockets', value: stats.ws, go: stats.ws ? go('traffic', 'websockets') : undefined },
    {
      label: 'Storage',
      value: storage ? storage.cookies + storage.local + storage.session : '…',
      note: storage ? `${storage.cookies} cookies · ${storage.local} local · ${storage.session} session` : undefined,
      go: go('page', 'cookies')
    },
    { label: 'Scripts', value: stats.scripts, note: stats.thirdParty ? `${stats.thirdParty} third-party host${stats.thirdParty === 1 ? '' : 's'}` : 'all first-party', go: go('traffic', 'requests') },
    {
      label: 'Observations',
      value: obs ? pageObs.length : '…',
      note: notices ? `${notices} worth a look` : undefined,
      tone: notices ? 'warn' : undefined,
      go: go('page', 'observations')
    },
    { label: 'Actions', value: stats.actions, note: 'clicks, submits, page loads', go: go('traffic', 'actions') }
  ]

  return (
    <div className="net-view">
      <div className="net-toolbar">{lead}</div>
      <div className="pane-scroll overview">
        <div className="ov-page">
          <div className="ov-title">{tab.title || host}</div>
          <div className="muted mono small ov-url">{tab.url}</div>
        </div>
        <div className="ov-grid">
          {cards.map((c) => (
            <button key={c.label} className={`ov-card${c.go ? ' clickable' : ''}${c.tone ? ` ${c.tone}` : ''}`} onClick={c.go} disabled={!c.go}>
              <span className="ov-label">{c.label}</span>
              <span className="ov-value">{c.value}</span>
              {c.note && <span className="ov-note">{c.note}</span>}
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}
