import { randomUUID } from 'node:crypto'
import { BaseWindow, session as electronSession, type BrowserWindow, type Session } from 'electron'
import type {
  AppSnapshot,
  BodyResult,
  BrowserSession,
  CookieInfo,
  DomStorageSnapshot,
  NetworkRequest,
  ReplayAttempt,
  ReplayRequest,
  ReplayRequestSnapshot,
  ScopeRule
} from '@shared/types'
import { CH, type ShortcutName } from '@shared/ipc'
import { isInScope } from '@shared/scope'
import { replayFromCaptured, replayName } from '@shared/replay'
import { partitionFor } from './browser/security'
import { TabManager, type ManagedTab } from './browser/tabManager'
import { ElectronCdp } from './capture/cdp'
import { TabCapture } from './capture/tabCapture'
import { TrafficStore } from './capture/trafficStore'
import { TracebitDb } from './db/database'
import { NodeHttpEngine, type HttpEngine } from './replay/engine'
import { ByteLru } from './util/lru'
import { Workspace } from './workspace'

/** How many persisted requests are restored into memory when a project opens. */
const RESTORE_LIMIT = 5000

/**
 * Owns the long-lived pieces (workspace, tabs, capture, replay) and is the
 * single place the IPC layer talks to. Everything the renderer can do goes
 * through here.
 */
export class Controller {
  readonly workspace: Workspace
  readonly tabs: TabManager
  readonly traffic: TrafficStore
  private captures = new Map<string, TabCapture>()
  private bodies = new ByteLru<BodyResult>(64 * 1024 * 1024)

  constructor(
    readonly db: TracebitDb,
    private ui: BrowserWindow,
    private engine: HttpEngine = new NodeHttpEngine()
  ) {
    this.workspace = new Workspace(db)
    this.traffic = new TrafficStore({
      send: (batch) => this.send(CH.traffic, batch),
      persist: (batch) => this.db.saveRequests(this.workspace.project.id, batch)
    })
    this.traffic.reset(db.listRequests(this.workspace.project.id, RESTORE_LIMIT))
    this.tabs = new TabManager(ui as unknown as BaseWindow, {
      getSession: (id) => this.workspace.session(id),
      attached: (tab) => this.onTabAttached(tab),
      detached: (tab) => this.onTabDetached(tab),
      changed: (state) => this.send(CH.tabs, state),
      sendToDecoder: (text) => this.send(CH.decoder, text)
    })
  }

  // ---- messaging to the (trusted) UI --------------------------------------

  send(channel: string, payload: unknown): void {
    if (!this.ui.isDestroyed() && !this.ui.webContents.isDestroyed()) this.ui.webContents.send(channel, payload)
  }

  shortcut(name: ShortcutName): void {
    // Menu accelerators fire while the page may have focus: hand focus back to the UI first.
    if (name === 'focusAddress' || name === 'focusSearch' || name === 'sendReplay' || name === 'palette') this.ui.webContents.focus()
    this.send(CH.shortcut, name)
  }

  // ---- tab instrumentation -------------------------------------------------

  private inScope = (url: string): boolean => isInScope(this.workspace.scope, url)

  private async onTabAttached(tab: ManagedTab): Promise<void> {
    const capture = new TabCapture(new ElectronCdp(tab.view.webContents), {
      tabId: tab.id,
      sessionId: tab.sessionId,
      newId: randomUUID,
      isInScope: this.inScope,
      onUpdate: (req) => this.traffic.upsert(req),
      bodies: this.bodies
    })
    this.captures.set(tab.id, capture)
    await capture.start()
  }

  private onTabDetached(tab: ManagedTab): void {
    this.captures.get(tab.id)?.stop()
    this.captures.delete(tab.id)
  }

  // ---- state ---------------------------------------------------------------

  snapshot(): AppSnapshot {
    return {
      projects: this.workspace.listProjects(),
      project: this.workspace.project,
      sessions: this.workspace.sessions,
      scope: this.workspace.scope,
      tabs: this.tabs.list(),
      activeTabId: this.tabs.activeTabId,
      requests: this.traffic.all(),
      replays: this.db.listReplays(this.workspace.project.id)
    }
  }

  /** Ensure at least one tab exists (first launch / after switching project). */
  ensureTab(): void {
    if (!this.tabs.list().length) this.tabs.create({ sessionId: this.workspace.defaultSession().id })
  }

  newTab(sessionId?: string, url?: string): string {
    const active = this.tabs.active()
    return this.tabs.create({ sessionId: sessionId ?? active?.sessionId ?? this.workspace.defaultSession().id, url })
  }

