import type { Session } from 'electron'
import type { CookieInfo, DomMonitorState, DomStorageSnapshot, ExtendedStorageSnapshot } from '@shared/types'
import { CH } from '@shared/ipc'
import type { TabManager } from './browser/tabManager'
import type { TabCapture } from './capture/tabCapture'
import { cookieUrl } from './controllerHelpers'
import type { ProjectScopedService } from './projectLifecycle'

export interface StorageServiceDeps {
  tabs: TabManager
  captures: Map<string, TabCapture>
  send: (channel: string, payload: unknown) => void
}

/**
 * Manages per-tab cookies, DOM/extended storage inspection, and opt-in DOM Monitor state.
 */
export class StorageService implements ProjectScopedService {
  /** Tabs with DOM Monitor enabled (preserved across blank tabs and session switches). */
  private domMonitorTabs = new Set<string>()

  constructor(private readonly deps: StorageServiceDeps) {}

  onBeforeProjectSwitch(): void {
    this.domMonitorTabs.clear()
  }

  dispose(): void {
    this.domMonitorTabs.clear()
  }

  hasDomMonitor(tabId: string): boolean {
    return this.domMonitorTabs.has(tabId)
  }

  private tabSession(tabId: string): { ses: Session; url: string } | null {
    const tab = this.deps.tabs.get(tabId)
    if (!tab || tab.view.webContents.isDestroyed()) return null
    return { ses: tab.view.webContents.session, url: tab.state.url }
  }

  private originOf(tabId: string): string | null {
    const url = this.deps.tabs.get(tabId)?.state.url ?? ''
    try {
      const u = new URL(url)
      return /^https?:$/.test(u.protocol) ? u.origin : null
    } catch {
      return null
    }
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

  async setCookie(tabId: string, c: CookieInfo): Promise<void> {
    const t = this.tabSession(tabId)
    if (!t) return
    if (!c || typeof c.name !== 'string' || !c.name.trim()) throw new Error('Cookie name is required')
    const domain = typeof c.domain === 'string' ? c.domain.trim() : ''
    if (!domain) throw new Error('Cookie domain is required')
    const rawPath = typeof c.path === 'string' ? c.path.trim() : ''
    const path = !rawPath ? '/' : rawPath.startsWith('/') ? rawPath : `/${rawPath}`
    await t.ses.cookies.set({
      url: cookieUrl({ ...c, domain, path }),
      name: c.name.trim(),
      value: typeof c.value === 'string' ? c.value : '',
      // Only domain-scoped cookies (leading dot) carry an explicit domain; host-only ones must not.
      domain: domain.startsWith('.') ? domain : undefined,
      path,
      secure: !!c.secure,
      httpOnly: !!c.httpOnly,
      sameSite: c.sameSite === 'None' ? 'no_restriction' : c.sameSite === 'Lax' ? 'lax' : c.sameSite === 'Strict' ? 'strict' : 'unspecified',
      expirationDate: c.expires ? c.expires / 1000 : undefined
    })
  }

  async removeCookie(tabId: string, c: CookieInfo): Promise<void> {
    const t = this.tabSession(tabId)
    if (t) await t.ses.cookies.remove(cookieUrl(c), c.name)
  }

  async domStorage(tabId: string): Promise<DomStorageSnapshot | null> {
    const origin = this.originOf(tabId)
    const capture = this.deps.captures.get(tabId)
    return origin && capture ? capture.domStorage(origin) : null
  }

  async extendedStorage(tabId: string): Promise<ExtendedStorageSnapshot | null> {
    const origin = this.originOf(tabId)
    const capture = this.deps.captures.get(tabId)
    return origin && capture ? capture.extendedStorage(origin) : null
  }

  domMonitorState(tabId: string): DomMonitorState {
    const capture = this.deps.captures.get(tabId)
    return capture ? capture.domMonitorState() : { tabId, enabled: this.domMonitorTabs.has(tabId), events: [] }
  }

  async setDomMonitor(tabId: string, enabled: boolean): Promise<DomMonitorState> {
    if (enabled) this.domMonitorTabs.add(tabId)
    else this.domMonitorTabs.delete(tabId)
    let capture = this.deps.captures.get(tabId)
    if (!capture && enabled && this.deps.tabs.get(tabId)) {
      await this.deps.tabs.ensureReady(tabId)
      capture = this.deps.captures.get(tabId)
    }
    if (!capture) {
      const state: DomMonitorState = { tabId, enabled: this.domMonitorTabs.has(tabId), events: [] }
      this.deps.send(CH.domMonitor, state)
      return state
    }
    const state = await capture.setDomMonitor(enabled)
    this.deps.send(CH.domMonitor, state)
    return state
  }

  clearDomMonitor(tabId: string): DomMonitorState {
    const capture = this.deps.captures.get(tabId)
    return capture ? capture.clearDomMonitor() : { tabId, enabled: false, events: [] }
  }

  async setStorageItem(tabId: string, kind: 'local' | 'session', key: string, value: string): Promise<void> {
    const origin = this.originOf(tabId)
    if (origin) await this.deps.captures.get(tabId)?.setStorageItem(origin, kind, key, value)
  }

  async removeStorageItem(tabId: string, kind: 'local' | 'session', key: string): Promise<void> {
    const origin = this.originOf(tabId)
    if (origin) await this.deps.captures.get(tabId)?.removeStorageItem(origin, kind, key)
  }
}
