import { WrappingInput } from '@/components/WrappingInput'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import type { CookieInfo, DomStorageSnapshot, ExtendedStorageSnapshot, StorageItem } from '@shared/types'
import { formatIsoDate } from '@shared/format'
import { findJwt } from '@shared/jwt'
import { activeTab, useUi } from '@/store'
import { Icon } from '@/components/Icon'
import { copyText } from '@/lib/clipboard'
import { sendToDecoder } from '@/decoderStore'
import { ipcMessage } from '@/replayStore'
import { Toggle } from './network/parts'

type Kind = 'cookies' | 'local' | 'session' | 'indexeddb' | 'caches' | 'sw'

function EditableValue({ value, onCommit }: { value: string; onCommit: (v: string) => void }) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(value)
  useEffect(() => setDraft(value), [value])
  if (!editing) {
    return (
      <span className="ev" title="Click to edit" onClick={() => setEditing(true)}>
        {value || <span className="muted">(empty)</span>}
      </span>
    )
  }
  const done = (commit: boolean) => {
    setEditing(false)
    if (commit && draft !== value) onCommit(draft)
    else setDraft(value)
  }
  return (
    <WrappingInput
      className="input mono ev-input"
      aria-label="Edit value"
      value={draft}
      autoFocus
      spellCheck={false}
      onChange={setDraft}
      onBlur={() => done(true)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') done(true)
        if (e.key === 'Escape') done(false)
      }}
    />
  )
}

function ValueActions({ value, onDelete }: { value: string; onDelete: () => void }) {
  const jwt = findJwt(value)
  return (
    <span className="row-actions">
      {jwt && <button className="btn sm" onClick={() => sendToDecoder(jwt)}>Decode</button>}
      <button className="btn sm" onClick={() => sendToDecoder(value)} title="Send value to Decoder">→ Decoder</button>
      <button className="icon-btn sm" title="Copy value" onClick={() => copyText(value, 'Value copied')}><Icon name="copy" size={12} /></button>
      <button className="icon-btn sm" title="Delete" onClick={onDelete}><Icon name="trash" size={12} /></button>
    </span>
  )
}