  closeActiveTab(): void {
    const id = this.tabs.activeTabId
    if (id) this.tabs.close(id)
    this.ensureTab()
  }

  createSession(name: string, ephemeral: boolean): BrowserSession {
    return this.workspace.addSession(name, ephemeral)
  }

  /** Close a session's tabs, drop it, and erase its cookies / storage / cache. */
  async removeSession(id: string): Promise<BrowserSession[]> {
    const session = this.workspace.session(id)
    if (!session || this.workspace.sessions.length <= 1) return this.workspace.sessions
    for (const t of this.tabs.list().filter((t) => t.sessionId === id)) this.tabs.close(t.id)
    this.workspace.removeSession(id)
    this.ensureTab()
    const ses = electronSession.fromPartition(partitionFor(session))
    await Promise.allSettled([ses.clearStorageData(), ses.clearCache(), ses.clearAuthCache()])
    return this.workspace.sessions
  }

  switchProject(action: () => void): AppSnapshot {
    this.traffic.flushNow()
    this.tabs.closeAll()
    this.bodies.clear()
    action()
    this.traffic.reset(this.db.listRequests(this.workspace.project.id, RESTORE_LIMIT))
    this.ensureTab()
    return this.snapshot()
  }

  // ---- scope ---------------------------------------------------------------

  addScope(pattern: string, kind: 'include' | 'exclude'): ScopeRule[] {
    this.workspace.addScope(pattern, kind)
    this.onScopeChanged()
    return this.workspace.scope
  }

  updateScope(rule: ScopeRule): ScopeRule[] {
    this.workspace.updateScope(rule)
    this.onScopeChanged()
    return this.workspace.scope
  }

  removeScope(id: string): ScopeRule[] {
    this.workspace.removeScope(id)
    this.onScopeChanged()
    return this.workspace.scope
  }

  private onScopeChanged(): void {
    this.traffic.rescope(this.inScope)
  }

  // ---- traffic -------------------------------------------------------------

  async getBody(id: string): Promise<BodyResult | { error: string }> {
    const cached = this.bodies.get(id)
    if (cached) return cached
    const req = this.traffic.get(id)
    if (!req) return { error: 'Request not found' }
    const capture = this.captures.get(req.tabId)
    if (!capture) return { error: 'The tab that made this request is closed, so its body is no longer available.' }
    try {
      return await capture.getBody(id)
    } catch (e) {
      return { error: bodyError(e) }
    }
  }

  async getPostData(id: string): Promise<string | null> {
    const req = this.traffic.get(id)
    if (!req) return null
    if (req.postData !== undefined) return req.postData
    try {
      return (await this.captures.get(req.tabId)?.getPostData(id)) ?? null
    } catch {
      return null
    }
  }

  clearTraffic(tabId?: string): void {
    this.traffic.clear(tabId)
    this.db.clearRequests(this.workspace.project.id, tabId)
  }

  // ---- replay ----------------------------------------------------------------

  async createReplay(opts: { fromRequestId?: string; request?: ReplayRequestSnapshot; name?: string }): Promise<ReplayRequest> {
    let request = opts.request
    let source: NetworkRequest | undefined
    if (!request && opts.fromRequestId) {
      source = this.traffic.get(opts.fromRequestId)
      if (!source) throw new Error('Request not found')
      request = replayFromCaptured(source, (await this.getPostData(source.id)) ?? undefined)
    }
    request ??= { method: 'GET', url: 'https://', headers: [], body: '' }
    const name = opts.name ?? replayName({ request })
    return this.db.createReplay(this.workspace.project.id, name, request, source?.id)
  }

  async sendReplay(id: string, request: ReplayRequestSnapshot): Promise<ReplayAttempt> {
    this.db.updateReplay(id, { request })
    const sentAt = Date.now()
    const result = await this.engine.send(request)
    return this.db.addAttempt(id, { request, response: result.response, error: result.error, sentAt, durationMs: result.durationMs })
  }

  // ---- storage ---------------------------------------------------------------

  private tabSession(tabId: string): { ses: Session; url: string } | null {
    const tab = this.tabs.get(tabId)
    if (!tab || tab.view.webContents.isDestroyed()) return null
    return { ses: tab.view.webContents.session, url: tab.state.url }
  }

  async getCookies(tabId: string, all = false): Promise<CookieInfo[]> {
    const t = this.tabSession(tabId)
    if (!t) return []
    const cookies = await t.ses.cookies.get(all || !/^https?:/.test(t.url) ? {} : { url: t.url })
    return cookies.map((c) => ({
      name: c.name,
      value: c.value,
      domain: c.domain ?? '',
      path: c.path ?? '/',
      secure: !!c.secure,
      httpOnly: !!c.httpOnly,
      sameSite: c.sameSite === 'no_restriction' ? 'None' : c.sameSite === 'lax' ? 'Lax' : c.sameSite === 'strict' ? 'Strict' : '',
      expires: c.session || c.expirationDate === undefined ? undefined : Math.round(c.expirationDate * 1000)
    }))
  }

