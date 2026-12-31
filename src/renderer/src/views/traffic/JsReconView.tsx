import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { JsFinding, JsFindingKind, JsReconReport } from '@shared/jsRecon'
import { hasScope } from '@shared/scope'
import { useUi } from '@/store'
import { useTraffic } from '@/traffic'
import { createReplayFrom } from '@/replayStore'
import { copyText } from '@/lib/clipboard'
import { clickableRowProps } from '@/lib/a11y'
import { isCurrentProject, projectGeneration } from '@/lib/projectGeneration'
import { Icon } from '@/components/Icon'
import { CodeView } from '@/components/CodeView'
import { Toggle } from '../network/parts'

const KIND_LABEL: Record<JsFindingKind, string> = {
  secret: 'Secret',
  bucket: 'Bucket',
  endpoint: 'Endpoint',
  graphql: 'GraphQL',
  route: 'SPA Route'
}

function buildUrlForFinding(f: JsFinding): string {
  if (/^https?:\/\//i.test(f.value)) return f.value
  try {
    const base = new URL(f.sourceUrl)
    return new URL(f.value, base.origin).href
  } catch {
    return `https://${f.host}${f.value.startsWith('/') ? f.value : `/${f.value}`}`
  }
}

/** Traffic → JS Recon: passive endpoint, SPA route, GraphQL, cloud bucket, secret & source-map analyzer. */
export function JsReconView({ lead }: { lead?: ReactNode }) {
  const projectId = useUi((s) => s.project?.id)
  const scoped = hasScope(useUi((s) => s.scope))
  const siteFilter = useUi((s) => s.siteFilter)
  const version = useTraffic((s) => s.version)
  const [report, setReport] = useState<JsReconReport | null>(null)
  const [busy, setBusy] = useState(false)
  const [tab, setTab] = useState<'findings' | 'sourcemaps'>('findings')
  const [kind, setKind] = useState<'all' | JsFindingKind>('all')
  const [filter, setFilter] = useState('')
  const [inScopeOnly, setInScopeOnly] = useState(true)
  const [selectedMapId, setSelectedMapId] = useState<string | null>(null)
  const [selectedFile, setSelectedFile] = useState<string | null>(null)
  const reqIdRef = useRef(0)

  useEffect(() => {
    setReport(null)
    setSelectedMapId(null)
    setSelectedFile(null)
  }, [projectId])

  const refresh = useCallback(() => {
    const gen = projectGeneration()
    const rid = ++reqIdRef.current
    setBusy(true)
    void window.wirestoat.traffic
      .jsRecon()
      .then((r) => {
        if (!isCurrentProject(gen) || rid !== reqIdRef.current) return
        setReport(r)
      })
      .catch(() => {})
      .finally(() => {
        if (rid === reqIdRef.current) setBusy(false)
      })
  }, [])

  // Re-run JS Recon only when the count of completed JS/HTML/source-map candidates changes, debounced.
  const jsCandidateCount = useMemo(() => {
    let n = 0
    for (const r of useTraffic.getState().map.values()) {
      if (!r.finished || !r.response || r.response.status >= 400) continue
      const mime = (r.response.mimeType || '').toLowerCase()
      const p = r.path.toLowerCase()
      if (r.resourceType === 'Script' || r.resourceType === 'Document' || p.endsWith('.map') || p.endsWith('.js') || p.endsWith('.mjs') || /javascript|ecmascript|text\/html/.test(mime)) {
        n++
      }
    }
    return n
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version, projectId])

  useEffect(() => {
    const t = setTimeout(refresh, 500)
    return () => clearTimeout(t)
  }, [jsCandidateCount, projectId, refresh])

  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase()
    return (report?.findings ?? []).filter((f) => {
      if (siteFilter && f.host !== siteFilter) return false
      if (scoped && inScopeOnly && !f.inScope) return false
      if (kind !== 'all' && f.kind !== kind) return false
      if (q && !`${f.value} ${f.label ?? ''} ${f.host} ${f.sourceUrl} ${f.snippet ?? ''}`.toLowerCase().includes(q)) return false
      return true
    })
  }, [report, siteFilter, scoped, inScopeOnly, kind, filter])

  const counts = useMemo(() => {
    const c = { all: 0, secret: 0, bucket: 0, endpoint: 0, graphql: 0, route: 0 }
    for (const f of report?.findings ?? []) {
      if (siteFilter && f.host !== siteFilter) continue
      if (scoped && inScopeOnly && !f.inScope) continue
      c.all++
      c[f.kind]++
    }
    return c
  }, [report, siteFilter, scoped, inScopeOnly])

  const activeMap = (selectedMapId ? report?.sourceMaps.find((m) => m.requestId === selectedMapId) : null) ?? report?.sourceMaps[0] ?? null
  const activeSource = activeMap?.files.find((f) => f.path === selectedFile) ?? activeMap?.files[0] ?? null

  return (
    <div className="net-view">
      <div className="net-toolbar">
        {lead}
        <Toggle
          value={tab}
          onChange={(v) => setTab(v as 'findings' | 'sourcemaps')}
          options={[
            { id: 'findings', label: `Findings (${counts.all})` },
            { id: 'sourcemaps', label: `Source Maps (${report?.sourceMaps.length ?? 0})` }
          ]}
        />
        {tab === 'findings' && (
          <>
            <div className="search">
              <Icon name="search" size={13} />
              <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter endpoints, routes, secrets…" spellCheck={false} />
            </div>
            <select className="select sm" value={kind} onChange={(e) => setKind(e.target.value as 'all' | JsFindingKind)}>
              <option value="all">All kinds ({counts.all})</option>
              <option value="secret">Secrets ({counts.secret})</option>
              <option value="bucket">Buckets ({counts.bucket})</option>
              <option value="endpoint">Endpoints ({counts.endpoint})</option>
              <option value="graphql">GraphQL ({counts.graphql})</option>
              <option value="route">SPA Routes ({counts.route})</option>
            </select>
            {scoped && (
              <label className="check-sm">
                <input type="checkbox" checked={inScopeOnly} onChange={(e) => setInScopeOnly(e.target.checked)} /> In scope
              </label>
            )}
          </>
        )}
        <span className="grow" />
        <span className="muted small">{report ? `${report.scannedScripts} script${report.scannedScripts === 1 ? '' : 's'} scanned` : ''}</span>
        <button className={`icon-btn sm${busy ? ' spin' : ''}`} onClick={refresh} title="Re-scan captured JS">
          <Icon name="refresh" size={13} />
        </button>
      </div>

      {tab === 'sourcemaps' ? (
        !report?.sourceMaps.length ? (
          <div className="panel-empty">No captured `.map` source maps yet. When a target serves JS source maps, reconstructed files appear here.</div>
        ) : (
          <div className="sm-split">
            <div className="sm-files">
              <div className="pane-title">
                <select
                  className="select sm grow"
                  value={activeMap?.requestId ?? ''}
                  onChange={(e) => {
                    const m = report.sourceMaps.find((x) => x.requestId === e.target.value) ?? null
                    setSelectedMapId(m?.requestId ?? null)
                    setSelectedFile(m?.files[0]?.path ?? null)
                  }}
                >
                  {report.sourceMaps.map((m) => (
                    <option key={m.requestId} value={m.requestId}>
                      {m.host} — {m.url.split('/').pop()} ({m.files.length} files)
                    </option>
                  ))}
                </select>
              </div>
              <div className="mlist">
                {(activeMap?.files ?? []).map((f) => (
                  <div
                    key={f.path}
                    className={`mrow${activeSource?.path === f.path ? ' selected' : ''}`}
                    onClick={() => setSelectedFile(f.path)}
                    {...clickableRowProps(() => setSelectedFile(f.path))}
                    aria-description={f.path}
                  >
                    <span className="mlabel mono small">{f.path}</span>
                    <span className="muted small">{f.content.length} chars</span>
                  </div>
                ))}
              </div>
            </div>
            <div className="pane-scroll">
              {activeSource ? (
                <CodeView text={activeSource.content || '// (sourcesContent not embedded in this map)'} lang="javascript" />
              ) : (
                <div className="panel-empty">Select a source file.</div>
              )}
            </div>
          </div>
        )
      ) : shown.length === 0 ? (
        <div className="panel-empty">
          {report?.scannedScripts
            ? 'No findings match the current filters.'
            : 'Browse the application to capture JS bundles and inline scripts. Endpoints, routes, GraphQL operations, buckets, and potential secrets are extracted passively.'}
        </div>
      ) : (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th style={{ width: 92 }}>Kind</th>
                <th>Discovered Value</th>
                <th style={{ width: 170 }}>Host</th>
                <th>Source / Context</th>
                <th style={{ width: 150 }} />
              </tr>
            </thead>
            <tbody>
              {shown.map((f) => (
                <tr key={f.id}>
                  <td>
                    <span className={`js-kind k-${f.kind}`}>{f.label || KIND_LABEL[f.kind]}</span>
                  </td>
                  <td className="mono" aria-description={f.value}>
                    {f.value}
                  </td>
                  <td className="mono small muted">{f.host}</td>
                  <td className="mono small muted" aria-description={f.snippet ?? f.sourceUrl}>
                    {f.snippet ?? f.sourceUrl}
                  </td>
                  <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                    {(f.kind === 'endpoint' || f.kind === 'route') && (
                      <button
                        className="btn xs"
                        onClick={() =>
                          void createReplayFrom({ method: 'GET', url: buildUrlForFinding(f), headers: [], body: '' }, `From JS: ${f.value.slice(0, 40)}`)
                        }
                        title="Send discovered path to Repeater"
                      >
                        Repeater
                      </button>
                    )}{' '}
                    <button className="btn xs ghost" onClick={() => copyText(f.value, 'Copied')}>
                      Copy
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
