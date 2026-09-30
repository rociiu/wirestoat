import type { NetworkRequest } from './types'
import { isApiRequest } from './endpoints'

/**
 * Browser Actions: traffic grouped by what the user did.
 *
 *  - Requests carrying `initiator.dom.interactionId` belong to that click / submit / keypress.
 *  - A top-level document load starts a "page load" action.
 *  - Other requests join the tab's most recent action if it started shortly
 *    before them (page subresources, follow-up calls); the rest is background.
 */

export type ActionKind = 'click' | 'submit' | 'change' | 'key' | 'navigate' | 'background'

export interface BrowserAction {
  id: string
  tabId: string
  sessionId: string
  kind: ActionKind
  label: string
  /** Selector for DOM actions, URL for page loads. */
  detail: string
  /** ms epoch when the action started. */
  at: number
  requestIds: string[]
  apiCount: number
  /** Highest status seen (0 = none yet / failed only). */
  worstStatus: number
}

/** Requests up to this long after an action starts are attributed to it. */
export const FOLLOW_MS = 3000

const KIND: Record<string, ActionKind> = { click: 'click', submit: 'submit', change: 'change', keydown: 'key' }

function quote(text: string | undefined): string {
  const t = (text ?? '').replace(/\s+/g, ' ').trim()
  return t ? `“${t.length > 40 ? `${t.slice(0, 39)}…` : t}”` : ''
}

function domLabel(kind: ActionKind, tag: string, selector: string, text?: string): string {
  const what = tag === 'a' ? 'link' : tag === 'input' || tag === 'textarea' || tag === 'select' ? 'field' : tag || 'element'
  const name = quote(text) || selector
  switch (kind) {
    case 'submit':
      return `Submitted form ${name}`
    case 'change':
      return `Changed ${what} ${name}`
    case 'key':
      return `Pressed a key in ${name}`
    default:
      return `Clicked ${what} ${name}`
  }
}

export function buildActions(requests: NetworkRequest[]): BrowserAction[] {
  const sorted = [...requests].sort((a, b) => a.timestamp - b.timestamp)
  const actions = new Map<string, BrowserAction>()
  const latestByTab = new Map<string, BrowserAction>()
  const add = (a: BrowserAction, r: NetworkRequest) => {
    a.requestIds.push(r.id)
    if (isApiRequest(r)) a.apiCount++
    a.worstStatus = Math.max(a.worstStatus, r.response?.status ?? 0)
  }
  const start = (a: Omit<BrowserAction, 'requestIds' | 'apiCount' | 'worstStatus'>): BrowserAction => {
    const full: BrowserAction = { ...a, requestIds: [], apiCount: 0, worstStatus: 0 }
    actions.set(full.id, full)
    const prev = latestByTab.get(a.tabId)
    if (!prev || prev.at <= full.at) latestByTab.set(a.tabId, full)
    return full
  }

  for (const r of sorted) {
    const dom = r.initiator.dom
    if (dom?.interactionId !== undefined) {
      const id = `${r.tabId}:i${dom.interactionId}`
      const kind = KIND[dom.eventType] ?? 'click'
      const a =
        actions.get(id) ??
        start({ id, tabId: r.tabId, sessionId: r.sessionId, kind, label: domLabel(kind, dom.tag, dom.selector, dom.text), detail: dom.selector, at: r.timestamp - dom.deltaMs })
      add(a, r)
      continue
    }
    if (r.resourceType === 'Document' && r.initiator.type !== 'script') {
      const where = r.path + (r.query ? `?${r.query}` : '')
      add(start({ id: `${r.tabId}:n${r.id}`, tabId: r.tabId, sessionId: r.sessionId, kind: 'navigate', label: `Loaded ${r.host}${where}`, detail: r.url, at: r.timestamp }), r)
      continue
    }
    const latest = latestByTab.get(r.tabId)
    if (latest && latest.kind !== 'background' && r.timestamp - latest.at <= FOLLOW_MS) {
      add(latest, r)
      continue
    }
    const bgId = `${r.tabId}:bg`
    const bg = actions.get(bgId) ?? start({ id: bgId, tabId: r.tabId, sessionId: r.sessionId, kind: 'background', label: 'Background requests', detail: 'Not tied to a user action', at: r.timestamp })
    // Background must never become the tab's "latest" action.
    if (latestByTab.get(r.tabId) === bg) latestByTab.delete(r.tabId)
    add(bg, r)
  }
  return [...actions.values()].sort((a, b) => a.at - b.at)
}
