import { useCallback, useEffect, useState, type ReactNode } from 'react'
import type { CookieInfo, DomStorageSnapshot, StorageItem } from '@shared/types'
import { findJwt } from '@shared/jwt'
import { activeTab, useUi } from '@/store'
import { Icon } from '@/components/Icon'
import { copyText } from '@/lib/clipboard'
import { sendToDecoder } from '@/decoderStore'
import { Toggle } from './network/parts'

type Kind = 'cookies' | 'local' | 'session'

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
    <input
      className="input mono ev-input"
      value={draft}
      autoFocus
      spellCheck={false}
      onChange={(e) => setDraft(e.target.value)}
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
  const api = window.tracebit
  if (!cookies.length) return <div className="panel-empty">No cookies for this page in this session.</div>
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
              <EditableValue value={c.value} onCommit={(value) => void api.storage.setCookie(tabId, { ...c, value }).then(reload)} />
            </td>
            <td className="mono">{c.domain}</td>
            <td className="mono">{c.path}</td>
            <td>{c.secure ? '✓' : ''}</td>
            <td>{c.httpOnly ? '✓' : ''}</td>
            <td>{c.sameSite || '—'}</td>
            <td className="mono">{c.expires ? new Date(c.expires).toISOString().replace('T', ' ').slice(0, 19) : 'Session'}</td>
            <td><ValueActions value={c.value} onDelete={() => void api.storage.removeCookie(tabId, c).then(reload)} /></td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

function ItemTable({ items, kind, tabId, reload }: { items: StorageItem[]; kind: 'local' | 'session'; tabId: string; reload: () => void }) {
  const api = window.tracebit
  const [key, setKey] = useState('')
  const [value, setValue] = useState('')
  return (
    <>
      {items.length === 0 ? (
        <div className="panel-empty" style={{ minHeight: 100 }}>{kind === 'local' ? 'Local' : 'Session'} storage is empty for this origin.</div>
      ) : (
        <table className="grid selectable">
          <thead><tr><th>Key</th><th>Value</th><th /></tr></thead>
          <tbody>
            {items.map((it) => (
              <tr key={it.key}>
                <td className="mono strong">{it.key}</td>
                <td className="mono val">
                  <EditableValue value={it.value} onCommit={(v) => void api.storage.setItem(tabId, kind, it.key, v).then(reload)} />
                </td>
                <td><ValueActions value={it.value} onDelete={() => void api.storage.removeItem(tabId, kind, it.key).then(reload)} /></td>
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
          void api.storage.setItem(tabId, kind, key, value).then(() => (setKey(''), setValue(''), reload()))
        }}
      >
        <input className="input mono" placeholder="key" value={key} onChange={(e) => setKey(e.target.value)} spellCheck={false} />
        <input className="input mono grow" placeholder="value" value={value} onChange={(e) => setValue(e.target.value)} spellCheck={false} />
        <button className="btn sm" type="submit" disabled={!key}>Add</button>
      </form>
    </>
  )
}

export function StorageView({ lead }: { lead?: ReactNode }) {
  const tab = useUi(activeTab)
  const page = useUi((s) => s.subViews.page)
  const kind: Kind = page === 'local' || page === 'session' ? page : 'cookies'
  const setSubView = useUi((s) => s.setSubView)
  const setKind = (k: Kind) => setSubView('page', k)
  const [allCookies, setAllCookies] = useState(false)
  const [cookies, setCookies] = useState<CookieInfo[]>([])
  const [dom, setDom] = useState<DomStorageSnapshot | null>(null)
  const [busy, setBusy] = useState(false)
  const tabId = tab?.id
  const url = tab?.url
  const loading = tab?.loading

  const reload = useCallback(() => {
    if (!tabId) return
    setBusy(true)
    const api = window.tracebit
    void Promise.all([api.storage.cookies(tabId, allCookies), api.storage.domStorage(tabId)])
      .then(([c, d]) => (setCookies(c), setDom(d)))
      .finally(() => setBusy(false))
  }, [tabId, allCookies])

  // Refresh when the tab, its URL or its loading state changes.
  useEffect(reload, [reload, url, loading])

  if (!tab) return <div className="panel-empty">No active tab.</div>
  const httpPage = /^https?:/.test(tab.url)
  return (
    <div className="storage-view">
      <div className="storage-head">
        {lead}
        <Toggle
          value={kind}
          onChange={(v) => setKind(v as Kind)}
          options={[
            { id: 'cookies', label: `Cookies · ${cookies.length}` },
            { id: 'local', label: `Local Storage · ${dom?.local.length ?? 0}` },
            { id: 'session', label: `Session Storage · ${dom?.session.length ?? 0}` }
          ]}
        />
        <span className="grow" />
        <button className={`icon-btn sm${busy ? ' spin' : ''}`} onClick={reload} title="Refresh"><Icon name="refresh" size={13} /></button>
      </div>
      <div className="storage-sub">
        <span className="muted mono small grow">{dom?.origin ?? (httpPage ? '' : 'no origin')}</span>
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
          <CookieTable cookies={cookies} tabId={tab.id} reload={reload} />
        ) : (
          <ItemTable items={(kind === 'local' ? dom?.local : dom?.session) ?? []} kind={kind} tabId={tab.id} reload={reload} />
        )}
      </div>
    </div>
  )
}
