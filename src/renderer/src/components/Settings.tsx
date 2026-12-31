import { WrappingInput } from '@/components/WrappingInput'
import { useStableRowKeys } from '@/lib/a11y'
import { modalFocus } from '@/lib/modalFocus'
import { useEnv } from '@/envStore'
import { VAR_NAME_RE, type EnvVar } from '@shared/env'
import { randomId } from '@/lib/id'
import { DEFAULT_IDENTITY_CONFIG, type BodyQueryAuthRule, type CrossOriginAuthMap, type IdentityConfig, type SeenAuth } from '@shared/identity'
import type { CookieInfo, NetworkSettings as NetworkSettingsModel } from '@shared/types'
import { RulesEditor } from './RulesEditor'
import { DEFAULT_OAST_CONFIG, type OastConfig } from '@shared/oast'
import { useProxy } from '@/proxyStore'
import { applyDensity, applyTheme, loadDensity, loadTheme, type Density, type ThemeMode } from '@/lib/theme'
import { DEFAULT_NETWORK_SETTINGS } from '@shared/importExport'
import { formatBytes } from '@shared/format'
import { useEffect, useState } from 'react'
import { activeTab, useUi, type SettingsSection } from '@/store'
import { isInScope } from '@shared/scope'
import { currentHost } from '@/lib/actions'
import { saveSession } from '@/lib/evidence'
import { addSessionToNote } from '@/lib/noteLinks'
import { flushDrafts } from '@/lib/drafts'
import { changeProject } from '@/lib/snapshot'
import { isCurrentProject, projectGeneration } from '@/lib/projectGeneration'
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
  const api = window.wirestoat
  const tab = useUi(activeTab)
  const host = currentHost()
  const suggest = host && tab && !isInScope(scope, tab.url) ? host : null

  const add = (p: string, k: 'include' | 'exclude') => {
    if (!p.trim()) return
    const gen = projectGeneration()
    void api.scope
      .add(p, k)
      .then((rules) => isCurrentProject(gen) && setScope(rules))
      .catch((e) => isCurrentProject(gen) && useUi.getState().notify(ipcMessage(e), 'error'))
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
            <input
              type="checkbox"
              checked={r.enabled}
              onChange={(e) => {
                const gen = projectGeneration()
                void api.scope
                  .update({ ...r, enabled: e.target.checked })
                  .then((rules) => isCurrentProject(gen) && setScope(rules))
                  .catch((err) => isCurrentProject(gen) && useUi.getState().notify(ipcMessage(err), 'error'))
              }}
              title="Enabled"
            />
            <span className={`scope-kind ${r.kind}`}>{r.kind === 'include' ? 'Include' : 'Exclude'}</span>
            <span className="mono grow">{r.pattern}</span>
            <button
              className="icon-btn sm"
              onClick={() => {
                const gen = projectGeneration()
                void api.scope
                  .remove(r.id)
                  .then((rules) => isCurrentProject(gen) && setScope(rules))
                  .catch((err) => isCurrentProject(gen) && useUi.getState().notify(ipcMessage(err), 'error'))
              }}
              aria-label="Remove rule"
              title="Remove rule"
            >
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
        <WrappingInput className="input grow" aria-label="Scope pattern" value={pattern} onChange={(text) => setPattern(text)} placeholder="*.example.com  or  *.example.com/logout*  or  re:^https://..." spellCheck={false} data-initial-focus />
        <button className="btn primary sm" type="submit" disabled={!pattern.trim()}>Add rule</button>
      </form>
      <div className="site-suggestions">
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

function IdentityCredentialsEditor({
  sessionId,
  sessionName,
  authRecords,
  onAuthChange
}: {
  sessionId: string
  sessionName: string
  authRecords: SeenAuth[]
  onAuthChange: (next: SeenAuth[]) => void
}) {
  const notify = useUi((s) => s.notify)
  const api = window.wirestoat
  const [origin, setOrigin] = useState('')
  const [hdrName, setHdrName] = useState('Authorization')
  const [hdrVal, setHdrVal] = useState('')
  const [cookies, setCookies] = useState<CookieInfo[]>([])
  const [ckDomain, setCkDomain] = useState('')
  const [ckName, setCkName] = useState('')
  const [ckVal, setCkVal] = useState('')
  const [ckSecure, setCkSecure] = useState(true)
  const [ckHttpOnly, setCkHttpOnly] = useState(true)

  const loadCookies = () => {
    void api.identity.listCookies(sessionId).then(setCookies).catch(() => {})
  }

  useEffect(() => {
    loadCookies()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId])

  const addHeader = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!origin.trim() || !hdrName.trim() || !hdrVal.trim()) return
    try {
      const next = await api.identity.setAuth(sessionId, origin.trim(), hdrName.trim(), hdrVal)
      onAuthChange(next)
      setHdrVal('')
      notify(`Saved ${hdrName.trim()} for ${sessionName}`, 'success')
    } catch (err) {
      notify(ipcMessage(err), 'error')
    }
  }

  const removeHeader = async (host: string, name: string) => {
    try {
      const next = await api.identity.removeAuth(sessionId, host, name)
      onAuthChange(next)
    } catch (err) {
      notify(ipcMessage(err), 'error')
    }
  }

  const addCookie = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!ckDomain.trim() || !ckName.trim()) return
    try {
      await api.identity.setCookie(sessionId, {
        domain: ckDomain.trim(),
        name: ckName.trim(),
        value: ckVal,
        path: '/',
        secure: ckSecure,
        httpOnly: ckHttpOnly,
        sameSite: 'Lax'
      })
      setCkName('')
      setCkVal('')
      loadCookies()
      notify(`Cookie saved to ${sessionName}`, 'success')
    } catch (err) {
      notify(ipcMessage(err), 'error')
    }
  }

  const deleteCookie = async (c: CookieInfo) => {
    try {
      await api.identity.removeCookie(sessionId, c)
      loadCookies()
    } catch (err) {
      notify(ipcMessage(err), 'error')
    }
  }

  return (
    <div className="id-adv" style={{ marginTop: 6, marginBottom: 8 }}>
      <div className="id-subhead" style={{ marginTop: 0 }}>
        <span className="strong">Auth Headers ({authRecords.reduce((n, r) => n + r.headers.length, 0)})</span>
        <span className="muted small">Captured from browsing or seeded manually for headless API testing</span>
      </div>
      {authRecords.length === 0 ? (
        <div className="muted small">No auth headers recorded for {sessionName} yet.</div>
      ) : (
        authRecords.map((rec) =>
          rec.headers.map(([k, v]) => (
            <div className="set-row" key={`${rec.host}|${k}`} style={{ padding: '4px 6px' }}>
              <span className="mono small muted">{rec.host}</span>
              <span className="mono small strong">{k}</span>
              <span className="mono small grow" aria-description={v}>
                {v.length > 48 ? `${v.slice(0, 24)}…${v.slice(-12)}` : v}
              </span>
              <button className="icon-btn sm" title="Remove header" onClick={() => void removeHeader(rec.host, k)}>
                <Icon name="close" size={11} />
              </button>
            </div>
          ))
        )
      )}
      <form className="rule-action" onSubmit={(e) => void addHeader(e)} style={{ marginTop: 6 }}>
        <input className="input sm mono" style={{ width: 170 }} value={origin} onChange={(e) => setOrigin(e.target.value)} placeholder="https://api.example.com" spellCheck={false} />
        <input className="input sm mono" style={{ width: 130 }} value={hdrName} onChange={(e) => setHdrName(e.target.value)} placeholder="Authorization" spellCheck={false} />
        <input className="input sm mono grow" value={hdrVal} onChange={(e) => setHdrVal(e.target.value)} placeholder="Bearer eyJ… or API key" spellCheck={false} />
        <button className="btn xs primary" type="submit" disabled={!origin.trim() || !hdrName.trim() || !hdrVal.trim()}>
          Set
        </button>
      </form>

      <div className="id-subhead">
        <span className="strong">Cookie Jar ({cookies.length})</span>
        <span className="muted small">Seed cookies without logging in via browser</span>
      </div>
      {cookies.slice(0, 12).map((c) => (
        <div className="set-row" key={`${c.domain}|${c.path}|${c.name}`} style={{ padding: '4px 6px' }}>
          <span className="mono small muted">{c.domain}</span>
          <span className="mono small strong">{c.name}</span>
          <span className="mono small grow" aria-description={c.value}>
            {c.value.length > 40 ? `${c.value.slice(0, 20)}…${c.value.slice(-10)}` : c.value}
          </span>
          <button className="icon-btn sm" title="Delete cookie" onClick={() => void deleteCookie(c)}>
            <Icon name="close" size={11} />
          </button>
        </div>
      ))}
      {cookies.length > 12 && <div className="muted small">Showing first 12 of {cookies.length} cookies (inspect all in Page → Storage).</div>}
      <form className="rule-action" onSubmit={(e) => void addCookie(e)} style={{ marginTop: 6 }}>
        <input className="input sm mono" style={{ width: 150 }} value={ckDomain} onChange={(e) => setCkDomain(e.target.value)} placeholder="api.example.com" spellCheck={false} />
        <input className="input sm mono" style={{ width: 110 }} value={ckName} onChange={(e) => setCkName(e.target.value)} placeholder="session_id" spellCheck={false} />
        <input className="input sm mono grow" value={ckVal} onChange={(e) => setCkVal(e.target.value)} placeholder="cookie value" spellCheck={false} />
        <label className="check-sm" title="Secure">
          <input type="checkbox" checked={ckSecure} onChange={(e) => setCkSecure(e.target.checked)} /> Sec
        </label>
        <label className="check-sm" title="HttpOnly">
          <input type="checkbox" checked={ckHttpOnly} onChange={(e) => setCkHttpOnly(e.target.checked)} /> HO
        </label>
        <button className="btn xs primary" type="submit" disabled={!ckDomain.trim() || !ckName.trim()}>
          Add
        </button>
      </form>
    </div>
  )
}

