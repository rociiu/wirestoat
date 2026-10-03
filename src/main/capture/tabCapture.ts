import type { BodyResult, CookieInfo, DomContext, DomStorageSnapshot, NetworkRequest, StorageItem, WsFrame } from '@shared/types'
import type { CdpTransport } from './cdp'
import { NetworkRecorder } from './recorder'
import { ByteLru } from '../util/lru'
import { InteractionTracker } from './interactions'

/* eslint-disable @typescript-eslint/no-explicit-any */

export interface TabCaptureDeps {
  tabId: string
  sessionId: string
  newId: () => string
  isInScope: (url: string) => boolean
  onUpdate: (req: NetworkRequest) => void
  onWsFrame?: (frame: WsFrame) => void
  /** CDP `Fetch.requestPaused` (only while interception is on). `sessionId` is the child session, if any. */
  onPaused?: (params: any, sessionId: string | undefined) => void
  bodies: ByteLru<BodyResult>
}

const TEXTUAL = /json|xml|html|text\/|javascript|ecmascript|css|x-www-form-urlencoded|graphql|svg/i
const EAGER_TYPES = new Set(['Document', 'XHR', 'Fetch', 'Script', 'Stylesheet', 'Other', 'Preflight'])
const EAGER_MAX_BYTES = 768 * 1024
const MAX_BODY_BYTES = 12 * 1024 * 1024

function decodedLength(b: { body: string; base64Encoded: boolean }): number {
  if (!b.base64Encoded) return Buffer.byteLength(b.body)
  const pad = b.body.endsWith('==') ? 2 : b.body.endsWith('=') ? 1 : 0
  return Math.floor((b.body.length * 3) / 4) - pad
}

/**
 * Everything Tracebit knows about one browser tab's network activity, driven
 * by CDP. Owns the recorder, response-body caching and DOM storage access.
 */
export class TabCapture {
  readonly recorder: NetworkRecorder
  private interactions = new InteractionTracker()
  /** cdpId (possibly prefixed with the child session) -> child session id. */
  private childSessions = new Map<string, string>()
  private stopped = false
  /** Attached child sessions (iframes, workers), so interception can follow them. */
  private children = new Set<string>()
  private intercepting = false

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
  }

  async start(): Promise<void> {
    this.cdp.onEvent((method, params, sessionId) => this.onEvent(method, params, sessionId))
    const step = async (name: string, fn: () => Promise<unknown>) => {
      const t = Date.now()
      try {
        await fn()
      } catch (e) {
        console.warn(`[capture] ${name} failed:`, e instanceof Error ? e.message : e)
      }
      if (process.env.TRACEBIT_DEBUG) console.log(`[capture] ${name} ${Date.now() - t}ms`)
    }
    this.cdp.attach()
    await step('Network.enable', () => this.enableSession(undefined))
    await step('autoAttach', () => this.cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }))
    await step('interactions', () => this.interactions.install(this.cdp))
  }

  stop(): void {
    this.stopped = true
    this.cdp.detach()
  }

  private async enableSession(sessionId: string | undefined): Promise<void> {
    await this.cdp
      .send('Network.enable', { maxTotalBufferSize: 64 * 1024 * 1024, maxResourceBufferSize: 16 * 1024 * 1024 }, sessionId)
      .catch(() => {})
  }

  private onEvent(method: string, params: any, sessionId?: string): void {
    if (this.stopped) return
    if (method === 'Target.attachedToTarget') {
      const child: string = params.sessionId
      const type: string = params.targetInfo?.type
      if (type === 'iframe' || type === 'worker' || type === 'service_worker' || type === 'shared_worker') {
        this.children.add(child)
        void this.enableSession(child)
        if (this.intercepting) void this.enableFetch(child)
        void this.cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, child).catch(() => {})
        void this.cdp.send('Runtime.runIfWaitingForDebugger', {}, child).catch(() => {})
      }
      return
    }
    if (method === 'Target.detachedFromTarget') {
      this.children.delete(params.sessionId)
      return
    }
    if (method === 'Fetch.requestPaused') {
      this.deps.onPaused?.(params, sessionId)
      return
    }
    if (method === 'Runtime.bindingCalled') {
      this.interactions.onBinding(params)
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
    if (method === 'Network.loadingFinished') void this.maybeCacheBody(p.requestId, p.encodedDataLength)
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
    const raw = await this.cdp.send<{ body: string; base64Encoded: boolean }>(
      'Network.getResponseBody',
      { requestId: cdpId.includes(':') ? cdpId.slice(cdpId.indexOf(':') + 1) : cdpId },
      this.childSessions.get(cdpId)
    )
    const size = decodedLength(raw)
    const truncated = size > MAX_BODY_BYTES
    const result: BodyResult = {
      body: truncated && !raw.base64Encoded ? raw.body.slice(0, MAX_BODY_BYTES) : raw.body,
      base64Encoded: raw.base64Encoded,
      size,
      truncated
    }
    this.deps.bodies.set(id, result, result.body.length)
    return result
  }

  async getBody(id: string): Promise<BodyResult> {
    const rec = this.recorder.records.get(id)
    if (!rec) throw new Error('Request not found in this tab')
    if (!rec.finished) throw new Error('Response is still loading')
    return this.fetchBody(id, rec.cdpId)
  }

  async getPostData(id: string): Promise<string | null> {
    const rec = this.recorder.records.get(id)
    if (!rec) return null
    if (rec.postData !== undefined) return rec.postData
    if (!rec.hasPostData) return null
    const r = await this.cdp.send<{ postData: string }>(
      'Network.getRequestPostData',
      { requestId: rec.cdpId.includes(':') ? rec.cdpId.slice(rec.cdpId.indexOf(':') + 1) : rec.cdpId },
      this.childSessions.get(rec.cdpId)
    )
    rec.postData = r.postData
    return r.postData
  }

  // ---- interception -----------------------------------------------------

  private enableFetch(sessionId: string | undefined): Promise<unknown> {
    return this.cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] }, sessionId).catch(() => {})
  }

  /** Pause every request at the request stage (the controller decides which ones to hold). */
  async setIntercept(on: boolean): Promise<void> {
    if (this.stopped || on === this.intercepting) return
    this.intercepting = on
    const sessions = [undefined, ...this.children]
    await Promise.all(sessions.map((s) => (on ? this.enableFetch(s) : this.cdp.send('Fetch.disable', {}, s).catch(() => {}))))
  }

  continuePaused(requestId: string, sessionId: string | undefined, overrides: Record<string, unknown> | null): Promise<unknown> {
    return this.cdp.send('Fetch.continueRequest', { requestId, ...(overrides ?? {}) }, sessionId)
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

  lastInteraction(): DomContext | undefined {
    return this.interactions.correlate(Date.now())
  }
}

export type { CookieInfo }