function CookieTable({ cookies, tabId, reload }: { cookies: CookieInfo[]; tabId: string; reload: () => void }) {
  const api = window.wirestoat
  const notify = useUi((s) => s.notify)
  if (!cookies.length) return <div className="panel-empty">No cookies match for this page/session.</div>
  return (
    <table className="grid selectable">
      <thead>
        <tr>{['Name', 'Value', 'Domain', 'Path', 'Secure', 'HttpOnly', 'SameSite', 'Expires', ''].map((h) => <th key={h}>{h}</th>)}</tr>
      </thead>
      <tbody>
        {cookies.map((c) => (
          <tr key={`${c.domain}|${c.path}|${c.name}`}>
            <td className="mono strong">{c.name}</td>
            <td className="mono val">
              <EditableValue
                value={c.value}
                onCommit={(value) =>
                  void api.storage.setCookie(tabId, { ...c, value }).then(reload, (e) => notify(ipcMessage(e), 'error'))
                }
              />
            </td>
            <td className="mono">{c.domain}</td>
            <td className="mono">{c.path}</td>
            <td>{c.secure ? '✓' : ''}</td>
            <td>{c.httpOnly ? '✓' : ''}</td>
            <td>{c.sameSite || '—'}</td>
            <td className="mono compact">
              {c.expires ? formatIsoDate(c.expires, 'Invalid date').replace('T', ' ').slice(0, 19) : 'Session'}
            </td>
            <td>
              <ValueActions
                value={c.value}
                onDelete={() => void api.storage.removeCookie(tabId, c).then(reload, (e) => notify(ipcMessage(e), 'error'))}
              />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

function ItemTable({ items, kind, tabId, reload }: { items: StorageItem[]; kind: 'local' | 'session'; tabId: string; reload: () => void }) {
  const api = window.wirestoat
  const notify = useUi((s) => s.notify)
  const [key, setKey] = useState('')
  const [value, setValue] = useState('')
  return (
    <>
      {items.length === 0 ? (
        <div className="panel-empty" style={{ minHeight: 100 }}>{kind === 'local' ? 'Local' : 'Session'} storage has no matching items.</div>
      ) : (
        <table className="grid selectable items">
          <thead><tr><th>Key</th><th>Value</th><th /></tr></thead>
          <tbody>
            {items.map((it) => (
              <tr key={it.key}>
                <td className="mono strong">{it.key}</td>
                <td className="mono val">
                  <EditableValue
                    value={it.value}
                    onCommit={(v) => void api.storage.setItem(tabId, kind, it.key, v).then(reload, (e) => notify(ipcMessage(e), 'error'))}
                  />
                </td>
                <td>
                  <ValueActions
                    value={it.value}
                    onDelete={() => void api.storage.removeItem(tabId, kind, it.key).then(reload, (e) => notify(ipcMessage(e), 'error'))}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <form
        className="add-item"
        onSubmit={(e) => {
          e.preventDefault()
          if (!key) return
          void api.storage
            .setItem(tabId, kind, key, value)
            .then(() => (setKey(''), setValue(''), reload()), (err) => notify(ipcMessage(err), 'error'))
        }}
      >
        <WrappingInput className="input mono" aria-label="Storage key" placeholder="key" value={key} onChange={(text) => setKey(text)} spellCheck={false} />
        <WrappingInput className="input mono grow" aria-label="Storage value" placeholder="value" value={value} onChange={(text) => setValue(text)} spellCheck={false} />
        <button className="btn sm" type="submit" disabled={!key}>Add</button>
      </form>
    </>
  )
}

export function StorageView({ lead }: { lead?: ReactNode }) {
  const tab = useUi(activeTab)
  const page = useUi((s) => s.subViews.page)
  const kind: Kind =
    page === 'local' || page === 'session' || page === 'indexeddb' || page === 'caches' || page === 'sw' ? page : 'cookies'
  const setSubView = useUi((s) => s.setSubView)
  const setKind = (k: Kind) => setSubView('page', k)
  const [allCookies, setAllCookies] = useState(false)
  const [cookies, setCookies] = useState<CookieInfo[]>([])
  const [dom, setDom] = useState<DomStorageSnapshot | null>(null)
  const [ext, setExt] = useState<ExtendedStorageSnapshot | null>(null)
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState(false)
  const reqIdRef = useRef(0)
  const tabId = tab?.id
  const url = tab?.url
  const loading = tab?.loading

  useEffect(() => {
    setCookies([])
    setDom(null)
    setExt(null)
  }, [tabId])

  const reload = useCallback(() => {
    const reqId = ++reqIdRef.current
    if (!tabId) {
      setBusy(false)
      return
    }
    setBusy(true)
    const api = window.wirestoat
    void Promise.allSettled([api.storage.cookies(tabId, allCookies), api.storage.domStorage(tabId), api.storage.extended(tabId)]).then(
      ([c, d, e]) => {
        if (reqId !== reqIdRef.current) return
        setCookies(c.status === 'fulfilled' ? c.value : [])
        setDom(d.status === 'fulfilled' ? d.value : null)
        setExt(e.status === 'fulfilled' ? e.value : null)
        setBusy(false)
      }
    )
  }, [tabId, allCookies])

  useEffect(reload, [reload, url, loading])

  if (!tab) {
    return (
      <div className="storage-view">
        <div className="storage-head">{lead}</div>
        <div className="panel-empty">No active tab.</div>
      </div>
    )
  }
  const httpPage = /^https?:/.test(tab.url)
  const q = query.trim().toLowerCase()
  const filteredCookies = q ? cookies.filter((c) => `${c.name} ${c.value} ${c.domain}`.toLowerCase().includes(q)) : cookies
  const filteredLocal = q ? (dom?.local ?? []).filter((i) => `${i.key} ${i.value}`.toLowerCase().includes(q)) : (dom?.local ?? [])
  const filteredSession = q ? (dom?.session ?? []).filter((i) => `${i.key} ${i.value}`.toLowerCase().includes(q)) : (dom?.session ?? [])
  const filteredIdb = q
    ? (ext?.indexedDb ?? []).filter((d) => `${d.name} ${d.stores.map((s) => `${s.name} ${s.sample.join(' ')}`).join(' ')}`.toLowerCase().includes(q))
    : (ext?.indexedDb ?? [])
  const filteredCaches = q
    ? (ext?.caches ?? []).filter((c) => `${c.name} ${c.urls.join(' ')}`.toLowerCase().includes(q))
    : (ext?.caches ?? [])
  const filteredSw = q
    ? (ext?.serviceWorkers ?? []).filter((w) => `${w.scope} ${w.scriptURL} ${w.state}`.toLowerCase().includes(q))
    : (ext?.serviceWorkers ?? [])

  return (
    <div className="storage-view">
      <div className="storage-head">
        {lead}
        <Toggle
          value={kind}
          onChange={(v) => setKind(v as Kind)}
          options={[
            { id: 'cookies', label: `Cookies · ${cookies.length}` },
            { id: 'local', label: `Local · ${dom?.local.length ?? 0}` },
            { id: 'session', label: `Session · ${dom?.session.length ?? 0}` },
            { id: 'indexeddb', label: `IndexedDB · ${ext?.indexedDb.length ?? 0}` },
            { id: 'caches', label: `Cache · ${ext?.caches.length ?? 0}` },
            { id: 'sw', label: `SW · ${ext?.serviceWorkers.length ?? 0}` }
          ]}
        />
        <span className="grow" />
        <input className="input sm" style={{ width: 170 }} value={query} placeholder="Search storage…" spellCheck={false} onChange={(e) => setQuery(e.target.value)} />
        <button className={`icon-btn sm${busy ? ' spin' : ''}`} onClick={reload} title="Refresh"><Icon name="refresh" size={13} /></button>
      </div>
      <div className="storage-sub">
        <span className="muted mono small grow">{dom?.origin ?? ext?.origin ?? (httpPage ? '' : 'no origin')}</span>
        {kind === 'cookies' && (
          <label className="check-sm" title="Show every cookie in this browser session, not just those sent to the current page">
            <input type="checkbox" checked={allCookies} onChange={(e) => setAllCookies(e.target.checked)} /> Whole session
          </label>
        )}
      </div>
      <div className="pane-scroll">
        {!httpPage && kind !== 'cookies' ? (
          <div className="panel-empty">Open an http(s) page to inspect its storage.</div>
        ) : kind === 'cookies' ? (
          <CookieTable cookies={filteredCookies} tabId={tab.id} reload={reload} />
        ) : kind === 'local' || kind === 'session' ? (
          <ItemTable items={kind === 'local' ? filteredLocal : filteredSession} kind={kind} tabId={tab.id} reload={reload} />
        ) : kind === 'indexeddb' ? (
          filteredIdb.length === 0 ? (
            <div className="panel-empty">No IndexedDB databases found for this origin.</div>
          ) : (
            <div className="dec-pipe">
              {filteredIdb.map((db) => (
                <div className="dec-step-card" key={db.name}>
                  <div className="dec-step-head">
                    <span className="mono strong">{db.name}</span>
                    <span className="tag">v{db.version}</span>
                    <span className="muted small">{db.stores.length} store(s)</span>
                  </div>
                  {db.stores.map((s) => (
                    <div key={s.name} style={{ paddingLeft: 8 }}>
                      <div className="small mono">
                        <b>{s.name}</b> <span className="muted">({s.count} records)</span>
                      </div>
                      {s.sample.map((row, idx) => (
                        <pre key={idx} className="dec-step-out selectable" style={{ marginTop: 4 }}>{row}</pre>
                      ))}
                    </div>
                  ))}
                </div>
              ))}
            </div>
          )
        ) : kind === 'caches' ? (
          filteredCaches.length === 0 ? (
            <div className="panel-empty">No Cache Storage buckets found for this origin.</div>
          ) : (
            <div className="dec-pipe">
              {filteredCaches.map((c) => (
                <div className="dec-step-card" key={c.name}>
                  <div className="dec-step-head">
                    <span className="mono strong">{c.name}</span>
                    <span className="muted small">{c.urls.length} cached URL(s)</span>
                  </div>
                  <div className="mlist">
                    {c.urls.map((u) => (
                      <div className="mrow" key={u}>
                        <span className="mlabel mono">{u}</span>
                        <button className="btn xs ghost" onClick={() => copyText(u, 'URL copied')}>Copy</button>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )
        ) : filteredSw.length === 0 ? (
          <div className="panel-empty">No Service Workers registered for this origin.</div>
        ) : (
          <table className="grid selectable">
            <thead>
              <tr><th>Scope</th><th>Script URL</th><th>State</th></tr>
            </thead>
            <tbody>
              {filteredSw.map((w) => (
                <tr key={w.scope}>
                  <td className="mono strong">{w.scope}</td>
                  <td className="mono">{w.scriptURL || '—'}</td>
                  <td><span className="tag">{w.state}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  )
}
