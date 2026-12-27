import { useEnv } from '@/envStore'
import { VAR_NAME_RE, type EnvVar } from '@shared/env'
import { useRules } from '@/rulesStore'
import { randomId } from '@/lib/id'
import { isResponseAction, RULE_PRESETS, type Rule, type RuleAction, type RuleActionType } from '@shared/rules'
import { DEFAULT_IDENTITY_CONFIG, type BodyQueryAuthRule, type CrossOriginAuthMap, type IdentityConfig } from '@shared/identity'
import { DEFAULT_OAST_CONFIG, type OastConfig } from '@shared/oast'
import { useProxy } from '@/proxyStore'
import { applyDensity, applyTheme, loadDensity, loadTheme, type Density, type ThemeMode } from '@/lib/theme'
import type { NetworkSettings as NetworkSettingsModel } from '@shared/types'
import { DEFAULT_NETWORK_SETTINGS } from '@shared/importExport'
import { formatBytes } from '@shared/format'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useUi, type SettingsSection } from '@/store'
import { isInScope } from '@shared/scope'
import { currentHost } from '@/lib/actions'
import { saveSession } from '@/lib/evidence'
import { addSessionToNote } from '@/lib/noteLinks'
import { applyAppSnapshot } from '@/lib/snapshot'
import { ipcMessage } from '@/replayStore'
import { useOverlay } from './Menu'
import { Icon } from './Icon'

const SECTIONS: Array<{ id: SettingsSection; label: string; hint: string }> = [
  { id: 'scope', label: 'Scope', hint: 'Hosts, paths, and regex targets' },
  { id: 'identities', label: 'Identities', hint: 'Isolated browser profiles' },
  { id: 'environment', label: 'Environment', hint: '{{variables}} for requests' },
  { id: 'rules', label: 'Rules', hint: 'Rewrite outgoing & live requests' },
  { id: 'network', label: 'Network', hint: 'Upstream proxy, TLS, HTTP/2' },
  { id: 'oast', label: 'OAST', hint: 'BYO callback / webhook monitor' },
  { id: 'appearance', label: 'Appearance', hint: 'Theme and density' },
  { id: 'project', label: 'Project', hint: 'Name and local data' }
]