function IdentitySettings() {
  const { sessions, tabs, setSessions, notify } = useUi()
  const [name, setName] = useState('')
  const [ephemeral, setEphemeral] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const [expandedCredsId, setExpandedCredsId] = useState<string | null>(null)
  const [authBySession, setAuthBySession] = useState<Record<string, SeenAuth[]>>({})
  const [showAdvanced, setShowAdvanced] = useState(false)
  const [savedCfg, setSavedCfg] = useState<IdentityConfig>(DEFAULT_IDENTITY_CONFIG)
  const [cfg, setCfg] = useState<IdentityConfig>(DEFAULT_IDENTITY_CONFIG)
  const [customHeadersText, setCustomHeadersText] = useState('')
  const api = window.wirestoat

  useEffect(() => {
    let live = true
    void Promise.all([api.identity.getConfig(), api.identity.listAuth()]).then(([c, authMap]) => {
      if (!live) return
      setSavedCfg(c)
      setCfg(c)
      setCustomHeadersText(c.customAuthHeaders.join(', '))
      setAuthBySession(authMap)
      if (c.customAuthHeaders.length || c.crossOriginMaps.length || c.bodyQueryRules.length) setShowAdvanced(true)
    })
    return () => {
      live = false
    }
  }, [api])

  const commitRename = async (id: string) => {
    const clean = renameDraft.trim()
    setEditingId(null)
    if (!clean) return
    try {
      const updated = await api.session.rename(id, clean)
      setSessions(updated)
      notify(`Identity renamed to “${clean}”`, 'success')
    } catch (err) {
      notify(ipcMessage(err), 'error')
    }
  }

  const clearIdentityData = async (id: string, label: string) => {
    try {
      await api.session.clear(id)
      setAuthBySession((prev) => ({ ...prev, [id]: [] }))
      notify(`Cleared cookies, storage, and captured auth for “${label}”`, 'success')
    } catch (err) {
      notify(ipcMessage(err), 'error')
    }
  }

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
      notify('Identity credential rules saved', 'success')
    } catch (e) {
      notify(ipcMessage(e), 'error')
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
          const headerCount = (authBySession[s.id] ?? []).reduce((n, r) => n + r.headers.length, 0)
          const credsOpen = expandedCredsId === s.id
          return (
            <div key={s.id}>
              <div className="set-row">
                <span className="dot" style={{ background: s.color }} />
                {editingId === s.id ? (
                  <WrappingInput
                    className="input sm grow"
                    aria-label="Rename identity"
                    value={renameDraft}
                    autoFocus
                    spellCheck={false}
                    onChange={setRenameDraft}
                    onBlur={() => void commitRename(s.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void commitRename(s.id)
                      if (e.key === 'Escape') {
                        e.preventDefault()
                        e.stopPropagation()
                        setEditingId(null)
                      }
                    }}
                  />
                ) : (
                  <span
                    className="grow clickable"
                    onDoubleClick={() => {
                      setEditingId(s.id)
                      setRenameDraft(s.name)
                    }}
                    title="Double-click to rename"
                  >
                    {s.name}
                  </span>
                )}
                {s.ephemeral && <span className="tag">ephemeral</span>}
                <span className="muted small">{open ? `${open} tab${open === 1 ? '' : 's'}` : ''}</span>
                <button
                  className={`btn sm${credsOpen ? ' on' : ' ghost'}`}
                  onClick={() => setExpandedCredsId(credsOpen ? null : s.id)}
                  title="Inspect or manually seed auth headers & cookies for this identity"
                >
                  Creds{headerCount ? ` (${headerCount})` : ''}
                </button>
                <button
                  className="btn sm ghost"
                  onClick={() => {
                    setEditingId(s.id)
                    setRenameDraft(s.name)
                  }}
                >
                  Rename
                </button>
                <button
                  className="btn sm ghost"
                  onClick={() => void clearIdentityData(s.id, s.name)}
                  title="Clear cookies, storage, cache, and captured auth headers for this identity"
                >
                  Clear
                </button>
                <button className="btn sm ghost" onClick={() => saveSession(s)} title="Record this identity as evidence on a finding">
                  Finding…
                </button>
                <button className="btn sm ghost" onClick={() => addSessionToNote(s)} title="Link this identity from a note">
                  Note…
                </button>
                <button
                  className="btn sm danger"
                  disabled={sessions.length <= 1}
                  onClick={() => {
                    const gen = projectGeneration()
                    void api.session
                      .remove(s.id)
                      .then((next) => isCurrentProject(gen) && setSessions(next))
                      .catch((err) => isCurrentProject(gen) && notify(ipcMessage(err), 'error'))
                  }}
                >
                  Delete
                </button>
              </div>
              {credsOpen && (
                <IdentityCredentialsEditor
                  sessionId={s.id}
                  sessionName={s.name}
                  authRecords={authBySession[s.id] ?? []}
                  onAuthChange={(next) => setAuthBySession((prev) => ({ ...prev, [s.id]: next }))}
                />
              )}
            </div>
          )
        })}
      </div>
      <form
        className="set-add"
        onSubmit={(e) => {
          e.preventDefault()
          if (!name.trim()) return
          const gen = projectGeneration()
          void api.session
            .create(name.trim(), ephemeral)
            .then((s) => {
              if (!isCurrentProject(gen)) return
              setSessions([...useUi.getState().sessions, s])
              notify(`Identity “${s.name}” created`, 'success')
            })
            .catch((err) => isCurrentProject(gen) && notify(ipcMessage(err), 'error'))
          setName('')
        }}
      >
        <WrappingInput className="input grow" value={name} onChange={(text) => setName(text)} aria-label="New identity name" placeholder="New identity, e.g. Alice, Admin, Anonymous" spellCheck={false} />
        <label className="check-sm" title="Wiped when Wirestoat quits">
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
      <p className="muted">Wirestoat stores this project on this computer. Changes stay local.</p>
      <form className="project-name" onSubmit={(e) => {
        e.preventDefault()
        const next = name.trim()
        if (!next || next === project.name) return
        const gen = projectGeneration()
        void window.wirestoat.project.rename(project.id, next).then((projects) => {
          if (!isCurrentProject(gen)) return
          setProjects(projects)
          notify('Project renamed', 'success')
        }).catch((error) => isCurrentProject(gen) && notify(ipcMessage(error), 'error'))
      }}>
        <label htmlFor="project-name">Project name</label>
        <div className="set-add">
          <WrappingInput id="project-name" className="input grow" value={name} onChange={(text) => setName(text)} spellCheck={false} />
          <button className="btn" type="submit" disabled={!name.trim() || name.trim() === project.name}>Rename</button>
        </div>
      </form>
      <section className="project-files">
        <h3>Project files</h3>
        <p className="muted small">
          Export a local copy or import a project from a file. Exports exclude reusable identity auth cache, mTLS certificate paths/passphrases, upstream proxy settings, and OAST auth tokens, but still contain captured traffic and request headers — use Finding Report export for redacted sharing.
        </p>
        <div className="set-add">
          <button
            className="btn"
            onClick={() => void flushDrafts().then(() => window.wirestoat.project.export()).then((r) => r && notify(`Exported to ${r.path}`, 'success')).catch((e) => notify(ipcMessage(e), 'error'))}
          >
            Export…
          </button>
          <button
            className="btn"
            onClick={() =>
              void changeProject('Importing project…', () => window.wirestoat.project.import(), () => 'Project imported')
            }
          >
            Import…
          </button>
        </div>
      </section>
      <div className="set-danger">
        <div className="grow">
          <strong>Delete this project</strong>
          <p className="muted small">{projects.length <= 1
            ? 'Create another project before deleting your only project.'
            : 'This removes the project, its captured traffic, scope and Repeater history.'}</p>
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
  const { keys, removeKey, appendKey } = useStableRowKeys(rows.length)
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
          <div className="env-row" key={keys[i]}>
            <input type="checkbox" checked={r.enabled} onChange={(e) => set(i, { enabled: e.target.checked })} aria-label="Enabled" />
            <WrappingInput className={`input mono${bad.includes(r) ? ' invalid' : ''}`} value={r.name} aria-label="Variable name" placeholder="base_url" spellCheck={false} onChange={(text) => set(i, { name: text })} />
            <WrappingInput className="input mono" value={r.value} aria-label="Variable value" placeholder="https://api.example.com" spellCheck={false} onChange={(text) => set(i, { value: text })} />
            <button
              className="icon-btn sm"
              aria-label="Remove variable"
              onClick={() => {
                removeKey(i)
                setRows(rows.filter((_, j) => j !== i))
              }}
            >
              <Icon name="close" size={11} />
            </button>
          </div>
        ))}
      </div>
      <div className="env-actions">
        <button
          className="btn sm ghost"
          onClick={() => {
            appendKey()
            setRows([...rows, { name: '', value: '', enabled: true }])
          }}
        >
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

