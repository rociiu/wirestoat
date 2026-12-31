import { BaseWindow, BrowserWindow, Menu, WebContentsView, clipboard, type MenuItemConstructorOptions, type WebContents } from 'electron'
import { randomUUID } from 'node:crypto'
import type { Bounds } from '@shared/ipc'
import type { BrowserAuthPrompt, BrowserSession, BrowserTab } from '@shared/types'
import { normalizeAddress } from '@shared/url'
import { isAllowedPageNavigation, isHttpUrl, partitionFor, prepareSession } from './security'

export interface ManagedTab {
  id: string
  sessionId: string
  view: WebContentsView
  state: BrowserTab
  /** URL the user asked for when a load failed, so reload retries the right thing. */
  failedUrl?: string
  /** The start screen is part of the shell. Boot the native page on first navigation. */
  ready?: Promise<void>
  /** Monotonic navigation counter so rapid navigations during boot don't race. */
  navSeq?: number
}

export interface TabHooks {
  getSession(id: string): BrowserSession | undefined
  /** A WebContents was created for a tab (also on session switch). Navigation waits for the promise. */
  attached(tab: ManagedTab): Promise<void> | void
  /** The tab's WebContents is about to be destroyed. */
  detached(tab: ManagedTab): void
  /** A popup window (window.open, e.g. OAuth/SSO) was opened from a tab; attach capture to it. */
  popupAttached?(popupId: string, tabId: string, sessionId: string, webContents: WebContents): Promise<void> | void
  /** A popup window closed. */
  popupDetached?(popupId: string): void
  /** True when the project allows ignoring TLS cert errors for `host`. */
  shouldIgnoreCertError?(host: string): boolean
  /** Fired when page DevTools closes so capture can automatically re-attach if detached. */
  devToolsClosed?(tab: ManagedTab): Promise<void> | void
  /** Fired when a page or proxy requests HTTP Basic/Digest/NTLM credentials. */
  onAuthRequired?(
    tab: ManagedTab,
    info: Omit<BrowserAuthPrompt, 'id' | 'tabId'>,
    callback: (username?: string, password?: string) => void,
    ownerId?: string
  ): void
  /** Fired when pending HTTP auth prompts for `ownerId` (tabId or popupId) should be cancelled. */
  onAuthCancel?(ownerId: string): void
  changed(state: { tabs: BrowserTab[]; activeTabId: string | null; detached: boolean }): void
  sendToDecoder(text: string): void
}

export function stripPort(host: string): string {
  const clean = host.trim().toLowerCase()
  if (clean.startsWith('[')) {
    const end = clean.indexOf(']')
    return end > 0 ? clean.slice(1, end) : clean
  }
  const firstColon = clean.indexOf(':')
  const lastColon = clean.lastIndexOf(':')
  // Bare IPv6 literals contain multiple colons and no port.
  if (firstColon !== -1 && firstColon !== lastColon) return clean
  if (lastColon > 0 && /^\d+$/.test(clean.slice(lastColon + 1))) return clean.slice(0, lastColon)
  return clean
}

function hasExplicitPort(host: string): boolean {
  const clean = host.trim().toLowerCase()
  if (clean.startsWith('[')) return /^\[[^\]]+\]:\d+$/.test(clean)
  const firstColon = clean.indexOf(':')
  const lastColon = clean.lastIndexOf(':')
  return lastColon > 0 && firstColon === lastColon && /^\d+$/.test(clean.slice(lastColon + 1))
}

function buildAuthContext(reqUrl: string, topUrl: string, isProxy: boolean, isPopup: boolean): Pick<BrowserAuthPrompt, 'pageOrigin' | 'isPopup' | 'crossOrigin'> {
  let pageOrigin: string | undefined
  let reqOrigin: string | undefined
  try {
    const t = new URL(topUrl)
    if (t.protocol === 'http:' || t.protocol === 'https:') pageOrigin = t.origin
  } catch {
    /* ignore */
  }
  try {
    const r = new URL(reqUrl)
    if (r.protocol === 'http:' || r.protocol === 'https:') reqOrigin = r.origin
  } catch {
    /* ignore */
  }
  const crossOrigin = !isProxy && !!pageOrigin && !!reqOrigin && pageOrigin !== reqOrigin
  return {
    ...(pageOrigin ? { pageOrigin } : {}),
    ...(isPopup ? { isPopup: true } : {}),
    ...(crossOrigin ? { crossOrigin: true } : {})
  }
}

