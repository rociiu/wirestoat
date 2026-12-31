import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { buildEndpoints, groupEndpoints, type Endpoint } from '@shared/endpoints'
import { buildSampleOperation, formatTypeRef, type GraphqlSchemaSummary } from '@shared/graphql'
import { hasScope } from '@shared/scope'
import type { NetworkRequest } from '@shared/types'
import { useUi } from '@/store'
import { useNet } from '@/netStore'
import { useTraffic } from '@/traffic'
import { createReplayFrom, ipcMessage, replayAsFromRequest, sendToReplay } from '@/replayStore'
import { isCurrentProject, projectGeneration } from '@/lib/projectGeneration'
import { Icon } from '@/components/Icon'
import { clickableRowProps } from '@/lib/a11y'
import { methodClass } from '@/lib/requests'
import { endpointLabel, saveEndpoint } from '@/lib/evidence'
import { addEndpointToNote } from '@/lib/noteLinks'
import { RequestSplit, useAllRequests } from '../network/RequestSplit'
import { MasterPane, matchesWords } from './MasterPane'

function statusCls(s: number): string {
  return s >= 500 ? 's-5xx' : s >= 400 ? 's-4xx' : s >= 300 ? 's-3xx' : s > 0 ? 's-2xx' : 's-pending'
}

/** `/api/orders/:id` with the parameters highlighted. */
function Template({ t }: { t: string }) {
  return (
    <span className="tpl">
      {t.split(/(:id)/).map((part, i) => (part === ':id' ? <span key={i} className="tpl-param">:id</span> : part))}
    </span>
  )
}