function RulesSettings() {
  return <RulesEditor />
}

function NetworkSettingsPanel() {
  const notify = useUi((s) => s.notify)
  const sessions = useUi((s) => s.sessions)
  const proxy = useProxy()
  const [saved, setSaved] = useState<NetworkSettingsModel>(DEFAULT_NETWORK_SETTINGS)
  const [draft, setDraft] = useState<NetworkSettingsModel>(DEFAULT_NETWORK_SETTINGS)
  const [cacheStats, setCacheStats] = useState<{ count: number; bytes: number }>({ count: 0, bytes: 0 })
  const [proxyHost, setProxyHost] = useState(proxy.host)
  const [proxyPort, setProxyPort] = useState(String(proxy.port))
  const [mitmTls, setMitmTls] = useState(proxy.mitmTls)
  const [proxySessionId, setProxySessionId] = useState(proxy.sessionId ?? '')
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [reloadTick, setReloadTick] = useState(0)

  useEffect(() => {
    setProxyHost(proxy.host)
    setProxyPort(String(proxy.port))
    setMitmTls(proxy.mitmTls)
    setProxySessionId(proxy.sessionId ?? '')
  }, [proxy.host, proxy.port, proxy.mitmTls, proxy.sessionId])

  useEffect(() => {
    let live = true
    setLoading(true)
    setLoadError(null)
    void Promise.all([window.wirestoat.network.get(), window.wirestoat.network.bodyCacheStats()])
      .then(([s, st]) => {
        if (!live) return
        setSaved(s)
        setDraft(s)
        setCacheStats(st)
        setLoading(false)
      })
      .catch((e) => {
        if (!live) return
        setLoadError(ipcMessage(e))
        setLoading(false)
      })
    return () => {
      live = false
    }
  }, [reloadTick])

  const dirty = JSON.stringify(draft) !== JSON.stringify(saved)
  const save = async () => {
    try {
      const next = await window.wirestoat.network.set(draft)
      setSaved(next)
      setDraft(next)
      setCacheStats(await window.wirestoat.network.bodyCacheStats())
      notify('Network settings saved', 'success')
    } catch (e) {
      notify(ipcMessage(e), 'error')
    }
  }
  const clearCache = async () => {
    try {
      const st = await window.wirestoat.network.clearBodyCache()
      setCacheStats(st)
      notify('Disk response body cache cleared')
    } catch (e) {
      notify(ipcMessage(e), 'error')
    }
  }

  if (loading) return <div className="muted pad">Loading network settings…</div>
  if (loadError) {
    return (
      <div className="notice err" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <span className="grow">Could not load network settings: {loadError}</span>
        <button className="btn sm" onClick={() => setReloadTick((n) => n + 1)}>Retry</button>
      </div>
    )
  }

  return (
    <>
      <p className="muted small" style={{ marginTop: 0 }}>
        Configure upstream proxy chaining (HTTP, HTTPS, or SOCKS5 — applied to both the built-in browser and Repeater/Intruder) and project-wide
        transport defaults. Per-request overrides in Repeater take priority.
      </p>
      <div className="set-fields">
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
          <WrappingInput
            className="input mono grow"
            value={draft.proxyBypass}
            placeholder="localhost,127.0.0.1,::1"
            spellCheck={false}
            onChange={(text) => setDraft({ ...draft, proxyBypass: text })}
          />
        </label>
        <label className="field-row">
          <span>User-Agent</span>
          <WrappingInput
            className="input mono grow"
            value={draft.userAgent ?? ''}
            placeholder="Default Chrome User-Agent (blank = automatic)"
            spellCheck={false}
            onChange={(text) => setDraft({ ...draft, userAgent: text })}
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
          <label htmlFor="body-cache-size">Disk body cache</label>
          <div className="cache-size">
            <input
              id="body-cache-size"
              className="input sm mono"
              type="number"
              min={0}
              max={500}
              value={draft.bodyCacheMaxMb}
              onChange={(e) => setDraft({ ...draft, bodyCacheMaxMb: Math.max(0, Math.min(500, Number(e.target.value) || 0)) })}
            />
            <span className="muted small">
              MB per project (0 = memory only) · {cacheStats.count} cached ({formatBytes(cacheStats.bytes)})
            </span>
          </div>
          <button className="btn xs ghost" disabled={cacheStats.count === 0} onClick={() => void clearCache()}>
            Clear
          </button>
        </div>
        <div className="id-adv" style={{ marginTop: 4 }}>
          <div className="id-subhead" style={{ marginTop: 0 }}>
            <span className="strong">Client TLS Certificate (mTLS)</span>
            <span className="muted small">Used by Repeater, Intruder, Replay As, Auto-Authz, Automate &amp; Local Proxy</span>
          </div>
          <div className="field-row">
            <span>Cert (.pem)</span>
            <WrappingInput
              className="input sm mono grow"
              value={draft.clientCertPath ?? ''}
              placeholder="/path/to/client.pem (or use PKCS#12 below)"
              spellCheck={false}
              onChange={(text) => setDraft({ ...draft, clientCertPath: text })}
            />
            <button
              className="btn xs ghost"
              onClick={() =>
                void window.wirestoat.network
                  .pickCertFile('cert')
                  .then((r) => r && setDraft((prev) => ({ ...prev, clientCertPath: r.path })))
                  .catch((e) => notify(ipcMessage(e), 'error'))
              }
            >
              Browse…
            </button>
          </div>
          <div className="field-row">
            <span>Key (.key)</span>
            <WrappingInput
              className="input sm mono grow"
              value={draft.clientKeyPath ?? ''}
              placeholder="/path/to/client.key"
              spellCheck={false}
              onChange={(text) => setDraft((prev) => ({ ...prev, clientKeyPath: text }))}
            />
            <button
              className="btn xs ghost"
              onClick={() =>
                void window.wirestoat.network
                  .pickCertFile('key')
                  .then((r) => r && setDraft((prev) => ({ ...prev, clientKeyPath: r.path })))
                  .catch((e) => notify(ipcMessage(e), 'error'))
              }
            >
              Browse…
            </button>
          </div>
          <div className="field-row">
            <span>PKCS#12</span>
            <WrappingInput
              className="input sm mono grow"
              value={draft.clientPfxPath ?? ''}
              placeholder="/path/to/client.p12 or .pfx (overrides PEM cert + key)"
              spellCheck={false}
              onChange={(text) => setDraft((prev) => ({ ...prev, clientPfxPath: text }))}
            />
            <button
              className="btn xs ghost"
              onClick={() =>
                void window.wirestoat.network
                  .pickCertFile('pfx')
                  .then((r) => r && setDraft((prev) => ({ ...prev, clientPfxPath: r.path })))
                  .catch((e) => notify(ipcMessage(e), 'error'))
              }
            >
              Browse…
            </button>
          </div>
          <label className="field-row">
            <span>Passphrase</span>
            <input
              className="input sm mono grow"
              type="password"
              value={draft.clientCertPassphrase ?? ''}
              placeholder="Optional key / PKCS#12 passphrase (never included in project exports)"
              spellCheck={false}
              onChange={(e) => setDraft({ ...draft, clientCertPassphrase: e.target.value })}
            />
          </label>
        </div>
      </div>
      <div className="env-actions" style={{ marginTop: 12 }}>
        <span className="grow" />
        <button className="btn sm primary" disabled={!dirty} onClick={() => void save()}>
          Save
        </button>
      </div>

      <div className="id-adv" style={{ marginTop: 12 }}>
        {(() => {
          const cleanHost = proxyHost.trim() || '127.0.0.1'
          const parsedPort = Number(proxyPort)
          const portValid = Number.isInteger(parsedPort) && parsedPort >= 1024 && parsedPort <= 65535
          const proxyDirty =
            proxy.running &&
            (cleanHost !== proxy.host || parsedPort !== proxy.port || mitmTls !== proxy.mitmTls || (proxySessionId || undefined) !== proxy.sessionId)
          return (
            <>
              <div className="id-subhead" style={{ marginTop: 0, gap: 6 }}>
                <span className="strong">Local HTTP/HTTPS/WebSocket Proxy</span>
                <span className="grow" />
                {proxyDirty && (
                  <button
                    className="btn xs primary"
                    disabled={!portValid}
                    onClick={() => void proxy.setConfig({ enabled: true, host: cleanHost, port: parsedPort, mitmTls, sessionId: proxySessionId || undefined })}
                  >
                    Apply &amp; Restart
                  </button>
                )}
                <button
                  className={`tb-toggle${proxy.running ? ' az-live' : ''}`}
                  disabled={!proxy.running && !portValid}
                  onClick={() =>
                    void proxy.setConfig({
                      enabled: !proxy.running,
                      host: cleanHost,
                      port: portValid ? parsedPort : proxy.port,
                      mitmTls,
                      sessionId: proxySessionId || undefined
                    })
                  }
                >
                  <span className={`dot${proxy.running ? ' live' : ' off'}`} />
                  {proxy.running ? `Listening :${proxy.port}` : 'Start Proxy'}
                </button>
              </div>
              <p className="muted small">
                Captures external CLI tools (<code>curl -x http://{cleanHost}:{proxyPort || '8080'}</code>), mobile devices, and external browsers into Traffic — now unified with <b>Intercept</b>, <b>Match &amp; Replace</b>, <b>Upstream Proxy</b>, and <b>WebSockets</b>.
              </p>
              <div className="rule-action">
                <input className="input sm mono" value={proxyHost} onChange={(e) => setProxyHost(e.target.value)} placeholder="127.0.0.1" spellCheck={false} />
                <input className="input sm mono" style={{ width: 90, flex: 'none' }} type="number" min={1024} max={65535} value={proxyPort} onChange={(e) => setProxyPort(e.target.value)} />
                <select
                  className="select sm"
                  value={proxySessionId}
                  onChange={(e) => {
                    setProxySessionId(e.target.value)
                    if (proxy.running) void proxy.setConfig({ sessionId: e.target.value || undefined })
                  }}
                  title="Attribute proxy traffic to this identity"
                >
                  <option value="">Identity: Default</option>
                  {sessions.map((s) => (
                    <option key={s.id} value={s.id}>
                      Identity: {s.name}
                    </option>
                  ))}
                </select>
                <label className="check-sm" title="Decrypt HTTPS CONNECT traffic using a locally generated Wirestoat Dev CA certificate">
                  <input type="checkbox" checked={mitmTls} onChange={(e) => setMitmTls(e.target.checked)} /> HTTPS MITM (Local CA)
                </label>
                <button className="btn sm" onClick={() => void proxy.exportCa()} title="Generate and export local CA certificate (.pem) for curl/iOS/Android">
                  Export CA (.pem)…
                </button>
              </div>
              {!portValid && <div className="notice err">Port must be an integer between 1024 and 65535.</div>}
              {!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(cleanHost.toLowerCase()) && (
                <div className="notice warn">
                  Binding to <code>{cleanHost}</code> exposes an unauthenticated proxy on your network. Use only on trusted LANs.
                </div>
              )}
              {proxy.error && <div className="notice err">{proxy.error}</div>}
            </>
          )
        })()}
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
      <h3>Theme</h3>
      <div role="group" aria-label="Theme" className="theme-options">
        {(['dark', 'light', 'system'] as const).map(mode => (
          <button key={mode} className="theme-option" aria-pressed={theme === mode} onClick={() => choose(mode)}>
            <span className={`theme-preview ${mode}`} aria-hidden="true">
              <span className="preview-rail" />
              <span className="preview-page"><i /><i /><i /></span>
            </span>
            <span className="theme-caption">
              <span className="choice-dot" aria-hidden="true" />
              {{ dark: 'Dark', light: 'Light', system: 'Follow System' }[mode]}
            </span>
          </button>
        ))}
      </div>
      <h3>Interface density</h3>
      <div role="group" aria-label="Interface density" className="density-options">
        {(['compact', 'comfortable'] as const).map((mode: Density) => (
          <button key={mode} className="density-option" aria-pressed={density === mode}
            onClick={() => {
              setDensity(mode)
              applyDensity(mode)
            }}>
            <span aria-hidden="true" className={`density-lines ${mode}`} />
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
  const [loadError, setLoadError] = useState<string | null>(null)
  const [reloadTick, setReloadTick] = useState(0)

  useEffect(() => {
    let live = true
    setLoading(true)
    setLoadError(null)
    void window.wirestoat.oast
      .state()
      .then((st) => {
        if (!live) return
        setSaved(st.config)
        setDraft(st.config)
        setLoading(false)
      })
      .catch((e) => {
        if (!live) return
        setLoadError(ipcMessage(e))
        setLoading(false)
      })
    return () => {
      live = false
    }
  }, [reloadTick])

  const dirty = JSON.stringify(draft) !== JSON.stringify(saved)
  const save = async () => {
    try {
      const next = await window.wirestoat.oast.setConfig(draft)
      setSaved(next.config)
      setDraft(next.config)
      notify('OAST settings saved', 'success')
    } catch (e) {
      notify(ipcMessage(e), 'error')
    }
  }

  if (loading) return <div className="muted pad">Loading OAST settings…</div>
  if (loadError) {
    return (
      <div className="notice err" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <span className="grow">Could not load OAST settings: {loadError}</span>
        <button className="btn sm" onClick={() => setReloadTick((n) => n + 1)}>Retry</button>
      </div>
    )
  }

  return (
    <>
      <p className="muted small" style={{ marginTop: 0 }}>
        Connect either a native <b>Interactsh v2</b> server (leave Poll URL blank for automatic RSA-2048 registration &amp; AES-CFB decryption, e.g. <code>oast.pro</code> or self-hosted) or a custom JSON webhook polling endpoint. Use <code>{'{{oast}}'}</code> in Repeater or generate payloads in <b>Tools → OAST</b>.
      </p>
      <div className="set-fields">
        <label className="field-row">
          <span>Mode</span>
          <select className="select" value={draft.mode} onChange={(e) => setDraft({ ...draft, mode: e.target.value as OastConfig['mode'] })}>
            <option value="interactsh">Interactsh v2 (Native RSA/AES)</option>
            <option value="webhook">Webhook / JSON Poller</option>
          </select>
        </label>
        <label className="field-row">
          <span>{draft.mode === 'interactsh' ? 'Server host' : 'Callback base'}</span>
          <input
            className="input mono grow"
            value={draft.baseDomain}
            placeholder={draft.mode === 'interactsh' ? 'oast.pro  or  https://interactsh.internal' : 'https://hooks.example.com/in'}
            spellCheck={false}
            onChange={(e) => setDraft({ ...draft, baseDomain: e.target.value })}
          />
        </label>
        <label className="field-row">
          <span>Poll URL</span>
          <input
            className="input mono grow"
            value={draft.pollUrl}
            placeholder={draft.mode === 'interactsh' ? 'Optional (leave blank for native /register & /poll)' : 'https://hooks.example.com/api/events'}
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
            onChange={(e) => {
              const raw = Number(e.target.value)
              setDraft((prev) => ({
                ...prev,
                pollIntervalSec: Number.isFinite(raw) ? Math.max(5, Math.min(300, Math.round(raw))) : 15
              }))
            }}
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

  return (
    <div className="overlay-backdrop dim" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div
        className="dialog settings"
        ref={modalFocus}
        role="dialog"
        aria-modal="true"
        aria-label="Settings"
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation()
            close()
          }
        }}
      >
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