function hostWithDefaultHttpsPort(urlStr: string): string {
  try {
    const u = new URL(urlStr)
    const hostname = u.hostname.toLowerCase()
    const port = u.port || (u.protocol === 'http:' ? '80' : '443')
    const bracketed = hostname.includes(':') && !hostname.startsWith('[') ? `[${hostname}]` : hostname
    return `${bracketed}:${port}`
  } catch {
    return ''
  }
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

function errorPage(url: string, description: string): string {
  const html = `<!doctype html><meta charset="utf-8"><title>Failed to load</title>
<style>body{margin:0;height:100vh;display:grid;place-items:center;background:#15171c;color:#c9ced8;font:14px -apple-system,system-ui,sans-serif}
main{max-width:520px;padding:24px}h1{font-size:16px;font-weight:600;margin:0 0 8px;color:#e6e9ef}code{color:#9aa4b5;word-break:break-all}p{line-height:1.5}</style>
<main><h1>This page could not be loaded</h1><p><code>${escapeHtml(url)}</code></p><p>${escapeHtml(description)}</p></main>`
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`
}

const MAX_POPUPS = 12
const MAX_FAVICON_BYTES = 100 * 1024
const FAVICON_TIMEOUT_MS = 5000
const ALLOWED_FAVICON_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/x-icon',
  'image/vnd.microsoft.icon'
])

/** Fetch a favicon with a hard streaming byte limit, timeout, and exact MIME allow-list. */
export async function fetchBoundedFavicon(
  fetchFn: (url: string, init?: RequestInit) => Promise<Response>,
  url: string,
  maxBytes = MAX_FAVICON_BYTES,
  timeoutMs = FAVICON_TIMEOUT_MS
): Promise<string | null> {
  if (!isHttpUrl(url)) return null
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const res = await fetchFn(url, { signal: ctrl.signal })
    if (!res.ok) return null
    const rawType = res.headers.get('content-type') ?? ''
    // Reject comma-joined multi-Content-Type headers and strip parameters before exact allow-list lookup.
    if (rawType.includes(',')) return null
    const mime = rawType.split(';')[0].trim().toLowerCase()
    if (!ALLOWED_FAVICON_MIMES.has(mime)) return null
    const cl = Number(res.headers.get('content-length'))
    if (Number.isFinite(cl) && cl > maxBytes) {
      ctrl.abort()
      return null
    }
    let buf: Buffer
    if (res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader()
      const chunks: Buffer[] = []
      let total = 0
      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          if (!value) continue
          total += value.byteLength
          if (total > maxBytes) {
            await reader.cancel().catch(() => {})
            ctrl.abort()
            return null
          }
          chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength))
        }
      } finally {
        reader.releaseLock()
      }
      buf = Buffer.concat(chunks, total)
    } else {
      buf = Buffer.from(await res.arrayBuffer())
      if (buf.length > maxBytes) return null
    }
    if (!buf.length) return null
    return `data:${mime};base64,${buf.toString('base64')}`
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

interface ManagedPopup {
  win: BrowserWindow
  tabId: string
  sessionId: string
  certErrorHost?: string
}

export class TabManager {
  private tabs = new Map<string, ManagedTab>()
  private order: string[] = []
  private activeId: string | null = null
  private bounds: Bounds = { x: 0, y: 0, width: 0, height: 0 }
  private visible = true
  private notifyTimer: NodeJS.Timeout | null = null
  /** When set, the active page lives in this separate window instead of the main one. */
  private detachWin: BaseWindow | null = null
  /** Open OAuth/SSO popup windows preserving window.opener, closed on tab close/session switch/dispose. */
  private popups = new Map<string, ManagedPopup>()
  /** Hosts the user explicitly allowed past a TLS certificate error, scoped by sessionId. */
  private allowedCertHosts = new Map<string, Set<string>>()

  constructor(
    private win: BaseWindow,
    private hooks: TabHooks
  ) {}

  list(): BrowserTab[] {
    return this.order.map((id) => this.tabs.get(id)!.state)
  }
  setCaptureError(id: string, error: string | null): void {
    const tab = this.tabs.get(id)
    if (!tab) return
    tab.state.captureError = error
    this.notify()
  }
  get activeTabId(): string | null {
    return this.activeId
  }
  get(id: string): ManagedTab | undefined {
    return this.tabs.get(id)
  }
  active(): ManagedTab | undefined {
    return this.activeId ? this.tabs.get(this.activeId) : undefined
  }

  // ---- lifecycle ----------------------------------------------------------

  create(opts: { url?: string; sessionId: string; id?: string; insertAt?: number; activate?: boolean }): string {
    const session = this.hooks.getSession(opts.sessionId)
    if (!session) throw new Error(`Unknown session ${opts.sessionId}`)
    const id = opts.id ?? randomUUID()
    const view = this.makeView(session, id)
    const tab: ManagedTab = {
      id,
      sessionId: session.id,
      view,
      state: {
        id,
        sessionId: session.id,
        url: 'about:blank',
        title: 'New Tab',
        favicon: null,
        loading: false,
        canGoBack: false,
        canGoForward: false,
        secure: false,
        error: null
      }
    }
    this.tabs.set(id, tab)
    if (opts.insertAt !== undefined) this.order.splice(opts.insertAt, 0, id)
    else this.order.push(id)
    this.wire(tab)
    if (opts.activate !== false) this.activate(id)
    if (opts.url) this.navigate(id, opts.url)
    this.notify()
    return id
  }

  /**
   * A WebContents has no renderer (and CDP commands hang) until its first
   * navigation commits, so boot it on about:blank before attaching capture.
   */
  private async instrument(tab: ManagedTab): Promise<void> {
    const view = tab.view
    try {
      await view.webContents.loadURL('about:blank')
      // Closed (e.g. by a project switch) or moved to another session while booting:
      // attaching now would start a capture that nothing ever stops.
      if (this.tabs.get(tab.id) !== tab || tab.view !== view || view.webContents.isDestroyed()) return
      await this.hooks.attached(tab)
    } catch {
      /* capture is best-effort; the tab still works */
    }
  }

  private makeView(session: BrowserSession, _tabId: string): WebContentsView {
    const partition = partitionFor(session)
    prepareSession(partition)
    return new WebContentsView({
      webPreferences: {
        partition,
        // Untrusted content: no Node, no preload, isolated and sandboxed.
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        allowRunningInsecureContent: false,
        safeDialogs: true,
        webviewTag: false,
        spellcheck: false
      }
    })
  }

  private closePopupsForTab(tabId: string): void {
    for (const [popupId, entry] of [...this.popups.entries()]) {
      if (entry.tabId !== tabId) continue
      this.popups.delete(popupId)
      this.hooks.popupDetached?.(popupId)
      if (!entry.win.isDestroyed()) entry.win.destroy()
    }
  }

  close(id: string): void {
    const tab = this.tabs.get(id)
    if (!tab) return
    const idx = this.order.indexOf(id)
    this.closePopupsForTab(id)
    this.destroyView(tab)
    this.tabs.delete(id)
    this.order.splice(idx, 1)
    if (this.activeId === id) {
      this.activeId = null
      const next = this.order[Math.min(idx, this.order.length - 1)]
      if (next) this.activate(next)
    }
    this.layout()
    this.notify()
  }

  closeAll(): void {
    this.setDetached(false)
    for (const [popupId, entry] of [...this.popups.entries()]) {
      this.popups.delete(popupId)
      this.hooks.popupDetached?.(popupId)
      if (!entry.win.isDestroyed()) entry.win.destroy()
    }
    this.popups.clear()
    for (const id of [...this.order]) this.close(id)
    if (this.notifyTimer) {
      clearTimeout(this.notifyTimer)
      this.notifyTimer = null
    }
  }

  private matchesAllowedEntry(allowed: Set<string>, clean: string, bare: string, explicitPort: boolean): boolean {
    if (allowed.has(clean)) return true
    if (explicitPort) {
      // Bare host entry (e.g. from subresource error banner without port) matches default :443 only,
      // while host:8443 never widens to host:443.
      return clean.endsWith(':443') && allowed.has(bare)
    }
    if (allowed.has(bare)) return true
    // Bare hostname lookup (e.g. Chromium setCertificateVerifyProc, which provides no port):
    // match any allowed port for that exact hostname within the same session.
    for (const entry of allowed) {
      if (stripPort(entry) === bare) return true
    }
    return false
  }

  /** Check whether a host or bare hostname has been trusted (session-allowed or project ignoreTlsErrors). */
  isCertHostAllowed(hostOrHostname: string, sessionId?: string): boolean {
    const clean = hostOrHostname.trim().toLowerCase()
    if (!clean) return false
    const bare = stripPort(clean)
    if (this.hooks.shouldIgnoreCertError?.(clean) || this.hooks.shouldIgnoreCertError?.(bare)) return true
    const explicitPort = hasExplicitPort(clean)
    if (sessionId) {
      const set = this.allowedCertHosts.get(sessionId)
      return !!set && this.matchesAllowedEntry(set, clean, bare, explicitPort)
    }
    for (const set of this.allowedCertHosts.values()) {
      if (this.matchesAllowedEntry(set, clean, bare, explicitPort)) return true
    }
    return false
  }

  /** Record a subresource/XHR/fetch/WS TLS error caught at the Chromium session layer so the user can trust it. */
  noteSubresourceCertError(sessionId: string, hostname: string, error: string): void {
    const clean = hostname.trim().toLowerCase()
    if (!clean || this.isCertHostAllowed(clean, sessionId)) return
    const sessionTabs = [...this.tabs.values()].filter((t) => t.sessionId === sessionId)
    const active = this.active()
    // Prefer a tab actually visiting that hostname, then the active tab of the session, then any navigated tab in the session.
    const target =
      sessionTabs.find((t) => {
        try {
          return stripPort(new URL(t.state.url).host) === stripPort(clean)
        } catch {
          return false
        }
      }) ??
      (active && active.sessionId === sessionId ? active : undefined) ??
      sessionTabs.find((t) => t.state.url && t.state.url !== 'about:blank') ??
      sessionTabs[0]
    if (!target) return
    if (target.state.certError && stripPort(target.state.certError.host) === stripPort(clean)) return
    target.state.certError = { host: clean, url: `https://${clean}`, error }
    this.notify()
  }

  /** Allow a host[:port] past TLS certificate errors for its session, and reload affected tabs and popups. */
  allowCertHost(host: string, sessionId?: string): void {
    const clean = host.trim().toLowerCase()
    if (!clean) return
    const bare = stripPort(clean)
    const targetSessions = new Set<string>()
    if (sessionId) {
      targetSessions.add(sessionId)
    } else {
      for (const tab of this.tabs.values()) {
        const errHost = tab.state.certError?.host.toLowerCase()
        if (errHost && (errHost === clean || stripPort(errHost) === bare)) targetSessions.add(tab.sessionId)
      }
      for (const entry of this.popups.values()) {
        const errHost = entry.certErrorHost?.toLowerCase()
        if (errHost && (errHost === clean || stripPort(errHost) === bare)) targetSessions.add(entry.sessionId)
      }
      if (!targetSessions.size) {
        const activeSid = this.active()?.sessionId
        targetSessions.add(activeSid ?? '__global__')
      }
    }
    for (const sid of targetSessions) {
      let set = this.allowedCertHosts.get(sid)
      if (!set) this.allowedCertHosts.set(sid, (set = new Set()))
      set.add(clean)
    }
    for (const tab of this.tabs.values()) {
      if (!targetSessions.has(tab.sessionId) && !targetSessions.has('__global__')) continue
      const errHost = tab.state.certError?.host.toLowerCase()
      if (errHost && (errHost === clean || stripPort(errHost) === bare)) {
        tab.state.certError = null
        tab.state.error = null
        this.reload(tab.id)
      }
    }
    for (const entry of this.popups.values()) {
      if (!targetSessions.has(entry.sessionId) && !targetSessions.has('__global__')) continue
      const errHost = entry.certErrorHost?.toLowerCase()
      if (errHost && (errHost === clean || stripPort(errHost) === bare)) {
        entry.certErrorHost = undefined
        if (!entry.win.isDestroyed()) entry.win.webContents.reload()
      }
    }
    this.notify()
  }

  /** Open or close detached Chrome DevTools for a tab's inspected page. */
  toggleDevTools(id: string): void {
    const tab = this.tabs.get(id)
    if (!tab || tab.view.webContents.isDestroyed()) return
    const wc = tab.view.webContents
    if (wc.isDevToolsOpened()) wc.closeDevTools()
    else wc.openDevTools({ mode: 'detach' })
  }

  clearAllowedCertHosts(): void {
    this.allowedCertHosts.clear()
  }

  private removeFrom(win: BaseWindow, view: WebContentsView): void {
    try {
      win.contentView.removeChildView(view)
    } catch {
      /* not attached */
    }
  }

  private destroyView(tab: ManagedTab): void {
    this.hooks.detached(tab)
    this.removeFrom(this.win, tab.view)
    if (this.detachWin) this.removeFrom(this.detachWin, tab.view)
    if (!tab.view.webContents.isDestroyed()) tab.view.webContents.close()
  }

  // ---- detached window ----------------------------------------------------

  isDetached(): boolean {
    return !!this.detachWin
  }

  /** Pop the persistent browser into its own OS window (or re-dock it). Page state is never lost. */
  setDetached(on: boolean): void {
    if (on === !!this.detachWin) return
    if (on) this.openDetached()
    else if (this.detachWin && !this.detachWin.isDestroyed()) this.detachWin.close()
  }

  private openDetached(): void {
    const win = new BaseWindow({
      width: 1024,
      height: 720,
      title: 'Wirestoat Browser',
      backgroundColor: '#15171c'
    })
    this.detachWin = win
    win.on('resize', () => this.layout())
    win.on('close', () => {
      // Detach the shared view before this window is destroyed, so re-docking keeps the live page.
      const active = this.active()
      if (active) this.removeFrom(win, active.view)
      if (this.detachWin === win) this.detachWin = null
      this.layout()
      this.notify()
    })
    this.layout()
    this.notify()
  }

  /** Move a tab into another session: same tab id and URL, fresh cookie jar / storage. */
  setSession(id: string, sessionId: string): void {
    const tab = this.tabs.get(id)
    const session = this.hooks.getSession(sessionId)
    if (!tab || !session || tab.sessionId === sessionId) return
    const url = tab.failedUrl ?? tab.state.url
    const wasActive = this.activeId === id
    this.closePopupsForTab(id)
    this.destroyView(tab)
    tab.view = this.makeView(session, id)
    tab.sessionId = sessionId
    tab.failedUrl = undefined
    tab.navSeq = (tab.navSeq ?? 0) + 1
    tab.state = { ...tab.state, sessionId, loading: false, canGoBack: false, canGoForward: false, error: null, certError: null, captureError: null, favicon: null }
    this.wire(tab)
    tab.ready = undefined
    if (wasActive) this.layout()
    if (url && url !== 'about:blank') this.navigate(id, url)
    this.notify()
  }

  activate(id: string): void {
    if (!this.tabs.has(id)) return
    this.activeId = id
    this.layout()
    this.notify()
  }

  /** Ensure a tab (including blank `about:blank` tabs) has its CDP capture attached immediately. */
  async ensureReady(id: string): Promise<void> {
    const tab = this.tabs.get(id)
    if (!tab) return
    tab.ready ??= this.instrument(tab)
    await tab.ready
  }

  // ---- navigation ---------------------------------------------------------

  navigate(id: string, input: string): void {
    const tab = this.tabs.get(id)
    if (!tab) return
    const url = normalizeAddress(input)
    if (
      url !== 'about:blank' &&
      !/^https?:\/\//i.test(url) &&
      !/^view-source:https?:\/\//i.test(url) &&
      !/^data:text\/(plain|html)/i.test(url)
    ) {
      tab.state.error = `Blocked navigation to unsupported scheme: ${url.split(':')[0]}:`
      this.notify()
      return
    }
    tab.failedUrl = undefined
    tab.state.error = null
    tab.state.certError = null
    const seq = (tab.navSeq = (tab.navSeq ?? 0) + 1)
    if (!tab.ready && url === 'about:blank') return
    const view = tab.view
    tab.ready ??= this.instrument(tab)
    void tab.ready.then(() => {
      // The tab may have closed, navigated elsewhere, or acquired a different view during startup.
      if (this.tabs.get(id) !== tab || tab.view !== view || tab.navSeq !== seq || view.webContents.isDestroyed()) return
      return view.webContents.loadURL(url).catch(() => {
        /* did-fail-load reports the error */
      })
    })
    if (tab.state.url === 'about:blank') tab.state.url = url
    this.notify()
  }

  back(id: string): void {
    const wc = this.tabs.get(id)?.view.webContents
    if (wc && !wc.isDestroyed()) wc.navigationHistory.goBack()
  }
  forward(id: string): void {
    const wc = this.tabs.get(id)?.view.webContents
    if (wc && !wc.isDestroyed()) wc.navigationHistory.goForward()
  }
  reload(id: string): void {
    const tab = this.tabs.get(id)
    if (!tab) return
    if (tab.failedUrl) this.navigate(id, tab.failedUrl)
    else if (tab.ready && !tab.view.webContents.isDestroyed()) tab.view.webContents.reload()
  }
  hardReload(id: string): void {
    const tab = this.tabs.get(id)
    if (!tab) return
    if (tab.failedUrl) this.navigate(id, tab.failedUrl)
    else if (tab.ready && !tab.view.webContents.isDestroyed()) tab.view.webContents.reloadIgnoringCache()
  }
  stop(id: string): void {
    const wc = this.tabs.get(id)?.view.webContents
    if (wc && !wc.isDestroyed()) wc.stop()
  }

  // ---- layout -------------------------------------------------------------

  setBounds(b: Bounds): void {
    this.bounds = { x: Math.round(b.x), y: Math.round(b.y), width: Math.max(0, Math.round(b.width)), height: Math.max(0, Math.round(b.height)) }
    this.layout()
  }

  setVisible(v: boolean): void {
    this.visible = v
    this.layout()
  }

  private layout(): void {
    const active = this.active()
    // Closing the detached window during disposal must not reattach a page
    // to the already destroyed main window.
    if (this.win.isDestroyed() || this.detachWin?.isDestroyed()) return
    const target = this.detachWin ?? this.win
    const other = this.detachWin ? this.win : null
    // Only the active view is ever attached; make sure every other view is detached from both windows.
    for (const tab of this.tabs.values()) {
      if (tab === active) continue
      this.removeFrom(this.win, tab.view)
      if (this.detachWin) this.removeFrom(this.detachWin, tab.view)
    }
    if (!active) return
    if (other) this.removeFrom(other, active.view)

    let show: boolean
    let bounds: Bounds
    if (this.detachWin) {
      const [w, h] = this.detachWin.getContentSize()
      bounds = { x: 0, y: 0, width: w, height: h }
      // The detached window is always visible; only a blank tab shows the start screen instead.
      show = active.state.url !== 'about:blank' && w > 0
    } else {
      bounds = this.bounds
      // A blank tab shows Wirestoat's own start screen instead of an empty white view.
      show = this.visible && active.state.url !== 'about:blank' && this.bounds.width > 0
    }
    if (show) {
      target.contentView.addChildView(active.view) // re-adding moves it to the front
      active.view.setBounds(bounds)
    } else {
      this.removeFrom(target, active.view)
    }
  }

  // ---- events -------------------------------------------------------------

  private wire(tab: ManagedTab): void {
    const wc = tab.view.webContents
    const s = tab.state
    const sync = () => {
      if (wc.isDestroyed()) return
      s.canGoBack = wc.navigationHistory.canGoBack()
      s.canGoForward = wc.navigationHistory.canGoForward()
      this.notify()
    }

    const ownerSessionId = tab.sessionId
    const popupHandler = ({ url }: { url: string }) => {
      if (!isHttpUrl(url)) return { action: 'deny' as const }
      if (this.popups.size >= MAX_POPUPS) return { action: 'deny' as const }
      // Preserve window.opener for popup OAuth/SSO & postMessage flows inside a hardened same-session popup window.
      // Never fall back to Electron's defaultSession if the owning session was removed.
      const session = this.hooks.getSession(ownerSessionId)
      if (!session) return { action: 'deny' as const }
      const partition = partitionFor(session)
      prepareSession(partition)
      return {
        action: 'allow' as const,
        overrideBrowserWindowOptions: {
          width: 560,
          height: 680,
          autoHideMenuBar: true,
          backgroundColor: '#15171c',
          webPreferences: {
            partition,
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: true,
            webSecurity: true,
            allowRunningInsecureContent: false,
            safeDialogs: true,
            webviewTag: false,
            spellcheck: false
          }
        }
      }
    }

    const wirePopup = (childWin: BrowserWindow): void => {
      const popupId = `popup:${randomUUID()}`
      this.popups.set(popupId, { win: childWin, tabId: tab.id, sessionId: ownerSessionId })
      childWin.webContents.setWindowOpenHandler(popupHandler)
      childWin.webContents.on('did-create-window', wirePopup)
      childWin.webContents.on('will-navigate', (e, url) => {
        if (!isAllowedPageNavigation(url, { allowBlank: true })) e.preventDefault()
      })
      childWin.webContents.on('will-frame-navigate', (details) => {
        if (!isAllowedPageNavigation(details.url, { allowBlank: true, allowSrcdoc: true })) details.preventDefault()
      })
      childWin.webContents.on('will-redirect', (details) => {
        if (!isHttpUrl(details.url)) details.preventDefault()
      })
      childWin.webContents.on('certificate-error', (e, url, error, _cert, callback) => {
        const hostWithPort = hostWithDefaultHttpsPort(url)
        let displayHost = ''
        try {
          displayHost = new URL(url).host.toLowerCase()
        } catch {
          /* ignore */
        }
        if (hostWithPort && this.isCertHostAllowed(hostWithPort, ownerSessionId)) {
          e.preventDefault()
          callback(true)
        } else {
          const popupEntry = this.popups.get(popupId)
          if (popupEntry && (hostWithPort || displayHost)) popupEntry.certErrorHost = hostWithPort || displayHost
          const curState = this.tabs.get(tab.id)?.state
          if ((displayHost || hostWithPort) && curState) {
            curState.certError = { host: displayHost || hostWithPort, url, error }
            this.notify()
          }
          callback(false)
        }
      })
      childWin.webContents.on('did-navigate', () => {
        this.hooks.onAuthCancel?.(popupId)
      })
      childWin.webContents.on('render-process-gone', () => {
        this.hooks.onAuthCancel?.(popupId)
      })
      childWin.webContents.on('login', (event, details, authInfo, callback) => {
        if (!this.hooks.onAuthRequired) return
        event.preventDefault()
        const ctx = buildAuthContext(details.url, childWin.webContents.getURL(), !!authInfo.isProxy, true)
        this.hooks.onAuthRequired(
          tab,
          {
            url: details.url,
            host: authInfo.host,
            realm: authInfo.realm || '',
            scheme: authInfo.scheme || 'basic',
            isProxy: !!authInfo.isProxy,
            ...ctx
          },
          callback,
          popupId
        )
      })
      void this.hooks.popupAttached?.(popupId, tab.id, ownerSessionId, childWin.webContents)
      childWin.on('closed', () => {
        if (this.popups.delete(popupId)) {
          this.hooks.popupDetached?.(popupId)
        }
      })
    }

    wc.setWindowOpenHandler(popupHandler)
    wc.on('did-create-window', wirePopup)
    wc.on('will-navigate', (e, url) => {
      if (!isAllowedPageNavigation(url, { allowBlank: true, allowErrorDataPage: !!tab.failedUrl })) e.preventDefault()
    })
    wc.on('will-frame-navigate', (details) => {
      if (!isAllowedPageNavigation(details.url, { allowBlank: true, allowSrcdoc: true, allowErrorDataPage: details.isMainFrame && !!tab.failedUrl })) {
        details.preventDefault()
      }
    })
    wc.on('will-redirect', (details) => {
      if (!isHttpUrl(details.url)) details.preventDefault()
    })

    wc.on('did-start-loading', () => {
      s.loading = true
      this.notify()
    })
    wc.on('did-stop-loading', () => {
      s.loading = false
      sync()
    })
    let navGen = 0
    const onNavigate = (_e: unknown, url: string, inPage = false) => {
      if (!inPage) {
        navGen++
        s.favicon = null
        this.hooks.onAuthCancel?.(tab.id)
      }
      if (url.startsWith('data:text/html') && tab.failedUrl) {
        s.url = tab.failedUrl
        s.secure = false
      } else {
        s.url = url
        s.secure = url.startsWith('https:')
        s.error = null
        s.certError = null
        tab.failedUrl = undefined
      }
      this.layout()
      sync()
    }
    wc.on('did-navigate', (e, url) => onNavigate(e, url, false))
    wc.on('did-navigate-in-page', (_e, url, isMainFrame) => isMainFrame && onNavigate(null, url, true))
    wc.on('page-title-updated', (_e, title) => {
      s.title = title || s.url
      this.notify()
    })
    wc.on('page-favicon-updated', (_e, icons) => {
      // Fetched by the main process inside the tab's own session and handed to the UI as a
      // data: URL, so the privileged UI never makes a network request on a page's behalf.
      const icon = icons.find((i) => isHttpUrl(i))
      if (!icon) return
      const gen = navGen
      void fetchBoundedFavicon((u, init) => wc.session.fetch(u, init), icon).then((dataUrl) => {
        if (!dataUrl || gen !== navGen || wc.isDestroyed() || this.tabs.get(tab.id)?.view.webContents !== wc) return
        s.favicon = dataUrl
        this.notify()
      })
    })
    wc.on('did-fail-load', (_e, code, description, validatedURL, isMainFrame) => {
      if (!isMainFrame || code === -3 /* ERR_ABORTED */) return
      s.error = `${description} (${code})`
      s.secure = false
      tab.failedUrl = validatedURL
      s.url = validatedURL
      s.title = validatedURL
      wc.loadURL(errorPage(validatedURL, `${description} (${code})`)).catch(() => {})
    })
    wc.on('certificate-error', (e, url, error, _cert, callback) => {
      const hostWithPort = hostWithDefaultHttpsPort(url)
      let displayHost = ''
      try {
        displayHost = new URL(url).host.toLowerCase()
      } catch {
        /* ignore */
      }
      if (hostWithPort && this.isCertHostAllowed(hostWithPort, tab.sessionId)) {
        e.preventDefault()
        callback(true)
        return
      }
      s.secure = false
      s.error = `Certificate error: ${error}`
      s.certError = displayHost || hostWithPort ? { host: displayHost || hostWithPort, url, error } : null
      callback(false)
      this.notify()
    })
    wc.on('login', (event, details, authInfo, callback) => {
      if (!this.hooks.onAuthRequired) return
      event.preventDefault()
      const ctx = buildAuthContext(details.url, wc.getURL() || s.url, !!authInfo.isProxy, false)
      this.hooks.onAuthRequired(
        tab,
        {
          url: details.url,
          host: authInfo.host,
          realm: authInfo.realm || '',
          scheme: authInfo.scheme || 'basic',
          isProxy: !!authInfo.isProxy,
          ...ctx
        },
        callback,
        tab.id
      )
    })
    wc.on('devtools-closed', () => {
      void this.hooks.devToolsClosed?.(tab)
    })
    wc.on('render-process-gone', (_e, details) => {
      this.hooks.onAuthCancel?.(tab.id)
      s.error = `The page crashed (${details.reason})`
      s.loading = false
      this.notify()
    })
    wc.on('context-menu', (_e, params) => {
      if (wc.isDestroyed()) return
      const currentUrl = wc.getURL()
      const items: MenuItemConstructorOptions[] = []
      const selection = params.selectionText?.trim()
      if (selection) {
        items.push(
          { label: 'Copy', click: () => clipboard.writeText(selection) },
          { label: 'Send to Decoder', click: () => this.hooks.sendToDecoder(selection) },
          { type: 'separator' }
        )
      }
      if (params.linkURL) {
        if (/^https?:/i.test(params.linkURL)) {
          items.push({
            label: 'Open Link in New Tab',
            click: () => {
              if (!this.tabs.has(tab.id)) return
              this.create({ url: params.linkURL, sessionId: tab.sessionId, insertAt: this.order.indexOf(tab.id) + 1 })
            }
          })
        }
        items.push(
          { label: 'Copy Link Address', click: () => clipboard.writeText(params.linkURL) },
          { type: 'separator' }
        )
      }
      if (params.isEditable) items.push({ role: 'paste' }, { type: 'separator' })
      items.push(
        { label: 'Back', enabled: wc.navigationHistory.canGoBack(), click: () => this.back(tab.id) },
        { label: 'Forward', enabled: wc.navigationHistory.canGoForward(), click: () => this.forward(tab.id) },
        { label: 'Reload', click: () => this.reload(tab.id) },
        { type: 'separator' },
        {
          label: 'View Page Source',
          enabled: /^https?:/i.test(currentUrl),
          click: () => {
            if (wc.isDestroyed() || !this.tabs.has(tab.id)) return
            const url = wc.getURL()
            if (/^https?:/i.test(url)) {
              this.create({ url: `view-source:${url}`, sessionId: tab.sessionId, insertAt: this.order.indexOf(tab.id) + 1 })
            }
          }
        },
        { label: 'Inspect Element', click: () => { if (!wc.isDestroyed()) wc.inspectElement(params.x, params.y) } }
      )
      Menu.buildFromTemplate(items).popup({ window: BrowserWindow.fromWebContents(wc) ?? undefined })
    })
  }

  private notify(): void {
    if (this.notifyTimer) return
    this.notifyTimer = setTimeout(() => {
      this.notifyTimer = null
      this.hooks.changed({ tabs: this.list().map((t) => ({ ...t })), activeTabId: this.activeId, detached: !!this.detachWin })
    }, 16)
  }
}
