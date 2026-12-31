import { useEffect, useMemo, useState } from 'react'
import { compareResponses, diffLines, snapshotToCompareInput, tryParseJson } from '@shared/diff'
import { formatBytes, formatDuration } from '@shared/format'
import { formatRawRequest } from '@shared/http'
import { hasScope } from '@shared/scope'
import type { AuthzCell, AuthzEntry, AuthzVerdict } from '@shared/authz'
import { useAuthz, authzBypassCount } from '@/authzStore'
import { useUi } from '@/store'
import { createReplayFrom } from '@/replayStore'
import { saveAuthzEntry } from '@/lib/evidence'
import { clickableRowProps } from '@/lib/a11y'
import { Icon } from '@/components/Icon'
import { SideBySide } from './compare/SideBySide'

const VERDICT_LABEL: Record<AuthzVerdict, string> = {
  bypassed: 'Bypassed',
  enforced: 'Enforced',
  inconclusive: 'Inconclusive',
  error: 'Error'
}

const fmtJsonVal = (v: unknown) => (v === undefined ? '—' : JSON.stringify(v))

function ConfigPanel() {
  const { config, setConfig } = useAuthz()
  const { sessions, scope, openSettings } = useUi()
  const scoped = hasScope(scope)

  const statusesJoined = config.detector.enforcedStatuses.join(', ')
  const excludesJoined = config.excludePathPatterns.join(', ')
  const [statusesText, setStatusesText] = useState(statusesJoined)
  const [enforcedRe, setEnforcedRe] = useState(config.detector.enforcedBodyRegex)
  const [bypassRe, setBypassRe] = useState(config.detector.bypassBodyRegex)
  const [tol, setTol] = useState(String(config.detector.lengthTolerancePct))
  const [excludesText, setExcludesText] = useState(excludesJoined)

  // Sync each draft field only when its own persisted value changes so toggling sibling switches never wipes edits.
  useEffect(() => setStatusesText(statusesJoined), [statusesJoined])
  useEffect(() => setEnforcedRe(config.detector.enforcedBodyRegex), [config.detector.enforcedBodyRegex])
  useEffect(() => setBypassRe(config.detector.bypassBodyRegex), [config.detector.bypassBodyRegex])
  useEffect(() => setTol(String(config.detector.lengthTolerancePct)), [config.detector.lengthTolerancePct])
  useEffect(() => setExcludesText(excludesJoined), [excludesJoined])

  const toggleTarget = (target: string | null) => {
    const has = config.testTargets.includes(target)
    const next = has ? config.testTargets.filter((t) => t !== target) : [...config.testTargets, target]
    if (!next.length) return
    void setConfig({ testTargets: next })
  }

  const commitDetector = () => {
    const enforcedStatuses = statusesText
      .split(/[,\s]+/)
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isInteger(n) && n >= 100 && n <= 599)
    const excludePathPatterns = excludesText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
    void setConfig({
      excludePathPatterns,
      detector: {
        ...config.detector,
        enforcedStatuses: enforcedStatuses.length ? enforcedStatuses : [401, 403, 404, 302],
        enforcedBodyRegex: enforcedRe,
        bypassBodyRegex: bypassRe,
        lengthTolerancePct: Math.max(0, Math.min(100, Number(tol) || 0))
      }
    })
  }

  return (
    <div className="az-config">
      {!scoped && (
        <div className="notice" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span>Set a project scope before enabling live Auto-Authz so background requests stay strictly in scope.</span>
          <button className="btn sm primary" onClick={() => openSettings('scope')}>
            Set Scope…
          </button>
        </div>
      )}
      <div className="az-cfg-grid">
        <div className="az-cfg-block">
          <label className="muted small">Browse as (baseline)</label>
          <select
            className="select sm"
            value={config.baselineSessionId ?? ''}
            onChange={(e) => void setConfig({ baselineSessionId: e.target.value || null })}
          >
            <option value="">Any non-target identity</option>
            {sessions.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </div>

        <div className="az-cfg-block grow">
          <label className="muted small">Replay automatically as (targets)</label>
          <div className="az-chips">
            {sessions.map((s) => {
              const on = config.testTargets.includes(s.id)
              return (
                <button
                  key={s.id}
                  className={`az-chip${on ? ' on' : ''}`}
                  onClick={() => toggleTarget(s.id)}
                  title={`Replay in-scope traffic as ${s.name}`}
                >
                  <span className="dot" style={{ background: s.color }} />
                  {s.name}
                </button>
              )
            })}
            <button
              className={`az-chip${config.testTargets.includes(null) ? ' on' : ''}`}
              onClick={() => toggleTarget(null)}
              title="Replay with all cookies and auth headers stripped"
            >
              <span className="dot" style={{ background: '#8b94a5' }} />
              No credentials
            </button>
            <button className="btn xs ghost" onClick={() => openSettings('identities')} title="Configure identities, custom auth headers & token rules">
              <Icon name="settings" size={11} /> Identities…
            </button>
          </div>
        </div>
      </div>

      <div className="az-cfg-grid">
        <div className="az-cfg-block">
          <label className="muted small">Enforced statuses</label>
          <input className="input mono sm" value={statusesText} spellCheck={false} onChange={(e) => setStatusesText(e.target.value)} onBlur={commitDetector} />
        </div>
        <div className="az-cfg-block">
          <label className="muted small">Enforced body regex</label>
          <input
            className="input mono sm"
            value={enforcedRe}
            placeholder="unauthorized|forbidden|sign in"
            spellCheck={false}
            onChange={(e) => setEnforcedRe(e.target.value)}
            onBlur={commitDetector}
          />
        </div>
        <div className="az-cfg-block">
          <label className="muted small">Bypass body regex</label>
          <input
            className="input mono sm"
            value={bypassRe}
            placeholder="optional sensitive match"
            spellCheck={false}
            onChange={(e) => setBypassRe(e.target.value)}
            onBlur={commitDetector}
          />
        </div>
        <div className="az-cfg-block" style={{ width: 90, flex: 'none' }}>
          <label className="muted small">Size tol. %</label>
          <input className="input mono sm" value={tol} onChange={(e) => setTol(e.target.value)} onBlur={commitDetector} />
        </div>
        <div className="az-cfg-block">
          <label className="muted small">Exclude paths</label>
          <input className="input mono sm" value={excludesText} spellCheck={false} onChange={(e) => setExcludesText(e.target.value)} onBlur={commitDetector} />
        </div>
        <label className="check-sm" style={{ alignSelf: 'flex-end', paddingBottom: 4 }} title="Skip re-testing the same METHOD + path">
          <input type="checkbox" checked={config.deduplicate} onChange={(e) => void setConfig({ deduplicate: e.target.checked })} />
          Deduplicate
        </label>
      </div>
    </div>
  )
}

