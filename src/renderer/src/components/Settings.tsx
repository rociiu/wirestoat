import { useEnv } from '@/envStore'
import { VAR_NAME_RE, type EnvVar } from '@shared/env'
import { useRules } from '@/rulesStore'
import { randomId } from '@/lib/id'
import type { Rule, RuleAction } from '@shared/rules'
import { useEffect, useState } from 'react'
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
  { id: 'scope', label: 'Scope', hint: 'Hosts you are authorized to test' },
  { id: 'identities', label: 'Identities', hint: 'Isolated browser profiles' },
  { id: 'environment', label: 'Environment', hint: '{{variables}} for requests' },
  { id: 'rules', label: 'Rules', hint: 'Rewrite outgoing tool requests' },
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
        A request is <b>in scope</b> when its host matches an include rule and no exclude rule. <code>*.example.com</code> also matches{' '}
        <code>example.com</code>; add a port (<code>example.com:8443</code>) to match only that port.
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
        <input className="input grow" value={pattern} onChange={(e) => setPattern(e.target.value)} placeholder="*.example.com" spellCheck={false} autoFocus />
        <button className="btn primary sm" type="submit" disabled={!pattern.trim()}>Add rule</button>
      </form>
      {suggest && (
        <button className="btn sm suggest" onClick={() => add(suggest, 'include')}>
          <Icon name="plus" size={11} /> Include current site <span className="mono">{suggest}</span>
        </button>
      )}
    </>
  )
}

function IdentitySettings() {
  const { sessions, tabs, setSessions, notify } = useUi()
  const [name, setName] = useState('')
  const [ephemeral, setEphemeral] = useState(false)
  const api = window.tracebit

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
        A project keeps its scope, identities, captured request metadata and Replay history in a local database on this computer. Nothing is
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
          <div className="muted small">Removes its captured traffic, scope and Replay history.</div>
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

  return (
    <>
      <p className="muted small" style={{ marginTop: 0 }}>
        Rules rewrite requests sent from <b>Repeater, Replay As and Intruder</b> before they go out — matched by host, path and method, modifying request
        headers. Each sent request records which rules were applied. Enable <b>Live</b> on a rule to also rewrite the browser's own traffic as it leaves (via Fetch interception).
      </p>
      <div className="rules-list">
        {list.map((r, i) => (
          <div className={`rule-card${r.enabled ? '' : ' off'}`} key={r.id}>
            <div className="rule-head">
              <input type="checkbox" checked={r.enabled} onChange={(e) => patch(i, (x) => ({ ...x, enabled: e.target.checked }))} aria-label="Enabled" />
              <input className="input" value={r.name} spellCheck={false} onChange={(e) => patch(i, (x) => ({ ...x, name: e.target.value }))} />
              <label className="check-sm" title="Also apply this rule to the browser's own live traffic">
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
              const setAction = (fn: (x: RuleAction) => RuleAction) => patch(i, (x) => ({ ...x, actions: x.actions.map((y, k) => (k === ai ? fn(y) : y)) }))
              return (
                <div className="rule-action" key={ai}>
                  <span className="muted small">then</span>
                  <select className="select sm" value={a.type} onChange={(e) => setAction((x) => ({ ...x, type: e.target.value as RuleAction['type'] }))}>
                    <option value="setHeader">Set header</option>
                    <option value="removeHeader">Remove header</option>
                  </select>
                  <input className="input mono" placeholder="Header" value={a.name} spellCheck={false} onChange={(e) => setAction((x) => ({ ...x, name: e.target.value }))} />
                  {a.type === 'setHeader' && <input className="input mono" placeholder="Value  (supports {{vars}})" value={a.value} spellCheck={false} onChange={(e) => setAction((x) => ({ ...x, value: e.target.value }))} />}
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

/** One sheet for everything that is configured rarely, so it never needs a toolbar. */
export function Settings({ section }: { section: SettingsSection }) {
  const openDialog = useUi((s) => s.openDialog)
  const close = () => openDialog(null)
  useOverlay(true)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && openDialog(null)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [openDialog])

  return (
    <div className="overlay-backdrop dim" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="dialog settings" role="dialog" aria-label="Settings">
        <nav className="set-nav">
          <div className="set-nav-title">Settings</div>
          {SECTIONS.map((s) => (
            <button key={s.id} className={`set-nav-item${section === s.id ? ' on' : ''}`} onClick={() => openDialog({ kind: 'settings', section: s.id })}>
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
          {section === 'project' && <ProjectSettings />}
        </section>
      </div>
    </div>
  )
}