  private cookieUrl(c: CookieInfo): string {
    return `${c.secure ? 'https' : 'http'}://${c.domain.replace(/^\./, '')}${c.path || '/'}`
  }

  async setCookie(tabId: string, c: CookieInfo): Promise<void> {
    const t = this.tabSession(tabId)
    if (!t) return
    await t.ses.cookies.set({
      url: this.cookieUrl(c),
      name: c.name,
      value: c.value,
      // Only domain-scoped cookies (leading dot) carry an explicit domain; host-only ones must not.
      domain: c.domain.startsWith('.') ? c.domain : undefined,
      path: c.path || '/',
      secure: c.secure,
      httpOnly: c.httpOnly,
      sameSite: c.sameSite === 'None' ? 'no_restriction' : c.sameSite === 'Lax' ? 'lax' : c.sameSite === 'Strict' ? 'strict' : 'unspecified',
      expirationDate: c.expires ? c.expires / 1000 : undefined
    })
  }

  async removeCookie(tabId: string, c: CookieInfo): Promise<void> {
    const t = this.tabSession(tabId)
    if (t) await t.ses.cookies.remove(this.cookieUrl(c), c.name)
  }

  private originOf(tabId: string): string | null {
    const url = this.tabs.get(tabId)?.state.url ?? ''
    try {
      const u = new URL(url)
      return /^https?:$/.test(u.protocol) ? u.origin : null
    } catch {
      return null
    }
  }

  async domStorage(tabId: string): Promise<DomStorageSnapshot | null> {
    const origin = this.originOf(tabId)
    const capture = this.captures.get(tabId)
    return origin && capture ? capture.domStorage(origin) : null
  }

  async setStorageItem(tabId: string, kind: 'local' | 'session', key: string, value: string): Promise<void> {
    const origin = this.originOf(tabId)
    if (origin) await this.captures.get(tabId)?.setStorageItem(origin, kind, key, value)
  }

  async removeStorageItem(tabId: string, kind: 'local' | 'session', key: string): Promise<void> {
    const origin = this.originOf(tabId)
    if (origin) await this.captures.get(tabId)?.removeStorageItem(origin, kind, key)
  }

  /** Handlers layered onto the IPC table. */
  extraHandlers(): Record<string, (...args: any[]) => unknown> { // eslint-disable-line @typescript-eslint/no-explicit-any
    const str = (v: unknown, what: string): string => {
      if (typeof v !== 'string') throw new Error(`${what} must be a string`)
      return v
    }
    const kind = (v: unknown): 'local' | 'session' => (v === 'session' ? 'session' : 'local')
    return {
      'traffic.getBody': (id) => this.getBody(str(id, 'id')),
      'traffic.getPostData': (id) => this.getPostData(str(id, 'id')),
      'traffic.clear': (tabId) => this.clearTraffic(typeof tabId === 'string' ? tabId : undefined),

      'replay.create': (opts) => this.createReplay(opts ?? {}),
      'replay.update': (id, patch) => this.db.updateReplay(str(id, 'id'), patch ?? {}),
      'replay.remove': (id) => this.db.removeReplay(str(id, 'id')),
      'replay.send': (id, request) => this.sendReplay(str(id, 'id'), request),
      'replay.attempts': (id) => this.db.listAttempts(str(id, 'id')),

      'storage.cookies': (tabId, all) => this.getCookies(str(tabId, 'tabId'), !!all),
      'storage.setCookie': (tabId, c) => this.setCookie(str(tabId, 'tabId'), c),
      'storage.removeCookie': (tabId, c) => this.removeCookie(str(tabId, 'tabId'), c),
      'storage.domStorage': (tabId) => this.domStorage(str(tabId, 'tabId')),
      'storage.setItem': (tabId, k, key, value) => this.setStorageItem(str(tabId, 'tabId'), kind(k), str(key, 'key'), str(value, 'value')),
      'storage.removeItem': (tabId, k, key) => this.removeStorageItem(str(tabId, 'tabId'), kind(k), str(key, 'key'))
    }
  }

  dispose(): void {
    this.traffic.flushNow()
    this.tabs.closeAll()
    this.db.close()
  }
}

function bodyError(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e)
  if (/No resource with given identifier|No data found/i.test(msg))
    return 'Chromium no longer holds this response body (it was evicted or the page navigated).'
  return msg
}