function EntryDetail({ entry }: { entry: AuthzEntry }) {
  const retest = useAuthz((s) => s.retest)
  const [cellIndex, setCellIndex] = useState(0)
  const [tab, setTab] = useState<'diff' | 'baseline' | 'target'>('diff')
  const safeCellIndex = cellIndex < entry.cells.length ? cellIndex : 0
  const cell: AuthzCell | undefined = entry.cells[safeCellIndex]

  useEffect(() => {
    // Default to the first bypassed cell if present.
    const idx = entry.cells.findIndex((c) => c.verdict === 'bypassed')
    setCellIndex(idx >= 0 ? idx : 0)
  }, [entry.id]) // eslint-disable-line react-hooks/exhaustive-deps

  const diff = useMemo(() => {
    if (!cell?.response || !entry.baselineResponse) return null
    return compareResponses(snapshotToCompareInput(entry.baselineResponse, 0), snapshotToCompareInput(cell.response, cell.durationMs))
  }, [entry.baselineResponse, cell])

  const textOps = useMemo(() => {
    if (!cell?.response || !entry.baselineResponse) return null
    const a = entry.baselineResponse.body
    const b = cell.response.body
    if (tryParseJson(a).ok && tryParseJson(b).ok) {
      return diffLines(JSON.stringify(JSON.parse(a), null, 2).split('\n'), JSON.stringify(JSON.parse(b), null, 2).split('\n'))
    }
    return diffLines(a.split('\n'), b.split('\n'))
  }, [entry.baselineResponse, cell])

  return (
    <div className="az-detail">
      <div className="az-detail-head">
        <span className={`c-method m-${entry.method.toLowerCase()}`}>{entry.method}</span>
        <span className="mono small grow" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} aria-description={entry.url}>
          {entry.url}
        </span>
        <button className="btn sm" onClick={() => void retest(entry.id)} title="Replay this request again with current Authz targets">
          <Icon name="refresh" size={11} /> Retest
        </button>
        <button
          className="btn sm"
          onClick={() => void createReplayFrom(cell?.request ?? entry.baselineRequest, `${entry.method} ${entry.path}`)}
          title="Open the selected target request in Repeater"
        >
          <Icon name="repeat" size={11} /> Repeater
        </button>
        <button className="btn sm primary" onClick={() => saveAuthzEntry(entry)} title="Save baseline and test results to a Finding">
          <Icon name="flag" size={11} /> Save to Finding…
        </button>
      </div>

      <div className="az-detail-bar">
        <div className="az-target-tabs">
          {entry.cells.map((c, idx) => (
            <button key={`${c.targetId ?? 'anon'}:${idx}`} className={`az-target-tab${idx === safeCellIndex ? ' on' : ''}`} onClick={() => setCellIndex(idx)}>
              <span className="dot" style={{ background: c.targetColor }} />
              <span>{c.targetName}</span>
              <span className={`az-pill ${c.verdict}`}>{c.status ?? 'ERR'} · {VERDICT_LABEL[c.verdict]}</span>
            </button>
          ))}
        </div>
        <span className="grow" />
        <div className="seg">
          <button className={`btn xs${tab === 'diff' ? ' on' : ''}`} onClick={() => setTab('diff')}>Compare</button>
          <button className={`btn xs${tab === 'baseline' ? ' on' : ''}`} onClick={() => setTab('baseline')}>Baseline</button>
          <button className={`btn xs${tab === 'target' ? ' on' : ''}`} onClick={() => setTab('target')}>Target</button>
        </div>
      </div>

      <div className="az-detail-body">
        {cell && (
          <div className="az-reason-bar">
            <span className={`az-pill ${cell.verdict}`}>{VERDICT_LABEL[cell.verdict]}</span>
            <span className="small">{cell.reason}</span>
            <span className="grow" />
            <span className="muted small mono">
              Baseline: {entry.baselineStatus} ({formatBytes(entry.baselineSize)}) → {cell.targetName}: {cell.status ?? 'ERR'} ({cell.size !== undefined ? formatBytes(cell.size) : '—'}) · {formatDuration(cell.durationMs)}
            </span>
          </div>
        )}

        {tab === 'diff' && cell && (
          <div className="az-diff-wrap">
            {!cell.response ? (
              <div className="notice err">{cell.error ?? 'Target request failed.'}</div>
            ) : !entry.baselineResponse ? (
              <div className="notice">Baseline response body was not cached in memory. Inspect the Target tab or Retest to inspect full response.</div>
            ) : diff?.body.kind === 'identical' ? (
              <div className="notice">Responses are identical ({cell.response.status}, {formatBytes(cell.response.size)}).</div>
            ) : diff?.body.kind === 'json' ? (
              <div className="json-changes selectable">
                {diff.body.changes.map((c, i) => (
                  <div key={i} className={`jc ${c.kind}`}>
                    <div className="jp"><span className={`tag ${c.kind}`}>{c.kind}</span> <span className="mono">{c.path}</span></div>
                    {c.kind !== 'added' && <div className="jv old"><span className="who">Base</span> <span className="mono">{fmtJsonVal(c.before)}</span></div>}
                    {c.kind !== 'removed' && <div className="jv new"><span className="who">Test</span> <span className="mono">{fmtJsonVal(c.after)}</span></div>}
                  </div>
                ))}
              </div>
            ) : textOps ? (
              <SideBySide ops={textOps} leftLabel={entry.baselineSessionName} rightLabel={cell.targetName} />
            ) : null}
          </div>
        )}

        {tab === 'baseline' && (
          <div className="az-raw-split">
            <div className="az-raw-pane">
              <div className="sec-title">Baseline Request ({entry.baselineSessionName})</div>
              <pre className="code selectable">{formatRawRequest(entry.baselineRequest)}</pre>
            </div>
            <div className="az-raw-pane">
              <div className="sec-title">Baseline Response ({entry.baselineStatus})</div>
              <pre className="code selectable">
                {entry.baselineResponse
                  ? `${entry.baselineResponse.headers.map(([k, v]) => `${k}: ${v}`).join('\n')}\n\n${entry.baselineResponse.body}`
                  : '(Response body unavailable)'}
              </pre>
            </div>
          </div>
        )}

        {tab === 'target' && cell && (
          <div className="az-raw-split">
            <div className="az-raw-pane">
              <div className="sec-title">Target Request ({cell.targetName})</div>
              <pre className="code selectable">{formatRawRequest(cell.request)}</pre>
            </div>
            <div className="az-raw-pane">
              <div className="sec-title">Target Response ({cell.status ?? cell.error ?? 'error'})</div>
              <pre className="code selectable">
                {cell.response
                  ? `${cell.response.headers.map(([k, v]) => `${k}: ${v}`).join('\n')}\n\n${cell.response.body}`
                  : (cell.error ?? '(No response)')}
              </pre>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

/** Live background Auto-Authz ("Autorize") workspace. */
export function AuthzView() {
  const { config, entries, activeCount, selectedId, select, toggle, clear } = useAuthz()
  const siteFilter = useUi((s) => s.siteFilter)
  const [filter, setFilter] = useState<'all' | AuthzVerdict>('all')
  const [query, setQuery] = useState('')
  const [showConfig, setShowConfig] = useState(entries.length === 0)

  const counts = useMemo(() => {
    const c = { all: entries.length, bypassed: 0, inconclusive: 0, enforced: 0, error: 0 }
    for (const e of entries) c[e.overall]++
    return c
  }, [entries])

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase()
    return entries.filter((e) => {
      if (siteFilter && e.host !== siteFilter) return false
      if (filter !== 'all' && e.overall !== filter) return false
      if (q && !`${e.method} ${e.url} ${e.cells.map((c) => `${c.targetName} ${c.reason}`).join(' ')}`.toLowerCase().includes(q)) return false
      return true
    })
  }, [entries, siteFilter, filter, query])

  const selected = visible.find((e) => e.id === selectedId) ?? visible[0] ?? null
  const bypasses = authzBypassCount(entries)

  return (
    <div className="authz-view">
      <div className="az-bar">
        <button className={`tb-toggle${config.enabled ? ' az-live' : ''}`} onClick={() => void toggle()} title="Automatically replay in-scope browser requests as lower-privileged identities">
          <span className={`dot${config.enabled ? ' live' : ' off'}`} />
          {config.enabled ? 'Auto-Authz On' : 'Auto-Authz Off'}
        </button>
        {activeCount > 0 && (
          <span className="muted small" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <span className="spinner" style={{ width: 10, height: 10 }} /> {activeCount} running
          </span>
        )}
        <div className="seg" role="group" aria-label="Verdict filter">
          <button className={`btn xs${filter === 'all' ? ' on' : ''}`} onClick={() => setFilter('all')}>
            All {counts.all}
          </button>
          <button className={`btn xs${filter === 'bypassed' ? ' on' : ''}`} onClick={() => setFilter('bypassed')}>
            Bypassed {counts.bypassed}
          </button>
          <button className={`btn xs${filter === 'inconclusive' ? ' on' : ''}`} onClick={() => setFilter('inconclusive')}>
            Inconclusive {counts.inconclusive}
          </button>
          <button className={`btn xs${filter === 'enforced' ? ' on' : ''}`} onClick={() => setFilter('enforced')}>
            Enforced {counts.enforced}
          </button>
          {counts.error > 0 && (
            <button className={`btn xs${filter === 'error' ? ' on' : ''}`} onClick={() => setFilter('error')}>
              Error {counts.error}
            </button>
          )}
        </div>
        <input
          className="input sm grow"
          value={query}
          placeholder="Filter URL, method, identity…"
          spellCheck={false}
          onChange={(e) => setQuery(e.target.value)}
        />
        <button className={`btn sm${showConfig ? ' on' : ''}`} onClick={() => setShowConfig((v) => !v)}>
          <Icon name="settings" size={12} /> Configure
        </button>
        <button className="btn sm ghost" disabled={!entries.length} onClick={() => void clear()} title="Clear Auto-Authz results">
          Clear
        </button>
      </div>

      {showConfig && <ConfigPanel />}

      {entries.length === 0 ? (
        <div className="panel-empty">
          <div style={{ maxWidth: 440 }}>
            <p style={{ color: 'var(--text)', margin: '0 0 6px' }}>Live Authorization Matrix (Auto-Authz)</p>
            <p className="muted" style={{ margin: '0 0 12px', lineHeight: 1.55 }}>
              Browse normally as a privileged identity (e.g. <b>Admin</b> or <b>Alice</b>). While <b>Auto-Authz</b> is on, Wirestoat automatically
              replays every in-scope API request in the background as your selected test identities and flags potential IDORs / broken access controls.
              You can also right-click any request in Traffic → <b>Test in Auto-Authz</b>.
            </p>
            {bypasses === 0 && !config.enabled && (
              <button className="btn primary" onClick={() => void toggle()}>
                Enable Auto-Authz
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="az-split">
          <div className="table-wrap az-table-wrap">
            <table className="data-table clickable-rows">
              <thead>
                <tr>
                  <th style={{ width: 64 }}>Method</th>
                  <th>Endpoint</th>
                  <th style={{ width: 120 }}>Baseline</th>
                  <th>Test Identities</th>
                  <th style={{ width: 105 }}>Verdict</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((e) => (
                  <tr key={e.id} className={selected?.id === e.id ? 'selected' : ''} onClick={() => select(e.id)} {...clickableRowProps(() => select(e.id))}>
                    <td>
                      <span className={`c-method m-${e.method.toLowerCase()}`}>{e.method}</span>
                    </td>
                    <td className="mono" aria-description={e.url}>
                      <span className="muted">{e.host}</span>
                      {e.path}
                    </td>
                    <td className="mono small">
                      {e.baselineStatus} <span className="muted">({formatBytes(e.baselineSize)})</span>
                    </td>
                    <td>
                      <div className="az-cell-badges">
                        {e.cells.map((c, idx) => (
                          <span key={idx} className={`az-pill ${c.verdict}`} title={`${c.targetName}: ${c.reason}`}>
                            <span className="dot" style={{ background: c.targetColor, width: 6, height: 6 }} />
                            {c.targetName}: {c.status ?? 'ERR'}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td>
                      <span className={`az-pill ${e.overall}`}>{VERDICT_LABEL[e.overall]}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {selected && <EntryDetail entry={selected} />}
        </div>
      )}
    </div>
  )
}
