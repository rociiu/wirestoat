import { useMemo, useState, type ReactNode } from 'react'
import { buildActions, type ActionKind, type BrowserAction } from '@shared/browserActions'
import { formatClock } from '@shared/format'
import type { NetworkRequest } from '@shared/types'
import { activeTab, useUi } from '@/store'
import { useNet } from '@/netStore'
import { useTraffic } from '@/traffic'
import { Icon } from '@/components/Icon'
import { clickableRowProps } from '@/lib/a11y'
import { hostOf, RequestSplit, useAllRequests } from '../network/RequestSplit'
import { MasterPane, matchesWords } from './MasterPane'

const KIND_LABEL: Record<ActionKind, string> = {
  navigate: 'Load',
  click: 'Click',
  submit: 'Submit',
  change: 'Change',
  key: 'Key',
  background: 'Other'
}

function statusCls(s: number): string {
  return s >= 500 ? 's-5xx' : s >= 400 ? 's-4xx' : s >= 300 ? 's-3xx' : s > 0 ? 's-2xx' : 's-pending'
}

/** Traffic → Actions: what the user did, and the requests each action caused. */
export function ActionsView({ lead }: { lead?: ReactNode }) {
  const net = useNet()
  const tab = useUi(activeTab)
  const sessions = useUi((s) => s.sessions)
  const all = useAllRequests()
  const [filter, setFilter] = useState('')
  const [apiOnly, setApiOnly] = useState(false)

  const actions = useMemo(() => buildActions(net.allTabs || !tab ? all : all.filter((r) => r.tabId === tab.id)).reverse(), [all, net.allTabs, tab])
  const shown = actions.filter((a) => !filter || matchesWords(filter, `${a.label} ${a.detail}`))
  const selected = shown.find((a) => a.id === net.actionId)
  const multiIdentity = new Set(actions.map((a) => a.sessionId)).size > 1

  const requests = useMemo(() => {
    if (!selected) return []
    const { map } = useTraffic.getState()
    const reqs = selected.requestIds.map((id) => map.get(id)).filter((r): r is NetworkRequest => !!r)
    return apiOnly ? reqs.filter((r) => ['XHR', 'Fetch', 'EventSource', 'WebSocket', 'Document'].includes(r.resourceType)) : reqs
  }, [selected, apiOnly])

  return (
    <div className="net-view">
      <div className="net-toolbar">
        {lead}
        <div className="search">
          <Icon name="search" size={13} />
          <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter actions…" spellCheck={false} onKeyDown={(e) => e.key === 'Escape' && setFilter('')} />
        </div>
        <label className="check-sm" title="Show actions from every tab, not just the active one">
          <input type="checkbox" checked={net.allTabs} onChange={(e) => net.setAllTabs(e.target.checked)} />
          All tabs
        </label>
      </div>
      <MasterPane storageKey="actions">
        {shown.length === 0 ? (
          <div className="panel-empty">
            {actions.length ? 'No actions match the filter.' : 'No actions yet. Click, submit a form or load a page — each becomes an action listing the requests it caused.'}
          </div>
        ) : (
          <div className="mlist">
            {shown.map((a) => (
              <ActionRow key={a.id} a={a} selected={a.id === selected?.id} identity={multiIdentity ? sessions.find((s) => s.id === a.sessionId) : undefined} onSelect={() => net.selectAction(a.id)} />
            ))}
          </div>
        )}
      </MasterPane>
      {selected ? (
        <>
          <div className="detail-bar">
            <span className="detail-title">{selected.label}</span>
            <span className="muted small mono">{selected.kind === 'navigate' ? '' : selected.detail}</span>
            <span className="grow" />
            <label className="check-sm">
              <input type="checkbox" checked={apiOnly} onChange={(e) => setApiOnly(e.target.checked)} /> API and pages only
            </label>
          </div>
          <RequestSplit requests={requests} all={all} pageHost={hostOf(tab?.url)} emptyText="No matching requests in this action." />
        </>
      ) : (
        shown.length > 0 && <div className="panel-empty">Select an action to see the requests it caused.</div>
      )}
    </div>
  )
}

function ActionRow({ a, selected, identity, onSelect }: { a: BrowserAction; selected: boolean; identity?: { color: string; name: string }; onSelect: () => void }) {
  return (
    <div className={`mrow${selected ? ' selected' : ''}`} onClick={onSelect} {...clickableRowProps(onSelect)} aria-description={a.detail}>
      <span className={`kind-pill k-${a.kind}`}>{KIND_LABEL[a.kind]}</span>
      {identity && <span className="id-dot" style={{ background: identity.color }} title={`Identity: ${identity.name}`} />}
      <span className="mlabel">{a.label}</span>
      <span className="muted small nowrap">
        {a.requestIds.length} req{a.apiCount ? ` · ${a.apiCount} API` : ''}
      </span>
      <span className={`mstatus ${statusCls(a.worstStatus)}`}>{a.worstStatus || ''}</span>
      <span className="mtime">{formatClock(a.at).slice(0, 8)}</span>
    </div>
  )
}
