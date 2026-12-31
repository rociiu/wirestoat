import type { BodyResult, CookieInfo, DomContext, DomMonitorState, DomStorageSnapshot, ExtendedStorageSnapshot, NetworkRequest, StorageItem, WsFrame } from '@shared/types'
import type { CdpTransport } from './cdp'
import { NetworkRecorder } from './recorder'
import { ByteLru } from '../util/lru'
import { InteractionTracker } from './interactions'
import { DomMonitor } from './domMonitor'

/* eslint-disable @typescript-eslint/no-explicit-any */

export interface TabCaptureDeps {
  tabId: string
  sessionId: string
  newId: () => string
  isInScope: (url: string) => boolean
  onUpdate: (req: NetworkRequest) => void
  onWsFrame?: (frame: WsFrame) => void
  onError?: (message: string) => void
  onDomMonitor?: (state: DomMonitorState) => void
  /** CDP `Fetch.requestPaused` (only while interception is on). `sessionId` is the child session, if any. */
  onPaused?: (params: any, sessionId: string | undefined) => void
  /** Called when an attached child iframe/worker CDP session detaches so paused items can be evicted. */
  onChildDetached?: (sessionId: string) => void
  /** Called when the root CDP debugger detaches (e.g. DevTools opened or target closed). */
  onDetached?: (reason: string) => void
  onBodyCached?: (requestId: string, body: BodyResult) => void
  bodies: ByteLru<BodyResult>
}

const TEXTUAL = /json|xml|html|text\/|javascript|ecmascript|css|x-www-form-urlencoded|graphql|svg/i
const EAGER_TYPES = new Set(['Document', 'XHR', 'Fetch', 'Script', 'Stylesheet', 'Other', 'Preflight'])
const EAGER_MAX_BYTES = 768 * 1024
const MAX_BODY_BYTES = 12 * 1024 * 1024
const TERMINAL_CDP_ERR = /session.*not found|target closed|detached|webcontents destroyed|cannot find context/i

function decodedLength(b: { body: string; base64Encoded: boolean }): number {
  if (!b.base64Encoded) return Buffer.byteLength(b.body)
  const pad = b.body.endsWith('==') ? 2 : b.body.endsWith('=') ? 1 : 0
  return Math.floor((b.body.length * 3) / 4) - pad
}

/**
 * Everything Wirestoat knows about one browser tab's network activity, driven
 * by CDP. Owns the recorder, response-body caching and DOM storage access.
 */
export class TabCapture {
  readonly recorder: NetworkRecorder
  private interactions = new InteractionTracker()
  readonly domMonitor: DomMonitor
  /** cdpId (possibly prefixed with the child session) -> child session id. */
  private childSessions = new Map<string, string>()
  private stopped = false
  /** Attached child sessions (iframes, workers), so interception can follow them. */
  private children = new Set<string>()
  private interceptMode: 'off' | 'request' | 'response' | 'both' = 'off'
  private interceptQueue: Promise<void> = Promise.resolve()

  constructor(
    private cdp: CdpTransport,
    private deps: TabCaptureDeps
  ) {
    this.recorder = new NetworkRecorder({
      tabId: deps.tabId,
      sessionId: deps.sessionId,
      newId: deps.newId,
      isInScope: deps.isInScope,
      onUpdate: deps.onUpdate,
      onWsFrame: deps.onWsFrame,
      correlate: (wall) => this.interactions.correlate(wall)
    })
    this.domMonitor = new DomMonitor(deps.tabId, () => deps.onDomMonitor?.(this.domMonitorState()))
  }

