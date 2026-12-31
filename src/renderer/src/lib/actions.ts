import type { NetworkRequest } from '@shared/types'
import { clearBodyCaches } from './useBody'
import { findJwt } from '@shared/jwt'
import { getHeader, toCurl, toFetch, toFfuf, toPythonRequests } from '@shared/http'
import { siteOf } from '@shared/sites'
import { replayFromCaptured } from '@shared/replay'
import { copyText } from './clipboard'
import { requestText } from './message'
import { sendToDecoder } from '@/decoderStore'
import { useNet } from '@/netStore'
import { activeTab, useUi } from '@/store'
import { useTraffic } from '@/traffic'
import { useWs } from '@/wsStore'
import { isCurrentProject, projectGeneration } from './projectGeneration'
import { ipcMessage } from './ipcError'
import { runIpc } from './runIpc'

async function bodyOf(req: NetworkRequest): Promise<string> {
  return req.postData ?? (req.hasPostData ? ((await window.wirestoat.traffic.getPostData(req.id)) ?? '') : '')
}

export async function copyUrl(req: NetworkRequest): Promise<void> {
  await copyText(req.url, 'URL copied')
}

export async function copyCurl(req: NetworkRequest): Promise<void> {
  await copyText(toCurl(replayFromCaptured(req, await bodyOf(req))), 'cURL command copied')
}

export async function copyPython(req: NetworkRequest): Promise<void> {
  await copyText(toPythonRequests(replayFromCaptured(req, await bodyOf(req))), 'Python requests snippet copied')
}

export async function copyFetch(req: NetworkRequest): Promise<void> {
  await copyText(toFetch(replayFromCaptured(req, await bodyOf(req))), 'fetch snippet copied')
}

export async function copyFfuf(req: NetworkRequest): Promise<void> {
  await copyText(toFfuf(replayFromCaptured(req, await bodyOf(req))), 'ffuf command copied')
}

export async function importHar(): Promise<void> {
  try {
    const res = await window.wirestoat.traffic.importHar()
    if (res) useUi.getState().notify(`Imported ${res.count} request${res.count === 1 ? '' : 's'} from HAR`, 'success')
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    useUi.getState().notify(msg.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), 'error')
  }
}

export async function exportHar(requestIds?: string[]): Promise<void> {
  try {
    const res = await window.wirestoat.traffic.exportHar(requestIds ? { requestIds } : undefined)
    if (res) useUi.getState().notify(`Exported ${res.count} request${res.count === 1 ? '' : 's'} to ${res.path}`, 'success')
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    useUi.getState().notify(msg.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), 'error')
  }
}

export async function copyRequest(req: NetworkRequest): Promise<void> {
  await copyText(requestText(req, await bodyOf(req)), 'Request copied')
}

export function decodeAuthorization(req: NetworkRequest): void {
  const header = getHeader(req.headers, 'authorization') ?? ''
  const jwt = findJwt(header)
  if (jwt) sendToDecoder(jwt)
  else useUi.getState().notify(header ? 'Authorization header does not contain a JWT' : 'No Authorization header on this request')
}

export function filterByHost(req: NetworkRequest): void {
  const net = useNet.getState()
  const q = net.query.replace(/(^|\s)-?host:\S+/g, '').trim()
  net.setQuery(`${q} host:${req.host}`.trim())
}

/* ---- app-level commands shared by menus and the command palette ---------- */

export function clearTraffic(): void {
  const gen = projectGeneration()
  const { allTabs, select } = useNet.getState()
  const id = allTabs ? undefined : activeTab(useUi.getState())?.id
  void window.wirestoat.traffic
    .clear(id)
    .then(() => {
      if (!isCurrentProject(gen)) return
      useTraffic.getState().clear(id)
      clearBodyCaches()
      const { map } = useTraffic.getState()
      useWs.getState().retain((rid) => map.has(rid))
    })
    .catch((e) => isCurrentProject(gen) && useUi.getState().notify(ipcMessage(e), 'error'))
  select(null)
}