function ScopeSettings() {
  const { scope, setScope } = useUi()
  const [pattern, setPattern] = useState('')
  const [kind, setKind] = useState<'include' | 'exclude'>('include')
  const api = window.tracebit
  const host = currentHost()
  const suggest = host && !isInScope(scope, `http://${host}/`) ? host : null

  const add = (p: string, k: 'include' | 'exclude') => {
    if (!p.trim()) return
    void api.scope.add(p, k).then(setScope)
    setPattern('')
  }

  return (
    <>
      <p className="muted">
        A request is <b>in scope</b> when its URL matches an include rule and no exclude rule. Supports hosts (<code>*.example.com</code>),
        ports (<code>example.com:8443</code>), paths (<code>*.example.com/api/*</code>, <code>https://example.com/logout*</code>), and regex
        (<code>re:^https://api\.example\.com/v[12]/</code>).
      </p>
      <div className="set-list">
        {scope.length === 0 && <div className="muted pad">No rules yet — every request is treated as unscoped.</div>}
        {scope.map((r) => (
          <div key={r.id} className="set-row">
            <input type="checkbox" checked={r.enabled} onChange={(e) => void api.scope.update({ ...r, enabled: e.target.checked }).then(setScope)} title="Enabled" />
            <span className={`scope-kind ${r.kind}`}>{r.kind === 'include' ? 'Include' : 'Exclude'}</span>
            <span className="mono grow">{r.pattern}</span>
            <button className="icon-btn sm" onClick={() => void api.scope.remove(r.id).then(setScope)} aria-label="Remove rule" title="Remove rule">
              <Icon name="trash" size={12} />
            </button>
          </div>
        ))}
      </div>
      <form
        className="set-add"
        onSubmit={(e) => {
          e.preventDefault()
          add(pattern, kind)
        }}
      >
        <select className="select" value={kind} onChange={(e) => setKind(e.target.value as 'include' | 'exclude')}>
          <option value="include">Include</option>
          <option value="exclude">Exclude</option>
        </select>
        <input className="input grow" value={pattern} onChange={(e) => setPattern(e.target.value)} placeholder="*.example.com  or  *.example.com/logout*  or  re:^https://..." spellCheck={false} data-initial-focus />
        <button className="btn primary sm" type="submit" disabled={!pattern.trim()}>Add rule</button>
      </form>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
        {suggest && (
          <button className="btn sm suggest" style={{ marginTop: 0 }} onClick={() => add(suggest, 'include')}>
            <Icon name="plus" size={11} /> Include current site <span className="mono">{suggest}</span>
          </button>
        )}
        {host && (
          <button className="btn sm ghost" onClick={() => add(`${host}/logout*`, 'exclude')} title="Keep logout routes out of active testing">
            Exclude <span className="mono">{host}/logout*</span>
          </button>
        )}
      </div>
    </>
  )
}

function IdentitySettings() {
  const { sessions, tabs, setSessions, notify } = useUi()
  const [name, setName] = useState('')
  const [ephemeral, setEphemeral] = useState(false)
  const [showAdvanced, setShowAdvanced] = useState(false)
  const [savedCfg, setSavedCfg] = useState<IdentityConfig>(DEFAULT_IDENTITY_CONFIG)
  const [cfg, setCfg] = useState<IdentityConfig>(DEFAULT_IDENTITY_CONFIG)
  const [customHeadersText, setCustomHeadersText] = useState('')
  const api = window.tracebit

  useEffect(() => {
    let live = true
    void api.identity.getConfig().then((c) => {
      if (!live) return
      setSavedCfg(c)
      setCfg(c)
      setCustomHeadersText(c.customAuthHeaders.join(', '))
      if (c.customAuthHeaders.length || c.crossOriginMaps.length || c.bodyQueryRules.length) setShowAdvanced(true)
    })
    return () => {
      live = false
    }
  }, [api])

  const nextCfg: IdentityConfig = {
    ...cfg,
    customAuthHeaders: customHeadersText
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  }
  const cfgDirty = JSON.stringify(nextCfg) !== JSON.stringify(savedCfg)

  const saveCfg = async () => {
    try {
      const saved = await api.identity.setConfig(nextCfg)
      setSavedCfg(saved)
      setCfg(saved)
      setCustomHeadersText(saved.customAuthHeaders.join(', '))
      notify('Identity credential rules saved')
    } catch (e) {
      notify(ipcMessage(e))
    }
  }

  const patchMap = (i: number, fn: (m: CrossOriginAuthMap) => CrossOriginAuthMap) =>
    setCfg({ ...cfg, crossOriginMaps: cfg.crossOriginMaps.map((m, j) => (j === i ? fn(m) : m)) })
  const patchBq = (i: number, fn: (r: BodyQueryAuthRule) => BodyQueryAuthRule) =>
    setCfg({ ...cfg, bodyQueryRules: cfg.bodyQueryRules.map((r, j) => (j === i ? fn(r) : r)) })

  return (
    <>
      <p className="muted">
        Each identity is a separate browser profile — its own cookies, local storage, IndexedDB and cache. Log in as a different user in each one to
        test authorization. Deleting an identity closes its tabs and erases its data.
      </p>
      <div className="set-list">
        {sessions.map((s) => {
          const open = tabs.filter((t) => t.sessionId === s.id).length
          return (
            <div key={s.id} className="set-row">
              <span className="dot" style={{ background: s.color }} />
              <span className="grow">{s.name}</span>
              {s.ephemeral && <span className="tag">ephemeral</span>}
              <span className="muted small">{open ? `${open} tab${open === 1 ? '' : 's'}` : ''}</span>
              <button className="btn sm ghost" onClick={() => saveSession(s)} title="Record this identity as evidence on a finding">
                Add to Finding…
              </button>
              <button className="btn sm ghost" onClick={() => addSessionToNote(s)} title="Link this identity from a note">
                Add to Note…
              </button>
              <button className="btn sm danger" disabled={sessions.length <= 1} onClick={() => void api.session.remove(s.id).then(setSessions)}>
                Delete
              </button>
            </div>
          )
        })}
      </div>
      <form
        className="set-add"
        onSubmit={(e) => {
          e.preventDefault()
          if (!name.trim()) return
          void api.session.create(name.trim(), ephemeral).then((s) => {
            setSessions([...useUi.getState().sessions, s])
            notify(`Identity “${s.name}” created`)
          })
          setName('')
        }}
      >
        <input className="input grow" value={name} onChange={(e) => setName(e.target.value)} placeholder="New identity, e.g. Alice, Admin, Anonymous" spellCheck={false} />
        <label className="check-sm" title="Wiped when Tracebit quits">
          <input type="checkbox" checked={ephemeral} onChange={(e) => setEphemeral(e.target.checked)} /> Ephemeral
        </label>
        <button className="btn primary sm" type="submit" disabled={!name.trim()}>Create</button>
      </form>

      <div className="id-adv-toggle">
        <button className="btn sm ghost" onClick={() => setShowAdvanced((v) => !v)}>
          <Icon name="chevron" size={11} /> {showAdvanced ? 'Hide' : 'Show'} custom auth headers, cross-origin mapping &amp; token rules
        </button>
      </div>
      {showAdvanced && (
        <div className="id-adv">
          <label className="field-row">
            <span>Auth headers</span>
            <input
              className="input mono grow"
              value={customHeadersText}
              placeholder="X-Tenant-Token, X-Org-Secret (comma-separated)"
              spellCheck={false}
              onChange={(e) => setCustomHeadersText(e.target.value)}
            />
          </label>
          <div className="id-subhead">
            <span className="muted small">Cross-origin auth header mapping (reuse headers captured on one origin for another)</span>
            <button
              className="btn xs ghost"
              onClick={() => setCfg({ ...cfg, crossOriginMaps: [...cfg.crossOriginMaps, { id: randomId(), fromOrigin: '', toOrigin: '' }] })}
            >
              <Icon name="plus" size={10} /> Add map
            </button>
          </div>
          {cfg.crossOriginMaps.map((m, i) => (
            <div className="rule-action" key={m.id}>
              <input
                className="input mono"
                value={m.fromOrigin}
                placeholder="https://app.example.com"
                spellCheck={false}
                onChange={(e) => patchMap(i, (x) => ({ ...x, fromOrigin: e.target.value }))}
              />
              <span className="muted small" style={{ width: 'auto' }}>→</span>
              <input
                className="input mono"
                value={m.toOrigin}
                placeholder="https://api.example.com"
                spellCheck={false}
                onChange={(e) => patchMap(i, (x) => ({ ...x, toOrigin: e.target.value }))}
              />
              <button className="icon-btn sm" aria-label="Remove mapping" onClick={() => setCfg({ ...cfg, crossOriginMaps: cfg.crossOriginMaps.filter((_, j) => j !== i) })}>
                <Icon name="close" size={11} />
              </button>
            </div>
          ))}

          <div className="id-subhead">
            <span className="muted small">Body / query token replacement (replace or strip non-header credentials in Replay As &amp; Auto-Authz)</span>
            <button
              className="btn xs ghost"
              onClick={() => setCfg({ ...cfg, bodyQueryRules: [...cfg.bodyQueryRules, { id: randomId(), location: 'query', key: '', values: {} }] })}
            >
              <Icon name="plus" size={10} /> Add token rule
            </button>
          </div>
          {cfg.bodyQueryRules.map((r, i) => (
            <div className="rule-card" key={r.id}>
              <div className="rule-action">
                <select
                  className="select sm"
                  value={r.location}
                  onChange={(e) => patchBq(i, (x) => ({ ...x, location: e.target.value as BodyQueryAuthRule['location'] }))}
                >
                  <option value="query">Query param</option>
                  <option value="json">JSON dot-path</option>
                  <option value="form">Form field</option>
                </select>
                <input
                  className="input mono grow"
                  value={r.key}
                  placeholder={r.location === 'json' ? 'auth.token' : 'access_token'}
                  spellCheck={false}
                  onChange={(e) => patchBq(i, (x) => ({ ...x, key: e.target.value }))}
                />
                <button className="icon-btn sm" aria-label="Remove token rule" onClick={() => setCfg({ ...cfg, bodyQueryRules: cfg.bodyQueryRules.filter((_, j) => j !== i) })}>
                  <Icon name="close" size={11} />
                </button>
              </div>
              <div className="id-bq-values">
                {sessions.map((s) => (
                  <label className="field-row" key={s.id}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                      <span className="dot" style={{ background: s.color }} />
                      {s.name}
                    </span>
                    <input
                      className="input mono grow"
                      value={r.values[s.id] ?? ''}
                      placeholder="Replacement value (blank = strip)"
                      spellCheck={false}
                      onChange={(e) => patchBq(i, (x) => ({ ...x, values: { ...x.values, [s.id]: e.target.value } }))}
                    />
                  </label>
                ))}
              </div>
            </div>
          ))}
          <div className="env-actions">
            <span className="grow" />
            <button className="btn sm primary" disabled={!cfgDirty} onClick={() => void saveCfg()}>
              Save credential rules
            </button>
          </div>
        </div>
      )}
    </>
  )
}

function ProjectSettings() {
  const { project, projects, setProjects, openDialog, notify } = useUi()
  const [name, setName] = useState(project?.name ?? '')
  useEffect(() => setName(project?.name ?? ''), [project?.name])
  if (!project) return null
  return (
    <>
      <p className="muted">
        A project keeps its scope, identities, captured request metadata and Repeater history in a local database on this computer. Nothing is
        uploaded.
      </p>
      <form
        className="set-add"
        onSubmit={(e) => {
          e.preventDefault()
          if (name.trim() && name.trim() !== project.name) void window.tracebit.project.rename(project.id, name.trim()).then((p) => (setProjects(p), notify('Project renamed')))
        }}
      >
        <label className="set-label">Name</label>
        <input className="input grow" value={name} onChange={(e) => setName(e.target.value)} spellCheck={false} />
        <button className="btn sm" type="submit" disabled={!name.trim() || name.trim() === project.name}>Rename</button>
      </form>
      <div className="set-row">
        <div className="grow">
          <div>Export / import</div>
          <div className="muted small">Save this project to a file, or import one as a new project. Captured auth headers are not exported.</div>
        </div>
        <button
          className="btn sm"
          onClick={() => void window.tracebit.project.export().then((r) => r && notify(`Exported to ${r.path}`)).catch((e) => notify(ipcMessage(e)))}
        >
          Export…
        </button>
        <button
          className="btn sm"
          onClick={() =>
            void window.tracebit.project
              .import()
              .then((s) => s && (applyAppSnapshot(s), notify('Project imported')))
              .catch((e) => notify(ipcMessage(e)))
          }
        >
          Import…
        </button>
      </div>
      <div className="set-danger">
        <div className="grow">
          <div>Delete this project</div>
          <div className="muted small">Removes its captured traffic, scope and Repeater history.</div>
        </div>
        <button className="btn sm danger" disabled={projects.length <= 1} onClick={() => openDialog({ kind: 'deleteProject' })} title={projects.length <= 1 ? 'The last project cannot be deleted' : ''}>
          Delete…
        </button>
      </div>
    </>
  )
}

function EnvironmentSettings() {
  const { vars, save } = useEnv()
  const [rows, setRows] = useState(vars)
  useEffect(() => setRows(vars), [vars])
  const bad = rows.filter((r) => r.name && !VAR_NAME_RE.test(r.name.trim()))
  const dirty = JSON.stringify(rows) !== JSON.stringify(vars)
  const set = (i: number, patch: Partial<EnvVar>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)))
  return (
    <>
      <p className="muted small" style={{ marginTop: 0 }}>
        Use <code>{'{{name}}'}</code> anywhere in a Repeater or Intruder request (URL, headers, body). Values are substituted when the request is sent; the
        sent request is what History records. A request using an undefined variable is not sent.
      </p>
      <div className="env-rows">
        {rows.map((r, i) => (
          <div className="env-row" key={i}>
            <input type="checkbox" checked={r.enabled} onChange={(e) => set(i, { enabled: e.target.checked })} aria-label="Enabled" />
            <input className={`input mono${bad.includes(r) ? ' invalid' : ''}`} value={r.name} placeholder="base_url" spellCheck={false} onChange={(e) => set(i, { name: e.target.value })} />
            <input className="input mono" value={r.value} placeholder="https://api.example.com" spellCheck={false} onChange={(e) => set(i, { value: e.target.value })} />
            <button className="icon-btn sm" aria-label="Remove variable" onClick={() => setRows(rows.filter((_, j) => j !== i))}>
              <Icon name="close" size={11} />
            </button>
          </div>
        ))}
      </div>
      <div className="env-actions">
        <button className="btn sm ghost" onClick={() => setRows([...rows, { name: '', value: '', enabled: true }])}>
          <Icon name="plus" size={11} /> Add variable
        </button>
        <span className="grow" />
        {bad.length > 0 && <span className="small" style={{ color: 'var(--warn)' }}>Names: letters, digits, _ . - only</span>}
        <button className="btn sm primary" disabled={!dirty || bad.length > 0} onClick={() => void save(rows.filter((r) => r.name.trim()))}>
          Save
        </button>
      </div>
    </>
  )
}

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']

function RulesSettings() {
  const { rules, save } = useRules()
  const [list, setList] = useState(rules)
  useEffect(() => setList(rules), [rules])
  const dirty = JSON.stringify(list) !== JSON.stringify(rules)
  const patch = (i: number, fn: (r: Rule) => Rule) => setList(list.map((r, j) => (j === i ? fn(r) : r)))
  const add = () =>
    setList([...list, { id: randomId(), name: `Rule ${list.length + 1}`, enabled: true, live: false, match: { host: '', pathContains: '', methods: [] }, actions: [{ type: 'setHeader', name: '', value: '' }] }])
  const addPreset = (build: (id: string) => Rule) => setList([...list, build(randomId())])

  return (
    <>
      <p className="muted small" style={{ marginTop: 0 }}>
        Rules rewrite requests sent from <b>Repeater, Replay As, Intruder, and Automate</b> (headers, URLs, request bodies). Enable <b>Live</b> to
        also rewrite the browser's own traffic in flight — including response headers and response bodies.
      </p>
      <div className="rule-presets">
        <span className="muted small">Presets:</span>
        {RULE_PRESETS.map((p) => (
          <button key={p.id} className="btn xs ghost" title={p.description} onClick={() => addPreset(p.build)}>
            <Icon name="plus" size={10} /> {p.label}
          </button>
        ))}
      </div>
      <div className="rules-list">
        {list.map((r, i) => (
          <div className={`rule-card${r.enabled ? '' : ' off'}`} key={r.id}>
            <div className="rule-head">
              <input type="checkbox" checked={r.enabled} onChange={(e) => patch(i, (x) => ({ ...x, enabled: e.target.checked }))} aria-label="Enabled" />
              <input className="input" value={r.name} spellCheck={false} onChange={(e) => patch(i, (x) => ({ ...x, name: e.target.value }))} />
              <label className="check-sm" title="Also apply this rule to the browser's own live traffic (required for response actions)">
                <input type="checkbox" checked={r.live} onChange={(e) => patch(i, (x) => ({ ...x, live: e.target.checked }))} />
                Live
              </label>
              <button className="icon-btn sm" aria-label="Delete rule" onClick={() => setList(list.filter((_, j) => j !== i))}><Icon name="trash" size={13} /></button>
            </div>
            <div className="rule-match">
              <span className="muted small">If</span>
              <input className="input mono" placeholder="host  *.example.com" value={r.match.host} spellCheck={false} onChange={(e) => patch(i, (x) => ({ ...x, match: { ...x.match, host: e.target.value } }))} />
              <input className="input mono" placeholder="path contains  /api/" value={r.match.pathContains} spellCheck={false} onChange={(e) => patch(i, (x) => ({ ...x, match: { ...x.match, pathContains: e.target.value } }))} />
              <select className="select sm" value={r.match.methods[0] ?? ''} onChange={(e) => patch(i, (x) => ({ ...x, match: { ...x.match, methods: e.target.value ? [e.target.value] : [] } }))} aria-label="Method">
                <option value="">Any method</option>
                {METHODS.map((m) => <option key={m} value={m}>{m}</option>)}
              </select>
            </div>
            {r.actions.map((a, ai) => {
              const setAction = (fn: (x: RuleAction) => RuleAction) =>
                patch(i, (x) => {
                  const nextActions = x.actions.map((y, k) => (k === ai ? fn(y) : y))
                  const needsLive = nextActions.some(isResponseAction)
                  return { ...x, live: needsLive ? true : x.live, actions: nextActions }
                })
              const isReplace = a.type === 'rewriteUrl' || a.type === 'replaceRequestBody' || a.type === 'replaceResponseBody'
              const isRemove = a.type === 'removeHeader' || a.type === 'removeResponseHeader'
              return (
                <div className="rule-action" key={ai}>
                  <span className="muted small">then</span>
                  <select
                    className="select sm"
                    value={a.type}
                    onChange={(e) => setAction((x) => ({ ...x, type: e.target.value as RuleActionType }))}
                  >
                    <optgroup label="Request">
                      <option value="setHeader">Set req header</option>
                      <option value="removeHeader">Remove req header</option>
                      <option value="rewriteUrl">Rewrite URL</option>
                      <option value="replaceRequestBody">Replace req body</option>
                    </optgroup>
                    <optgroup label="Response (Live)">
                      <option value="setResponseHeader">Set res header</option>
                      <option value="removeResponseHeader">Remove res header</option>
                      <option value="replaceResponseBody">Replace res body</option>
                    </optgroup>
                  </select>
                  <input
                    className="input mono"
                    placeholder={isReplace ? (a.regex ? 'Regex pattern' : 'Find text') : 'Header'}
                    value={a.name}
                    spellCheck={false}
                    onChange={(e) => setAction((x) => ({ ...x, name: e.target.value }))}
                  />
                  {!isRemove && (
                    <input
                      className="input mono"
                      placeholder={isReplace ? 'Replace with ({{vars}})' : 'Value ({{vars}})'}
                      value={a.value}
                      spellCheck={false}
                      onChange={(e) => setAction((x) => ({ ...x, value: e.target.value }))}
                    />
                  )}
                  {isReplace && (
                    <label className="check-sm" title="Use regular expression">
                      <input type="checkbox" checked={!!a.regex} onChange={(e) => setAction((x) => ({ ...x, regex: e.target.checked || undefined }))} />
                      Re
                    </label>
                  )}
                  <button className="icon-btn sm" aria-label="Remove action" onClick={() => patch(i, (x) => ({ ...x, actions: x.actions.filter((_, k) => k !== ai) }))}><Icon name="close" size={11} /></button>
                </div>
              )
            })}
            <button className="btn sm ghost" onClick={() => patch(i, (x) => ({ ...x, actions: [...x.actions, { type: 'setHeader', name: '', value: '' }] }))}>
              <Icon name="plus" size={11} /> Add action
            </button>
          </div>
        ))}
      </div>
      <div className="env-actions">
        <button className="btn sm ghost" onClick={add}><Icon name="plus" size={11} /> Add rule</button>
        <span className="grow" />
        <button className="btn sm primary" disabled={!dirty} onClick={() => void save(list)}>Save</button>
      </div>
    </>
  )
}

function NetworkSettingsPanel() {
  const notify = useUi((s) => s.notify)
  const proxy = useProxy()
  const [saved, setSaved] = useState<NetworkSettingsModel>(DEFAULT_NETWORK_SETTINGS)
  const [draft, setDraft] = useState<NetworkSettingsModel>(DEFAULT_NETWORK_SETTINGS)
  const [cacheStats, setCacheStats] = useState<{ count: number; bytes: number }>({ count: 0, bytes: 0 })
  const [proxyHost, setProxyHost] = useState(proxy.host)
  const [proxyPort, setProxyPort] = useState(String(proxy.port))
  const [mitmTls, setMitmTls] = useState(proxy.mitmTls)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    setProxyHost(proxy.host)
    setProxyPort(String(proxy.port))
    setMitmTls(proxy.mitmTls)
  }, [proxy.host, proxy.port, proxy.mitmTls])

  useEffect(() => {
    let live = true
    void Promise.all([window.tracebit.network.get(), window.tracebit.network.bodyCacheStats()]).then(([s, st]) => {
      if (!live) return
      setSaved(s)
      setDraft(s)
      setCacheStats(st)
      setLoading(false)
    })
    return () => {
      live = false
    }
  }, [])

  const dirty = JSON.stringify(draft) !== JSON.stringify(saved)
  const save = async () => {
    try {
      const next = await window.tracebit.network.set(draft)
      setSaved(next)
      setDraft(next)
      setCacheStats(await window.tracebit.network.bodyCacheStats())
      notify('Network settings saved')
    } catch (e) {
      notify(ipcMessage(e))
    }
  }
  const clearCache = async () => {
    const st = await window.tracebit.network.clearBodyCache()
    setCacheStats(st)
    notify('Disk response body cache cleared')
  }

  if (loading) return <div className="muted pad">Loading network settings…</div>

  return (
    <>
      <p className="muted small" style={{ marginTop: 0 }}>
        Configure upstream proxy chaining (HTTP, HTTPS, or SOCKS5 — applied to both the built-in browser and Repeater/Intruder) and project-wide
        transport defaults. Per-request overrides in Repeater take priority.
      </p>
      <div className="set-list" style={{ gap: 10 }}>
        <label className="field-row">
          <span>Upstream Proxy</span>
          <input
            className="input mono grow"
            value={draft.upstreamProxy}
            placeholder="http://127.0.0.1:8080  or  socks5://127.0.0.1:1080  (blank = direct)"
            spellCheck={false}
            onChange={(e) => setDraft({ ...draft, upstreamProxy: e.target.value })}
          />
        </label>
        <label className="field-row">
          <span>Proxy Bypass</span>
          <input
            className="input mono grow"
            value={draft.proxyBypass}
            placeholder="localhost,127.0.0.1,::1"
            spellCheck={false}
            onChange={(e) => setDraft({ ...draft, proxyBypass: e.target.value })}
          />
        </label>
        <label className="check-sm" title="Allow self-signed, expired, or mismatched TLS certificates for staging and internal targets">
          <input
            type="checkbox"
            checked={draft.ignoreTlsErrors}
            onChange={(e) => setDraft({ ...draft, ignoreTlsErrors: e.target.checked })}
          />
          Ignore TLS certificate errors (Browser &amp; Repeater/Intruder)
        </label>
        <label className="check-sm" title="Prefer HTTP/2 over TLS (ALPN h2) by default in Repeater, Intruder, and Automate">
          <input
            type="checkbox"
            checked={draft.defaultHttp2}
            onChange={(e) => setDraft({ ...draft, defaultHttp2: e.target.checked })}
          />
          Prefer HTTP/2 by default
        </label>
        <label className="check-sm" title="Follow 3xx redirects by default (strip credentials on cross-origin hops)">
          <input
            type="checkbox"
            checked={draft.defaultFollowRedirects}
            onChange={(e) => setDraft({ ...draft, defaultFollowRedirects: e.target.checked })}
          />
          Follow redirects by default
        </label>
        <div className="field-row">
          <span>Disk body cache</span>
          <input
            className="input sm mono"
            style={{ width: 78, flex: 'none' }}
            type="number"
            min={0}
            max={500}
            value={draft.bodyCacheMaxMb}
            onChange={(e) => setDraft({ ...draft, bodyCacheMaxMb: Math.max(0, Math.min(500, Number(e.target.value) || 0)) })}
          />
          <span className="muted small">
            MB per project (0 = memory only) · {cacheStats.count} cached ({formatBytes(cacheStats.bytes)})
          </span>
          <span className="grow" />
          <button className="btn xs ghost" disabled={cacheStats.count === 0} onClick={() => void clearCache()}>
            Clear
          </button>
        </div>
      </div>
      <div className="env-actions" style={{ marginTop: 12 }}>
        <span className="grow" />
        <button className="btn sm primary" disabled={!dirty} onClick={() => void save()}>
          Save
        </button>
      </div>

      <div className="id-adv" style={{ marginTop: 12 }}>
        <div className="id-subhead" style={{ marginTop: 0 }}>
          <span className="strong">Local HTTP/HTTPS Developer Proxy</span>
          <button
            className={`tb-toggle${proxy.running ? ' az-live' : ''}`}
            onClick={() =>
              void proxy.setConfig({
                enabled: !proxy.running,
                host: proxyHost.trim() || '127.0.0.1',
                port: Number(proxyPort) || 8080,
                mitmTls
              })
            }
          >
            <span className={`dot${proxy.running ? ' live' : ' off'}`} />
            {proxy.running ? `Listening :${proxy.port}` : 'Start Proxy'}
          </button>
        </div>
        <p className="muted small">
          Optional local listener (off by default) to capture external CLI tools (<code>curl -x http://{proxyHost}:{proxyPort}</code>) or mobile
          devices into Traffic tagged with a <code>Proxy</code> pill.
        </p>
        <div className="rule-action">
          <input className="input sm mono" value={proxyHost} onChange={(e) => setProxyHost(e.target.value)} placeholder="127.0.0.1" spellCheck={false} />
          <input className="input sm mono" style={{ width: 90, flex: 'none' }} type="number" min={1024} max={65535} value={proxyPort} onChange={(e) => setProxyPort(e.target.value)} />
          <label className="check-sm" title="Decrypt HTTPS CONNECT traffic using a locally generated Tracebit Dev CA certificate">
            <input type="checkbox" checked={mitmTls} onChange={(e) => setMitmTls(e.target.checked)} /> HTTPS MITM (Local CA)
          </label>
          <button className="btn sm" onClick={() => void proxy.exportCa()} title="Generate and export local CA certificate (.pem) for curl/iOS/Android">
            Export CA (.pem)…
          </button>
        </div>
        {proxy.error && <div className="notice err">{proxy.error}</div>}
      </div>
    </>
  )
}

function AppearanceSettingsPanel() {
  const [density, setDensity] = useState(loadDensity)
  const [theme, setTheme] = useState<ThemeMode>(() => loadTheme())
  const choose = (next: ThemeMode) => {
    setTheme(next)
    applyTheme(next)
  }
  return (
    <>
      <p className="muted small" style={{ marginTop: 0 }}>
        Changes apply immediately and are saved on this device.
      </p>
      <div role="group" aria-label="Theme" className="seg" style={{ alignSelf: 'flex-start' }}>
        <button className={`btn sm${theme === 'dark' ? ' primary' : ''}`} aria-pressed={theme === 'dark'} onClick={() => choose('dark')}>
          Dark
        </button>
        <button className={`btn sm${theme === 'light' ? ' primary' : ''}`} aria-pressed={theme === 'light'} onClick={() => choose('light')}>
          Light
        </button>
      </div>
      <h3>Interface density</h3>
      <div role="group" aria-label="Interface density" className="seg" style={{ alignSelf: 'flex-start' }}>
        {(['compact', 'comfortable'] as const).map((mode: Density) => (
          <button key={mode} className={`btn sm${density === mode ? ' primary' : ''}`} aria-pressed={density === mode}
            onClick={() => {
              setDensity(mode)
              applyDensity(mode)
            }}>
            {mode === 'compact' ? 'Compact' : 'Comfortable'}
          </button>
        ))}
      </div>
    </>
  )
}

function OastSettingsPanel() {
  const notify = useUi((s) => s.notify)
  const [saved, setSaved] = useState<OastConfig>(DEFAULT_OAST_CONFIG)
  const [draft, setDraft] = useState<OastConfig>(DEFAULT_OAST_CONFIG)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let live = true
    void window.tracebit.oast.state().then((st) => {
      if (!live) return
      setSaved(st.config)
      setDraft(st.config)
      setLoading(false)
    })
    return () => {
      live = false
    }
  }, [])

  const dirty = JSON.stringify(draft) !== JSON.stringify(saved)
  const save = async () => {
    try {
      const next = await window.tracebit.oast.setConfig(draft)
      setSaved(next.config)
      setDraft(next.config)
      notify('OAST settings saved')
    } catch (e) {
      notify(ipcMessage(e))
    }
  }

  if (loading) return <div className="muted pad">Loading OAST settings…</div>

  return (
    <>
      <p className="muted small" style={{ marginTop: 0 }}>
        Connect your own callback collector (Interactsh-compatible server or custom JSON webhook endpoint). Use <code>{'{{oast}}'}</code> in Repeater
        or generate correlation payloads in <b>Utilities → OAST</b>.
      </p>
      <div className="set-list" style={{ gap: 10 }}>
        <label className="field-row">
          <span>Mode</span>
          <select className="select" value={draft.mode} onChange={(e) => setDraft({ ...draft, mode: e.target.value as OastConfig['mode'] })}>
            <option value="webhook">Webhook / JSON Poller</option>
            <option value="interactsh">Interactsh-compatible</option>
          </select>
        </label>
        <label className="field-row">
          <span>Callback base</span>
          <input
            className="input mono grow"
            value={draft.baseDomain}
            placeholder={draft.mode === 'interactsh' ? 'abc123.oast.pro' : 'https://hooks.example.com/in'}
            spellCheck={false}
            onChange={(e) => setDraft({ ...draft, baseDomain: e.target.value })}
          />
        </label>
        <label className="field-row">
          <span>Poll URL</span>
          <input
            className="input mono grow"
            value={draft.pollUrl}
            placeholder="https://hooks.example.com/api/events"
            spellCheck={false}
            onChange={(e) => setDraft({ ...draft, pollUrl: e.target.value })}
          />
        </label>
        <label className="field-row">
          <span>Auth header</span>
          <input
            className="input mono grow"
            type="password"
            value={draft.authHeader}
            placeholder="Optional Authorization header (e.g. Bearer …)"
            spellCheck={false}
            onChange={(e) => setDraft({ ...draft, authHeader: e.target.value })}
          />
        </label>
        <label className="field-row">
          <span>Poll interval</span>
          <input
            className="input mono"
            style={{ width: 90 }}
            type="number"
            min={5}
            max={300}
            value={draft.pollIntervalSec}
            onChange={(e) => setDraft({ ...draft, pollIntervalSec: Number(e.target.value) || 15 })}
          />
        </label>
        <label className="check-sm">
          <input type="checkbox" checked={draft.enabled} onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })} />
          Enable background polling
        </label>
      </div>
      <div className="env-actions" style={{ marginTop: 12 }}>
        <span className="grow" />
        <button className="btn sm primary" disabled={!dirty} onClick={() => void save()}>
          Save
        </button>
      </div>
    </>
  )
}

/** One sheet for everything that is configured rarely, so it never needs a toolbar. */
export function Settings({ section }: { section: SettingsSection }) {
  const openDialog = useUi((s) => s.openDialog)
  const close = () => openDialog(null)
  useOverlay(true)
  const sheet = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const dialog = sheet.current!
    const opener = document.activeElement
    const background = document.querySelectorAll<HTMLElement>('.app > :is(.sidebar, .main):not([inert])')
    background.forEach((el) => { el.inert = true })
    const active = dialog.querySelector<HTMLElement>('.set-nav-item.on')
    active?.scrollIntoView({ block: 'nearest' })
    const initial = dialog.querySelector<HTMLElement>('[data-initial-focus]') ?? active
    initial?.focus()
    return () => {
      background.forEach((el) => { el.inert = false })
      if (opener instanceof HTMLElement) opener.focus({ preventScroll: true })
    }
  }, [])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && openDialog(null)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [openDialog])

  return (
    <div className="overlay-backdrop dim" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div ref={sheet} className="dialog settings" role="dialog" aria-modal="true" aria-label="Settings"
        onKeyDown={(event) => {
          if (event.key !== 'Tab' || event.defaultPrevented) return
          const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(
            'button, input, select, textarea, a[href], [tabindex]'
          )).filter((el) => el.tabIndex >= 0 && !el.matches(':disabled') && el.getClientRects().length)
          const first = controls[0]
          const last = controls[controls.length - 1]
          if (event.target === (event.shiftKey ? first : last)) {
            event.preventDefault()
            ;(event.shiftKey ? last : first).focus()
          }
        }}>
        <nav className="set-nav">
          <div className="set-nav-title">Settings</div>
          {SECTIONS.map((s) => (
            <button key={s.id} aria-current={section === s.id ? "page" : undefined} className={`set-nav-item${section === s.id ? ' on' : ''}`} onClick={() => openDialog({ kind: 'settings', section: s.id })}>
              <span>{s.label}</span>
              <span className="muted small">{s.hint}</span>
            </button>
          ))}
        </nav>
        <section className="set-body">
          <div className="set-head">
            <h2>{SECTIONS.find((s) => s.id === section)?.label}</h2>
            <button className="icon-btn sm" onClick={close} aria-label="Close settings">
              <Icon name="close" size={12} />
            </button>
          </div>
          {section === 'scope' && <ScopeSettings />}
          {section === 'identities' && <IdentitySettings />}
          {section === 'environment' && <EnvironmentSettings />}
          {section === 'rules' && <RulesSettings />}
          {section === 'network' && <NetworkSettingsPanel />}
          {section === 'oast' && <OastSettingsPanel />}
          {section === 'appearance' && <AppearanceSettingsPanel />}
          {section === 'project' && <ProjectSettings />}
        </section>
      </div>
    </div>
  )
}