  async start(): Promise<void> {
    if (this.stopped) return
    this.cdp.onEvent((method, params, sessionId) => this.onEvent(method, params, sessionId))
    const step = async (name: string, fn: () => Promise<unknown>) => {
      if (this.stopped) return
      const t = Date.now()
      try {
        await fn()
      } catch (e) {
        if (this.stopped) return
        console.warn(`[capture] ${name} failed:`, e instanceof Error ? e.message : e)
        this.deps.onError?.(`${name}: ${e instanceof Error ? e.message : String(e)}`)
      }
      if (process.env.WIRESTOAT_DEBUG) console.log(`[capture] ${name} ${Date.now() - t}ms`)
    }
    this.cdp.attach()
    await step('Network.enable', () => this.enableSession(undefined))
    await step('autoAttach', () => this.cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }))
    await step('interactions', () => this.interactions.install(this.cdp))
  }

  stop(): void {
    this.stopped = true
    this.domMonitor.dispose()
    this.cdp.detach()
    this.children.clear()
    this.childSessions.clear()
  }

  clear(): void {
    this.recorder.clear()
    this.childSessions.clear()
  }

  private async enableSession(sessionId: string | undefined): Promise<void> {
    await this.cdp
      .send('Network.enable', { maxTotalBufferSize: 64 * 1024 * 1024, maxResourceBufferSize: 16 * 1024 * 1024 }, sessionId)
  }

  private onEvent(method: string, params: any, sessionId?: string): void {
    if (this.stopped) return
    if (method === 'Target.attachedToTarget') {
      const child: string = params.sessionId
      const type: string = params.targetInfo?.type
      if (type === 'iframe' || type === 'worker' || type === 'service_worker' || type === 'shared_worker') {
        this.children.add(child)
        void this.instrumentChild(child)
      } else {
        void this.cdp.send('Runtime.runIfWaitingForDebugger', {}, child).catch(() => {})
      }
      return
    }
    if (method === 'Target.detachedFromTarget') {
      this.children.delete(params.sessionId)
      for (const [id, child] of this.childSessions) if (child === params.sessionId) this.childSessions.delete(id)
      if (typeof params.sessionId === 'string') this.deps.onChildDetached?.(params.sessionId)
      return
    }
    if (method === 'Fetch.requestPaused') {
      this.deps.onPaused?.(params, sessionId)
      return
    }
    if (method === 'Wirestoat.detached') {
      const reason = String(params?.reason ?? 'unknown reason')
      this.deps.onDetached?.(reason)
      this.deps.onError?.(`Capture detached: ${reason}`)
      return
    }
    if (method === 'Runtime.bindingCalled') {
      if (!this.domMonitor.onBinding(params)) this.interactions.onBinding(params)
      return
    }
    if (!method.startsWith('Network.')) return

    let p = params
    if (sessionId && p?.requestId) {
      p = { ...p, requestId: `${sessionId}:${p.requestId}` }
      this.childSessions.set(p.requestId, sessionId)
      if (p.initiator?.requestId) p.initiator = { ...p.initiator, requestId: `${sessionId}:${p.initiator.requestId}` }
    }
    this.recorder.handle(method, p)
    if (this.childSessions.size > this.recorder.records.size + 1000) {
      for (const id of this.childSessions.keys()) if (!this.recorder.cdpToInternal(id)) this.childSessions.delete(id)
    }
    if (method === 'Network.loadingFinished') void this.maybeCacheBody(p.requestId, p.encodedDataLength)
  }

  private async instrumentChild(child: string): Promise<void> {
    try {
      await this.enableSession(child)
      if (this.stopped || !this.children.has(child)) return
      if (this.interceptMode !== 'off') await this.enableFetch(child, this.interceptMode)
      if (this.stopped || !this.children.has(child)) return
      await this.cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, child)
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      if (TERMINAL_CDP_ERR.test(msg)) this.children.delete(child)
      else if (!this.stopped) this.deps.onError?.(`Child capture: ${msg}`)
    } finally {
      if (!this.stopped && this.children.has(child)) {
        await this.cdp.send('Runtime.runIfWaitingForDebugger', {}, child).catch((error) => {
          const msg = error instanceof Error ? error.message : String(error)
          if (TERMINAL_CDP_ERR.test(msg)) this.children.delete(child)
          else if (!this.stopped) this.deps.onError?.(`Could not resume child: ${msg}`)
        })
      }
    }
  }

  private async maybeCacheBody(cdpId: string, encoded: number): Promise<void> {
    const id = this.recorder.cdpToInternal(cdpId)
    const rec = id ? this.recorder.records.get(id) : undefined
    if (!id || !rec?.response) return
    if (!EAGER_TYPES.has(rec.resourceType) || !TEXTUAL.test(rec.response.mimeType)) return
    if ((encoded ?? 0) > EAGER_MAX_BYTES) return
    try {
      await this.fetchBody(id, cdpId)
    } catch {
      /* body evicted or unavailable: the UI will say so on demand */
    }
  }

  private async fetchBody(id: string, cdpId: string): Promise<BodyResult> {
    const cached = this.deps.bodies.get(id)
    if (cached) return cached
    const colon = cdpId.indexOf(':')
    const isChild = colon > 0
    const childSession = isChild ? this.childSessions.get(cdpId) : undefined
    if (isChild && !childSession) {
      throw new Error('The iframe or worker that made this request has closed, so its body is no longer available.')
    }
    const raw = await this.cdp.send<{ body: string; base64Encoded: boolean }>(
      'Network.getResponseBody',
      { requestId: isChild ? cdpId.slice(colon + 1) : cdpId },
      childSession
    )
    const size = decodedLength(raw)
    if (this.stopped || !this.recorder.records.has(id)) throw new Error('Capture was closed or cleared')
    const truncated = size > MAX_BODY_BYTES
    const bytes = raw.base64Encoded ? Buffer.from(raw.body, 'base64') : Buffer.from(raw.body, 'utf8')
    const body = truncated ? (raw.base64Encoded ? bytes.subarray(0, MAX_BODY_BYTES).toString('base64') : bytes.subarray(0, MAX_BODY_BYTES).toString('utf8')) : raw.body
    const result: BodyResult = {
      body,
      base64Encoded: raw.base64Encoded,
      size,
      truncated
    }
    this.deps.bodies.set(id, result, Buffer.byteLength(result.body))
    this.deps.onBodyCached?.(id, result)
    return result
  }

  async getBody(id: string): Promise<BodyResult> {
    const rec = this.recorder.records.get(id)
    if (!rec) throw new Error('Request not found in this tab')
    if (!rec.finished) throw new Error('Response is still loading')
    if (this.recorder.cdpToInternal(rec.cdpId) !== id) throw new Error('This redirect response body is no longer available')
    return this.fetchBody(id, rec.cdpId)
  }

  async getPostData(id: string): Promise<string | null> {
    const rec = this.recorder.records.get(id)
    if (!rec) return null
    if (rec.postData !== undefined) return rec.postData
    if (!rec.hasPostData) return null
    const colon = rec.cdpId.indexOf(':')
    const isChild = colon > 0
    const childSession = isChild ? this.childSessions.get(rec.cdpId) : undefined
    if (isChild && !childSession) return null
    const r = await this.cdp.send<{ postData: string }>(
      'Network.getRequestPostData',
      { requestId: isChild ? rec.cdpId.slice(colon + 1) : rec.cdpId },
      childSession
    )
    if (this.stopped || this.recorder.records.get(id) !== rec) return null
    rec.postData = r.postData
    this.deps.onUpdate(rec)
    return r.postData
  }

  // ---- interception -----------------------------------------------------

  private enableFetch(sessionId: string | undefined, mode: 'request' | 'response' | 'both'): Promise<unknown> {
    const patterns =
      mode === 'both'
        ? [{ urlPattern: '*', requestStage: 'Request' }, { urlPattern: '*', requestStage: 'Response' }]
        : mode === 'response'
          ? [{ urlPattern: '*', requestStage: 'Response' }]
          : [{ urlPattern: '*', requestStage: 'Request' }]
    return this.cdp.send('Fetch.enable', { patterns }, sessionId)
  }

  /** Pause requests and/or responses at the CDP Fetch stage (serialized so overlapping toggles stay in sync). */
  setIntercept(on: boolean | 'off' | 'request' | 'response' | 'both'): Promise<void> {
    const run = this.interceptQueue.then(() => this.applyIntercept(on))
    this.interceptQueue = run.catch(() => {})
    return run
  }

  private async applyIntercept(on: boolean | 'off' | 'request' | 'response' | 'both'): Promise<void> {
    const nextMode: 'off' | 'request' | 'response' | 'both' = on === true ? 'request' : on === false ? 'off' : on
    if (this.stopped || nextMode === this.interceptMode) return
    const previous = this.interceptMode
    // Set before awaiting so children attached during the transition get the intended state.
    this.interceptMode = nextMode
    const apply = (s: string | undefined, mode: 'off' | 'request' | 'response' | 'both') =>
      mode !== 'off' ? this.enableFetch(s, mode) : this.cdp.send('Fetch.disable', {}, s)
    try {
      await apply(undefined, nextMode)
    } catch (error) {
      this.interceptMode = previous
      await apply(undefined, previous).catch(() => {})
      this.deps.onError?.(`Interception: ${error instanceof Error ? error.message : String(error)}`)
      throw error
    }
    const kids = [...this.children]
    if (kids.length) {
      const results = await Promise.allSettled(kids.map((s) => apply(s, nextMode)))
      results.forEach((res, idx) => {
        if (res.status === 'rejected') {
          const msg = res.reason instanceof Error ? res.reason.message : String(res.reason)
          if (TERMINAL_CDP_ERR.test(msg)) this.children.delete(kids[idx])
        }
      })
    }
  }

  continuePaused(requestId: string, sessionId: string | undefined, overrides: Record<string, unknown> | null): Promise<unknown> {
    return this.cdp.send('Fetch.continueRequest', { requestId, ...(overrides ?? {}) }, sessionId)
  }

  continueResponse(
    requestId: string,
    sessionId: string | undefined,
    overrides?: { responseCode?: number; responsePhrase?: string; responseHeaders?: Array<{ name: string; value: string }> }
  ): Promise<unknown> {
    return this.cdp.send('Fetch.continueResponse', { requestId, ...(overrides ?? {}) }, sessionId)
  }

  getPausedResponseBody(requestId: string, sessionId: string | undefined): Promise<{ body: string; base64Encoded: boolean }> {
    return this.cdp.send<{ body: string; base64Encoded: boolean }>('Fetch.getResponseBody', { requestId }, sessionId)
  }

  fulfillPaused(
    requestId: string,
    sessionId: string | undefined,
    params: { responseCode: number; responsePhrase?: string; responseHeaders: Array<{ name: string; value: string }>; body: string }
  ): Promise<unknown> {
    return this.cdp.send('Fetch.fulfillRequest', { requestId, ...params }, sessionId)
  }

  failPaused(requestId: string, sessionId: string | undefined): Promise<unknown> {
    return this.cdp.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }, sessionId)
  }

  // ---- DOM storage ------------------------------------------------------

  async domStorage(origin: string): Promise<DomStorageSnapshot> {
    const read = async (isLocalStorage: boolean): Promise<StorageItem[]> => {
      const r = await this.cdp.send<{ entries: Array<[string, string]> }>('DOMStorage.getDOMStorageItems', {
        storageId: { securityOrigin: origin, isLocalStorage }
      })
      return r.entries.map(([key, value]) => ({ key, value }))
    }
    await this.cdp.send('DOMStorage.enable').catch(() => {})
    const [local, session] = await Promise.all([read(true).catch(() => []), read(false).catch(() => [])])
    return { origin, local, session }
  }

  async setStorageItem(origin: string, kind: 'local' | 'session', key: string, value: string): Promise<void> {
    await this.cdp.send('DOMStorage.enable').catch(() => {})
    await this.cdp.send('DOMStorage.setDOMStorageItem', { storageId: { securityOrigin: origin, isLocalStorage: kind === 'local' }, key, value })
  }

  async removeStorageItem(origin: string, kind: 'local' | 'session', key: string): Promise<void> {
    await this.cdp.send('DOMStorage.enable').catch(() => {})
    await this.cdp.send('DOMStorage.removeDOMStorageItem', { storageId: { securityOrigin: origin, isLocalStorage: kind === 'local' }, key })
  }

  /** Inspect IndexedDB databases, Cache Storage buckets, and Service Workers for the active tab's origin. */
  async extendedStorage(origin: string): Promise<ExtendedStorageSnapshot> {
    const expectedOriginLit = JSON.stringify(origin)
    const expr = `(async () => {
      if (typeof location === 'undefined' || location.origin !== ${expectedOriginLit}) return null;
      const indexedDb = [];
      if (typeof indexedDB !== 'undefined' && typeof indexedDB.databases === 'function') {
        const dbs = await indexedDB.databases();
        for (const info of dbs.slice(0, 20)) {
          if (!info.name) continue;
          const stores = [];
          try {
            const db = await new Promise((resolve, reject) => {
              let settled = false
              const timer = setTimeout(() => { if (!settled) { settled = true; reject(new Error('timeout')) } }, 1500)
              const finish = (fn, val) => { if (settled) return; settled = true; clearTimeout(timer); fn(val) }
              const req = indexedDB.open(info.name);
              req.onsuccess = () => finish(resolve, req.result);
              req.onerror = () => finish(reject, req.error);
              req.onblocked = () => finish(reject, new Error('blocked'));
              req.onupgradeneeded = () => { try { req.transaction && req.transaction.abort(); } catch {} finish(reject, new Error('upgrade')); };
            });
            for (const storeName of Array.from(db.objectStoreNames).slice(0, 20)) {
              try {
                const tx = db.transaction(storeName, 'readonly');
                const store = tx.objectStore(storeName);
                const count = await new Promise((res) => { const r = store.count(); r.onsuccess = () => res(r.result); r.onerror = () => res(0); });
                const sample = await new Promise((res) => {
                  const items = [];
                  const cur = store.openCursor();
                  cur.onsuccess = () => {
                    const c = cur.result;
                    if (!c || items.length >= 5) return res(items);
                    try { items.push(JSON.stringify({ key: c.key, value: c.value }).slice(0, 240)); } catch { items.push(String(c.key)); }
                    c.continue();
                  };
                  cur.onerror = () => res(items);
                });
                stores.push({ name: storeName, count, sample });
              } catch {}
            }
            db.close();
          } catch {}
          indexedDb.push({ name: info.name, version: info.version || 1, stores });
        }
      }
      const cachesList = [];
      if (typeof caches !== 'undefined') {
        try {
          const names = await caches.keys();
          for (const name of names.slice(0, 20)) {
            const cache = await caches.open(name);
            const reqs = await cache.keys();
            cachesList.push({ name, urls: reqs.slice(0, 50).map((r) => r.url) });
          }
        } catch {}
      }
      const serviceWorkers = [];
      if (navigator.serviceWorker && typeof navigator.serviceWorker.getRegistrations === 'function') {
        try {
          const regs = await navigator.serviceWorker.getRegistrations();
          for (const reg of regs.slice(0, 20)) {
            const w = reg.active || reg.waiting || reg.installing;
            serviceWorkers.push({ scope: reg.scope, scriptURL: w ? w.scriptURL : '', state: w ? w.state : 'registered' });
          }
        } catch {}
      }
      return { indexedDb, caches: cachesList, serviceWorkers };
    })()`

    // Evaluate inside a fresh CDP isolated world so page scripts cannot tamper with Promise/indexedDB/caches prototypes.
    let contextId: number | undefined
    const tree = await this.cdp.send<{ frameTree?: { frame?: { id?: string } } }>('Page.getFrameTree').catch(() => null)
    const frameId = tree?.frameTree?.frame?.id
    if (frameId) {
      const world = await this.cdp
        .send<{ executionContextId?: number }>('Page.createIsolatedWorld', {
          frameId,
          worldName: 'wirestoat-storage',
          grantUniveralAccess: false
        })
        .catch(() => null)
      if (typeof world?.executionContextId === 'number') contextId = world.executionContextId
    }

    let timer: NodeJS.Timeout | undefined
    const evalPromise = this.cdp
      .send<{ result?: { value?: unknown } }>('Runtime.evaluate', {
        expression: expr,
        ...(contextId !== undefined ? { contextId } : {}),
        awaitPromise: true,
        returnByValue: true,
        silent: true
      })
      .catch(() => null)
    const timeoutPromise = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), 4000)
    })
    const res = await Promise.race([evalPromise, timeoutPromise]).finally(() => {
      if (timer) clearTimeout(timer)
    })
    return sanitizeExtendedStorage(origin, res?.result?.value)
  }

  domMonitorState(): DomMonitorState {
    return { tabId: this.deps.tabId, enabled: this.domMonitor.enabled, events: [...this.domMonitor.events] }
  }

  async setDomMonitor(enabled: boolean): Promise<DomMonitorState> {
    await this.domMonitor.setEnabled(this.cdp, enabled)
    return this.domMonitorState()
  }

  clearDomMonitor(): DomMonitorState {
    this.domMonitor.clear()
    return this.domMonitorState()
  }

  lastInteraction(): DomContext | undefined {
    return this.interactions.correlate(Date.now())
  }
}