export function focusTrafficFilter(): void {
  useUi.getState().showWorkspace('traffic', 'requests')
  setTimeout(() => {
    const input = document.querySelector<HTMLInputElement>('.net-toolbar .search input')
    input?.focus()
    input?.select()
  }, 0)
}

/**
 * Route ⌘F (`focusSearch`): open in-pane Find when the user is inside a BodyView or RequestFields
 * editor (or on Repeater / Intercept / Intruder / Automate where a findable pane is active),
 * otherwise jump to the Traffic filter input.
 */
export function triggerFindOrFilter(): void {
  const dispatchFind = (el: Element | null): boolean => {
    if (!el) return false
    const ev = new CustomEvent('wirestoat:open-find', { cancelable: true, bubbles: false })
    el.dispatchEvent(ev)
    return ev.defaultPrevented
  }
  const active = document.activeElement
  if (active) {
    const bodyView = active.closest('.body-view')
    if (dispatchFind(bodyView)) return
    const editorScope = active.closest('[data-find-scope="editor"]')
    if (dispatchFind(editorScope)) return
  }
  const ws = useUi.getState().workspaceTab
  if (ws === 'replay' || ws === 'intercept' || ws === 'intruder' || ws === 'automate') {
    const toolPane = document.querySelector('.tool-pane')
    if (toolPane) {
      if (dispatchFind(toolPane.querySelector('[data-find-scope="editor"]'))) return
      if (dispatchFind(toolPane.querySelector('.body-view'))) return
    }
  }
  focusTrafficFilter()
}

/** Show a captured request in Traffic, widening the list to every tab if needed. */
export function revealRequest(req: NetworkRequest): void {
  const ui = useUi.getState()
  const net = useNet.getState()
  const site = siteOf(req.url)
  if (ui.siteFilter && site && ui.siteFilter !== site) ui.setSiteFilter(null)
  if (req.tabId !== ui.activeTabId) net.setAllTabs(true)
  // The row must actually be visible, so drop filters that could hide it.
  net.setQuery('')
  net.setQuick('all')
  net.setOnlyInScope(false)
  net.select(req.id)
  ui.showWorkspace('traffic', 'requests')
}

/** Open a captured request's URL in a new tab with the same session (GET only; the browser re-sends it). */
export function openInBrowser(req: NetworkRequest): void {
  const ui = useUi.getState()
  void runIpc(window.wirestoat.tab.create({ url: req.url, sessionId: req.sessionId }))
  if (!ui.browserDetached && ui.workspaceTab !== 'browser' && !ui.browserShown) ui.setLayout({ browserShown: true })
}

/** Restrict every traffic view to this request's site. */
export function filterBySite(req: NetworkRequest): void {
  useUi.getState().setSiteFilter(req.host)
  useUi.getState().notify(`Showing ${req.host} only. Site: All Sites to undo`)
}

/** Open the current page (or a blank tab) in a new tab that uses another identity. */
export function openPageAs(sessionId: string): void {
  const tab = activeTab(useUi.getState())
  const url = tab && tab.url !== 'about:blank' ? tab.url : undefined
  void runIpc(window.wirestoat.tab.create({ url, sessionId }))
}

export function setTabIdentity(sessionId: string): void {
  const tab = activeTab(useUi.getState())
  if (tab) void runIpc(window.wirestoat.tab.setSession(tab.id, sessionId))
}

export function currentHost(): string | null {
  const url = activeTab(useUi.getState())?.url
  if (!url?.startsWith('http')) return null
  try {
    return new URL(url).host
  } catch {
    return null
  }
}

export function addToScope(pattern: string): void {
  const gen = projectGeneration()
  const { setScope, notify } = useUi.getState()
  void window.wirestoat.scope
    .add(pattern, 'include')
    .then((rules) => {
      if (!isCurrentProject(gen)) return
      setScope(rules)
      notify(`${pattern} added to scope`)
    })
    .catch((e) => isCurrentProject(gen) && notify(ipcMessage(e), 'error'))
}
