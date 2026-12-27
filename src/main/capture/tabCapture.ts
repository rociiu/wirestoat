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
  onError?: (message: string) => void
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
  private interceptMode: 'off' | 'request' | 'response' | 'both' = 'off'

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
        this.deps.onError?.(`${name}: ${e instanceof Error ? e.message : String(e)}`)
      }
      if (process.env.TRACEBIT_DEBUG) console.log(`[capture] ${name} ${Date.now() - t}ms`)
    }
    this.cdp.attach()
    await step('Network.enable', () => this.enableSession(undefined))
    await step('autoAttach', () => this.cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }))
    await step('interactions', () => this.interactions.install(this.cdp))
  }

  stop(): void {
    this.stopped = true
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
      return
    }
    if (method === 'Fetch.requestPaused') {
      this.deps.onPaused?.(params, sessionId)
      return
    }
    if (method === 'Tracebit.detached') {
      this.deps.onError?.(`Capture detached: ${params.reason ?? 'unknown reason'}`)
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
    if (this.childSessions.size > this.recorder.records.size + 1000) {
      for (const id of this.childSessions.keys()) if (!this.recorder.cdpToInternal(id)) this.childSessions.delete(id)
    }
    if (method === 'Network.loadingFinished') void this.maybeCacheBody(p.requestId, p.encodedDataLength)
  }

  private async instrumentChild(child: string): Promise<void> {
    try {
      await this.enableSession(child)
      if (this.interceptMode !== 'off') await this.enableFetch(child, this.interceptMode)
      await this.cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, child)
    } catch (error) {
      this.deps.onError?.(`Child capture: ${error instanceof Error ? error.message : String(error)}`)
    } finally {
      await this.cdp.send('Runtime.runIfWaitingForDebugger', {}, child).catch((error) => this.deps.onError?.(`Could not resume child: ${String(error)}`))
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
    const raw = await this.cdp.send<{ body: string; base64Encoded: boolean }>(
      'Network.getResponseBody',
      { requestId: cdpId.includes(':') ? cdpId.slice(cdpId.indexOf(':') + 1) : cdpId },
      this.childSessions.get(cdpId)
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
    const r = await this.cdp.send<{ postData: string }>(
      'Network.getRequestPostData',
      { requestId: rec.cdpId.includes(':') ? rec.cdpId.slice(rec.cdpId.indexOf(':') + 1) : rec.cdpId },
      this.childSessions.get(rec.cdpId)
    )
    rec.postData = r.postData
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

  /** Pause requests and/or responses at the CDP Fetch stage (the controller decides which ones to hold). */
  async setIntercept(on: boolean | 'off' | 'request' | 'response' | 'both'): Promise<void> {
    const nextMode: 'off' | 'request' | 'response' | 'both' = on === true ? 'request' : on === false ? 'off' : on
    if (this.stopped || nextMode === this.interceptMode) return
    const sessions = [undefined, ...this.children]
    // Set before awaiting so children attached during the transition get the intended state.
    const previous = this.interceptMode
    this.interceptMode = nextMode
    try {
      await Promise.all(sessions.map((s) => (nextMode !== 'off' ? this.enableFetch(s, nextMode) : this.cdp.send('Fetch.disable', {}, s))))
    } catch (error) {
      this.interceptMode = previous
      await Promise.allSettled(sessions.map((s) => (previous !== 'off' ? this.enableFetch(s, previous) : this.cdp.send('Fetch.disable', {}, s))))
      this.deps.onError?.(`Interception: ${error instanceof Error ? error.message : String(error)}`)
      throw error
    }
  }

  continuePaused(requestId: string, sessionId: string | undefined, overrides: Record<string, unknown> | null): Promise<unknown> {
    return this.cdp.send('Fetch.continueRequest', { requestId, ...(overrides ?? {}) }, sessionId)
  }

  continueResponse(requestId: string, sessionId: string | undefined): Promise<unknown> {
    return this.cdp.send('Fetch.continueResponse', { requestId }, sessionId)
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

  lastInteraction(): DomContext | undefined {
    return this.interactions.correlate(Date.now())
  }
}

export type { CookieInfo }