export type { CookieInfo }

function sanitizeExtendedStorage(origin: string, raw: unknown): ExtendedStorageSnapshot {
  const empty: ExtendedStorageSnapshot = { origin, indexedDb: [], caches: [], serviceWorkers: [] }
  if (!raw || typeof raw !== 'object') return empty
  const v = raw as Record<string, unknown>
  const indexedDb: ExtendedStorageSnapshot['indexedDb'] = Array.isArray(v.indexedDb)
    ? v.indexedDb
        .filter((d): d is Record<string, unknown> => !!d && typeof d === 'object' && typeof (d as Record<string, unknown>).name === 'string')
        .slice(0, 20)
        .map((d) => ({
          name: String(d.name).slice(0, 200),
          version: typeof d.version === 'number' && Number.isFinite(d.version) ? d.version : 1,
          stores: Array.isArray(d.stores)
            ? d.stores
                .filter((st): st is Record<string, unknown> => !!st && typeof st === 'object' && typeof (st as Record<string, unknown>).name === 'string')
                .slice(0, 20)
                .map((st) => ({
                  name: String(st.name).slice(0, 200),
                  count: typeof st.count === 'number' && Number.isFinite(st.count) && st.count >= 0 ? Math.floor(st.count) : 0,
                  sample: Array.isArray(st.sample) ? st.sample.slice(0, 5).map((item) => String(item).slice(0, 240)) : []
                }))
            : []
        }))
    : []
  const caches: ExtendedStorageSnapshot['caches'] = Array.isArray(v.caches)
    ? v.caches
        .filter((c): c is Record<string, unknown> => !!c && typeof c === 'object' && typeof (c as Record<string, unknown>).name === 'string')
        .slice(0, 20)
        .map((c) => ({
          name: String(c.name).slice(0, 200),
          urls: Array.isArray(c.urls) ? c.urls.slice(0, 50).map((u) => String(u).slice(0, 1024)) : []
        }))
    : []
  const serviceWorkers: ExtendedStorageSnapshot['serviceWorkers'] = Array.isArray(v.serviceWorkers)
    ? v.serviceWorkers
        .filter((sw): sw is Record<string, unknown> => !!sw && typeof sw === 'object')
        .slice(0, 20)
        .map((sw) => ({
          scope: String(sw.scope ?? '').slice(0, 1024),
          scriptURL: String(sw.scriptURL ?? '').slice(0, 1024),
          state: String(sw.state ?? 'registered').slice(0, 64)
        }))
    : []
  return { origin, indexedDb, caches, serviceWorkers }
}