/** Traffic → Endpoints: the API inferred from traffic, per host and resource. */
export function EndpointsView({ lead }: { lead?: ReactNode }) {
  const net = useNet()
  const projectId = useUi((s) => s.project?.id)
  const scope = useUi((s) => s.scope)
  const sessions = useUi((s) => s.sessions)
  const all = useAllRequests()
  const scoped = hasScope(scope)
  const [filter, setFilter] = useState('')
  const [inScopeOnly, setInScopeOnly] = useState(true)
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const [schemas, setSchemas] = useState<Record<string, GraphqlSchemaSummary>>({})
  const [introspecting, setIntrospecting] = useState(false)
  const notify = useUi((s) => s.notify)
  const introspectReqRef = useRef(0)

  useEffect(() => {
    setSchemas({})
    setIntrospecting(false)
  }, [projectId])

  const endpoints = useMemo(() => buildEndpoints(all), [all])

  // If a Note/Evidence link selects an out-of-scope endpoint, relax `inScopeOnly` once for that selection.
  const lastRevealedKeyRef = useRef<string | null>(null)
  useEffect(() => {
    if (!net.endpointKey) {
      lastRevealedKeyRef.current = null
      return
    }
    if (lastRevealedKeyRef.current === net.endpointKey) return
    const target = endpoints.find((e) => e.key === net.endpointKey)
    if (!target) return
    lastRevealedKeyRef.current = net.endpointKey
    if (scoped && inScopeOnly && !target.inScope) setInScopeOnly(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [net.endpointKey, endpoints])

  const shown = useMemo(
    () =>
      endpoints.filter(
        (e) => (!scoped || !inScopeOnly || e.inScope) && (!filter || matchesWords(filter, `${e.method} ${e.host}${e.template} ${e.operation ?? ''} ${e.resource}`))
      ),
    [endpoints, scoped, inScopeOnly, filter]
  )
  const groups = useMemo(() => groupEndpoints(shown), [shown])
  const selected = shown.find((e) => e.key === net.endpointKey)

  const requests = useMemo(() => {
    if (!selected) return []
    const { map } = useTraffic.getState()
    return selected.requestIds.map((id) => map.get(id)).filter((r): r is NetworkRequest => !!r)
  }, [selected])

  const activeUrl = requests[0]?.url ?? ''
  const schema = activeUrl ? (schemas[activeUrl] ?? null) : null

  const introspect = async () => {
    const latest = requests[0]
    if (!latest) return
    const gen = projectGeneration()
    const rid = ++introspectReqRef.current
    setIntrospecting(true)
    try {
      const res = await window.wirestoat.graphql.introspect(latest.url, { sessionId: latest.sessionId })
      if (!isCurrentProject(gen) || rid !== introspectReqRef.current) return
      setSchemas((prev) => ({ ...prev, [latest.url]: res }))
      notify(`Loaded GraphQL schema (${res.queries.length} queries, ${res.mutations.length} mutations)`)
    } catch (e) {
      if (isCurrentProject(gen)) notify(`Introspection: ${ipcMessage(e)}`, 'error')
    } finally {
      if (rid === introspectReqRef.current) setIntrospecting(false)
    }
  }

  const openSampleOp = (kind: 'query' | 'mutation', fieldName: string) => {
    if (!schema) return
    const built = buildSampleOperation(schema, kind, fieldName)
    void createReplayFrom(
      {
        method: 'POST',
        url: schema.url,
        headers: [['Content-Type', 'application/json']],
        body: JSON.stringify({ query: built.query, operationName: built.operationName, variables: JSON.parse(built.variables) }, null, 2)
      },
      `GQL ${built.operationName}`
    )
  }

  const toggle = (host: string) =>
    setCollapsed((c) => {
      const next = new Set(c)
      if (next.has(host)) next.delete(host)
      else next.add(host)
      return next
    })

  return (
    <div className="net-view">
      <div className="net-toolbar">
        {lead}
        <div className="search">
          <Icon name="search" size={13} />
          <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter endpoints…  orders  POST  graphql" spellCheck={false} onKeyDown={(e) => e.key === 'Escape' && setFilter('')} />
        </div>
        {scoped && (
          <label className="check-sm" title="Hide endpoints on hosts outside the project scope">
            <input type="checkbox" checked={inScopeOnly} onChange={(e) => setInScopeOnly(e.target.checked)} />
            In scope only
          </label>
        )}
      </div>
      <MasterPane storageKey="endpoints" initial={260}>
        {groups.length === 0 ? (
          <div className="panel-empty">
            {endpoints.length ? 'No endpoints match.' : 'No API calls seen yet. Use the application — fetch/XHR, JSON and GraphQL requests are grouped here by endpoint.'}
          </div>
        ) : (
          <div className="mlist">
            {groups.map((g) => (
              <div key={g.host}>
                <div className="ep-host" onClick={() => toggle(g.host)} {...clickableRowProps(() => toggle(g.host))}>
                  <span className={`chev${collapsed.has(g.host) ? ' closed' : ''}`}>
                    <Icon name="chevron" size={11} />
                  </span>
                  <span className="mono">{g.host}</span>
                  {scoped && g.inScope && <span className="tag in">in scope</span>}
                  <span className="grow" />
                  <span className="muted small">{g.resources.reduce((n, r) => n + r.endpoints.length, 0)} endpoints</span>
                </div>
                {!collapsed.has(g.host) &&
                  g.resources.map((res) => (
                    <div key={res.name}>
                      {/* A heading only earns its row when it groups several endpoints. */}
                      {res.endpoints.length > 1 && <div className="ep-res">{res.name}</div>}
                      {res.endpoints.map((e) => (
                        <EndpointRow key={e.key} e={e} sessions={sessions} selected={e.key === selected?.key} onSelect={() => net.selectEndpoint(e.key)} />
                      ))}
                    </div>
                  ))}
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
              {selected.count} request{selected.count === 1 ? '' : 's'}
              {selected.queryParams.length ? ` · params: ${selected.queryParams.join(', ')}` : ''}
            </span>
            <span className="grow" />
            {selected.kind === 'graphql' && (
              <button className="btn sm primary" disabled={introspecting} onClick={() => void introspect()} title="Run standard GraphQL Introspection (in-scope) and explore schema">
                {introspecting ? 'Introspecting…' : 'Introspect Schema'}
              </button>
            )}
            <button className="btn sm" onClick={() => void sendToReplay(selected.requestIds[0])} title="Send the most recent request to Repeater">
              Send to Repeater
            </button>
            <button className="btn sm" onClick={() => void replayAsFromRequest(selected.requestIds[0])} title="Replay the most recent request as each identity">
              Replay As…
            </button>
            <button className="btn sm ghost" onClick={() => saveEndpoint(selected)}>Add to Finding…</button>
            <button className="btn sm ghost" onClick={() => addEndpointToNote(selected, endpointLabel(selected))}>Add to Note…</button>
          </div>
          {schema && selected.kind === 'graphql' && (
            <div className="gql-schema-box">
              <div className="sec-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                GraphQL Schema · {schema.queries.length} queries · {schema.mutations.length} mutations · {schema.types.length} types
                <span className="grow" />
                <button
                  className="icon-btn xs"
                  onClick={() =>
                    setSchemas((prev) => {
                      const next = { ...prev }
                      delete next[activeUrl]
                      return next
                    })
                  }
                  title="Hide schema explorer"
                >
                  <Icon name="close" size={11} />
                </button>
              </div>
              <div className="gql-schema-cols">
                <div>
                  <div className="muted small" style={{ marginBottom: 4 }}>Queries</div>
                  {schema.queries.map((q) => (
                    <div className="gql-field-row" key={q.name}>
                      <span className="mono small grow" aria-description={q.description ?? ''}>
                        <b>{q.name}</b>
                        {q.args.length ? `(${q.args.map((a) => `${a.name}: ${formatTypeRef(a.type)}`).join(', ')})` : ''}:{' '}
                        <span className="muted">{formatTypeRef(q.type)}</span>
                      </span>
                      <button className="btn xs" onClick={() => openSampleOp('query', q.name)}>Repeater</button>
                    </div>
                  ))}
                </div>
                <div>
                  <div className="muted small" style={{ marginBottom: 4 }}>Mutations</div>
                  {schema.mutations.map((m) => (
                    <div className="gql-field-row" key={m.name}>
                      <span className="mono small grow" aria-description={m.description ?? ''}>
                        <b>{m.name}</b>
                        {m.args.length ? `(${m.args.map((a) => `${a.name}: ${formatTypeRef(a.type)}`).join(', ')})` : ''}:{' '}
                        <span className="muted">{formatTypeRef(m.type)}</span>
                      </span>
                      <button className="btn xs" onClick={() => openSampleOp('mutation', m.name)}>Repeater</button>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
          <RequestSplit requests={requests} all={all} pageHost={selected.host} />
        </>
      ) : (
        groups.length > 0 && <div className="panel-empty">Select an endpoint to see its requests and replay it.</div>
      )}
    </div>
  )
}

function EndpointRow({ e, sessions, selected, onSelect }: { e: Endpoint; sessions: Array<{ id: string; name: string; color: string }>; selected: boolean; onSelect: () => void }) {
  const statuses = Object.entries(e.statuses)
    .map(([s, n]) => [Number(s), n] as const)
    .sort((a, b) => a[0] - b[0])
  const ids = Object.entries(e.identities)
  return (
    <div className={`mrow ep-row${selected ? ' selected' : ''}`} onClick={onSelect} {...clickableRowProps(onSelect)}>
      {e.kind === 'graphql' ? (
        <span className="ep-method gql" title={`GraphQL ${e.operationType}`}>{e.operationType === 'mutation' ? 'MUT' : e.operationType === 'subscription' ? 'SUB' : 'QRY'}</span>
      ) : (
        <span className={`ep-method c-method ${methodClass(e.method)}`}>{e.kind === 'websocket' ? 'WS' : e.method}</span>
      )}
      <span className="mlabel mono">{e.kind === 'graphql' ? <b>{e.operation}</b> : <Template t={e.template} />}</span>
      {ids.length > 1 && (
        <span className="ep-ids">
          {ids.map(([sid, acc]) => {
            const s = sessions.find((x) => x.id === sid)
            return (
              <span key={sid} className="ep-id" title={`${s?.name ?? 'Unknown identity'}: ${acc.statuses.join(', ')}`}>
                <span className="id-dot" style={{ background: s?.color ?? 'var(--text-faint)' }} />
                {acc.statuses.join('/')}
              </span>
            )
          })}
        </span>
      )}
      <span className="ep-statuses">
        {statuses.slice(0, 3).map(([s, n]) => (
          <span key={s} className={`mstatus ${statusCls(s)}`} title={`${n} × ${s || 'no response'}`}>
            {s || '—'}
          </span>
        ))}
      </span>
      <span className="muted small ep-count">×{e.count}</span>
    </div>
  )
}
