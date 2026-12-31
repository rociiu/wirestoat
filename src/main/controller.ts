import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { app, BaseWindow, dialog, session as electronSession, type BrowserWindow, type Session, type WebContents } from 'electron'
import { readFile, stat, writeFile } from 'node:fs/promises'
import type {
  AppSnapshot,
  BodyMatch,
  BodyResult,
  BrowserAuthPrompt,
  BrowserSession,
  CookieInfo,
  DomStorageSnapshot,
  EvidenceInput,
  Header,
  LocalProxyConfig,
  LocalProxyState,
  NetworkRequest,
  NetworkSettings,
  IdentityAuthPreview,
  IntruderConfig,
  IntruderResult,
  RequestColorTag,
  ReplayAttempt,
  ReplayRequest,
  ReplayRequestSnapshot,
  ScopeRule
} from '@shared/types'
import { CH, type ShortcutName } from '@shared/ipc'
import { hasScope, isInScope } from '@shared/scope'
import { compileSafeRegex } from '@shared/safeRegex'
import type { SiteStatus, SiteStatusMap } from '@shared/sites'
import { applyCredentials, DEFAULT_IDENTITY_CONFIG, pickSeenHeaders, type Credentials, type IdentityConfig } from '@shared/identity'
import {
  authzDedupKey,
  DEFAULT_AUTHZ_CONFIG,
  evaluateAuthzCell,
  sanitizeAuthzConfig,
  shouldAutoTestRequest,
  summarizeAuthzVerdict,
  type AuthzCell,
  type AuthzConfig,
  type AuthzEntry,
  type AuthzState
} from '@shared/authz'
import { observe, type Observation } from '@shared/observations'
import { runJsRecon, type JsReconReport } from '@shared/jsRecon'
import { INTROSPECTION_QUERY, parseIntrospection, type GraphqlSchemaSummary } from '@shared/graphql'
import {
  buildOastPayload,
  DEFAULT_OAST_CONFIG,
  normalizePolledCallbacks,
  sanitizeOastConfig,
  type OastCallback,
  type OastConfig,
  type OastPayloadRecord,
  type OastState
} from '@shared/oast'
import { replayFromCaptured, replayName } from '@shared/replay'
import { effectiveTargetUrl, parseRawRequest } from '@shared/http'
import {
  continueOverrides,
  DEFAULT_INTERCEPT_FILTER,
  fulfillParams,
  headersFromCdp,
  headersFromCdpArray,
  responseChanged,
  sanitizeInterceptFilter,
  shouldPause,
  type InterceptedRequest,
  type InterceptFilter,
  type InterceptResponseSnapshot,
  type InterceptStage,
  type InterceptState
} from '@shared/intercept'
import { resolveRequest, substitute, type EnvVar } from '@shared/env'
import { applyResponseRules, applyRules, hasLiveRequestRules, hasLiveResponseRules, liveRules, ruleMatches, type Rule } from '@shared/rules'
import { buildHar, DEFAULT_NETWORK_SETTINGS, parseHar } from '@shared/importExport'
import { parseOpenApi } from '@shared/openapi'
import { publishBundle, publishProjectBundle, publishProjectHtml } from './reportBundle'
import type { Note, NoteLinkInput } from '@shared/types'
import {
  applyPayloadProcessors,
  applyPayloads,
  countPositions,
  evaluateGrepExtracts,
  evaluateGrepMatches,
  jobCount,
  jobLabel,
  markedSpans,
  parsePayloads,
  planJobs,
  MARKER,
  MAX_CONCURRENCY,
  MAX_DELAY_MS,
  MAX_PARALLEL_BURST,
  MAX_PAYLOADS
} from '@shared/intruder'
import { applyCookieJar, applyExtractions, collectSetCookies, type SequenceCookieJar } from '@shared/sequence'
import { buildEndpoints } from '@shared/endpoints'
import { buildCookieHeader } from '@shared/http'
import type { Sequence, SequenceStepResult, SequenceRunProgress, WsClientConnection } from '@shared/types'
import type { TransformOp } from '@shared/decode'
import { applySessionUserAgent, partitionFor, unprepareSession } from './browser/security'
import { TabManager, type ManagedTab } from './browser/tabManager'
import { ElectronCdp } from './capture/cdp'
import { TabCapture } from './capture/tabCapture'
import { AuthTracker, normalizeAuthOrigin } from './capture/authTracker'
import { WsFrameStore } from './capture/wsStore'
import { TrafficStore } from './capture/trafficStore'
import { WirestoatDb } from './db/database'
import { NodeHttpEngine, type HttpEngine } from './replay/engine'
import { loadClientTlsFromSettings, type ClientTlsCredentials } from './replay/httpClient'
import { WsClientManager } from './replay/wsClient'
import { LocalProxyServer, type ProxyRequestDecision, type ProxyResponseDecision } from './proxy/localProxy'
import { runDecoderStepAsync, signJwt, signJwtHs256, verifyJwt, verifyJwtHs256, type JwtSignAlg } from './decoder/crypto'
import { InteractshClient } from './oast/interactsh'
import { ByteLru } from './util/lru'
import { Workspace } from './workspace'

/** How many persisted requests are restored into memory when a project opens. */
const RESTORE_LIMIT = 20_000

/** Colour of the synthetic "No credentials" identity in Replay As. */
const NO_CREDENTIALS_COLOR = '#8b94a5'

/**
 * Owns the long-lived pieces (workspace, tabs, capture, replay) and is the
 * single place the IPC layer talks to. Everything the renderer can do goes
 * through here.
 */
const MAX_AUTHZ_QUEUE = 200
const MAX_AUTHZ_SEEN_KEYS = 5_000
const MAX_AUTHZ_TRIGGERED_IDS = 10_000
const MAX_REPLAY_FILE_BYTES = 10 * 1024 * 1024
const MAX_HAR_FILE_BYTES = 50 * 1024 * 1024
const MAX_OPENAPI_FILE_BYTES = 20 * 1024 * 1024
const MAX_INTRUDER_LIST_BYTES = 10 * 1024 * 1024

function addBounded(set: Set<string>, value: string, max: number): void {
  set.add(value)
  while (set.size > max) set.delete(set.values().next().value!)
}

export async function readBoundedFile(filePath: string, maxBytes: number, label: string): Promise<Buffer> {
  const info = await stat(filePath)
  if (!info.isFile()) throw new Error(`${label} must be a regular file.`)
  const mb = Math.round(maxBytes / (1024 * 1024))
  if (info.size > maxBytes) throw new Error(`${label} exceeds the ${mb} MB limit.`)
  const buf = await readFile(filePath)
  if (buf.length > maxBytes) throw new Error(`${label} exceeds the ${mb} MB limit.`)
  return buf
}

export class Controller {
  readonly workspace: Workspace
  readonly tabs: TabManager
  readonly traffic: TrafficStore
  readonly auth: AuthTracker
  readonly ws: WsFrameStore
  readonly wsClient: WsClientManager
  readonly localProxy: LocalProxyServer
  private captures = new Map<string, TabCapture>()
  /** Maps popupId -> owning tabId so clearTraffic(tabId) also clears popup captures. */
  private popupOwners = new Map<string, string>()
  /** Maps popup-captured requestId -> popupId so getBody/getPostData resolve the popup's TabCapture. */
  private requestCaptureKey = new Map<string, string>()
  private bodies = new ByteLru<BodyResult>(64 * 1024 * 1024)
  /** The one in-flight Intruder run, if any. Only one runs at a time. */
  private intruderRun: { id: string; cancel: boolean; abort: AbortController } | null = null
  private sequenceRun: { id: string; cancel: boolean; abort: AbortController } | null = null
  private replaySends = new Map<string, Set<AbortController>>()
  /** Intercept is global testing state: it applies to every tab and to the local proxy. */
  private intercept: { enabled: boolean; onlyInScope: boolean; stage: InterceptStage; filter: InterceptFilter } = {
    enabled: false,
    onlyInScope: true,
    stage: 'request',
    filter: { ...DEFAULT_INTERCEPT_FILTER, methods: [], resourceTypes: [...DEFAULT_INTERCEPT_FILTER.resourceTypes] }
  }
  private paused = new Map<
    string,
    | { item: InterceptedRequest; cdpId: string; cdpSession: string | undefined; bodyFetched?: boolean; proxyResolve?: undefined; cleanup?: undefined }
    | {
        item: InterceptedRequest
        cdpId?: undefined
        cdpSession?: undefined
        bodyFetched?: undefined
        proxyResolve: (decision: ProxyRequestDecision | ProxyResponseDecision) => void
        cleanup?: () => void
      }
  >()
  private forwarding = new Set<string>()
  /** Live background Auto-Authz state (entries persisted per project). */
  private authzEntries: AuthzEntry[] = []
  private authzSeenKeys = new Set<string>()
  private authzTriggeredIds = new Set<string>()
  private authzInFlight = new Set<AbortController>()
  private authzQueue: Array<() => Promise<void>> = []
  private authzRunning = 0
  /** BYO OAST / Callback monitor state & poller. */
  private oastPayloads: OastPayloadRecord[] = []
  private oastCallbacks: OastCallback[] = []
  private oastLastPollAt?: number
  private oastLastError: string | null = null
  private oastTimer: NodeJS.Timeout | null = null
  private oastPollInFlight: { projectId: string; promise: Promise<OastState> } | null = null
  private interactsh = new InteractshClient()
  /** Tabs with DOM Monitor enabled (preserved across blank tabs and session switches). */
  private domMonitorTabs = new Set<string>()
  /** Pending HTTP Basic/Digest/Proxy auth prompts awaiting user response, keyed by prompt id and owning tab/popup id. */
  private pendingAuth = new Map<string, { ownerId: string; callback: (username?: string, password?: string) => void }>()
  /** Partitions that already have download and cert-verify hooks attached, mapped to their cleanup callback. */
  private hookedPartitions = new Map<string, () => void>()
  /** Resolves once the latest session proxy & hook configuration has finished applying. */
  private proxyReady: Promise<void> = Promise.resolve()

  constructor(
    readonly db: WirestoatDb,
    private ui: BrowserWindow,
    private engine: HttpEngine = new NodeHttpEngine(),
    caDir = join(tmpdir(), 'wirestoat-ca')
  ) {
    this.workspace = new Workspace(db)
    this.traffic = new TrafficStore({
      send: (batch) => this.send(CH.traffic, batch),
      persist: (batch) => this.db.saveRequests(this.workspace.project.id, batch)
    })
    this.traffic.reset(restored(db.listRequests(this.workspace.project.id, RESTORE_LIMIT)))
    this.ws = new WsFrameStore({
      send: (batch) => this.send(CH.ws, batch),
      persist: (batch) => this.db.saveWsFrames(this.workspace.project.id, batch)
    })
    this.ws.reset(db.listWsFrames(this.workspace.project.id))
    this.wsClient = new WsClientManager((ev) => this.send(CH.wsClient, ev))
    this.localProxy = new LocalProxyServer(caDir, {
      projectId: () => this.workspace.project.id,
      defaultSessionId: () => this.workspace.defaultSession().id,
      resolveSessionId: (configured) =>
        configured && this.workspace.session(configured) ? configured : this.workspace.defaultSession().id,
      isInScope: this.inScope,
      ignoreTlsErrors: () => this.networkSettings().ignoreTlsErrors,
      upstreamProxy: () => {
        const net = this.networkSettings()
        return { proxy: net.upstreamProxy, bypass: net.proxyBypass }
      },
      clientTls: () => this.safeClientTls(),
      interceptRequest: (req, meta) => this.onProxyRequest(req, meta),
      wantsResponseHook: (req, resourceType) => this.proxyWantsResponseHook(req, resourceType),
      interceptResponse: (req, res, meta) => this.onProxyResponse(req, res, meta),
      onRequest: (req, body, projectId) => {
        if (projectId && projectId !== this.workspace.project.id) return
        if (body) {
          this.bodies.set(req.id, body, Buffer.byteLength(body.body))
          this.persistBody(req.id, body)
        }
        this.traffic.upsert(req)
        this.auth.observe(req)
        this.maybeQueueAutoAuthz(req)
      },
      onWsFrame: (frame, projectId) => {
        if (projectId && projectId !== this.workspace.project.id) return
        this.ws.add(frame)
      },
      onStateChange: (state) => this.send(CH.proxy, state)
    })
    this.auth = new AuthTracker(
      (sessionId, host, changed, at) => this.db.saveSeenAuth(sessionId, host, changed, at),
      () => this.identityConfig().customAuthHeaders
    )
    this.auth.reset(db.listSeenAuth(this.workspace.project.id))
    this.authzEntries = db.listAuthzEntries(this.workspace.project.id)
    for (const e of this.authzEntries) this.authzSeenKeys.add(authzDedupKey(e.method, e.url, e.baselineRequest?.body))
    const oastData = db.getOastData(this.workspace.project.id)
    this.oastPayloads = oastData.payloads
    this.oastCallbacks = oastData.callbacks
    this.intercept.filter = this.loadInterceptFilter()
    this.syncOastPoller()
    this.tabs = new TabManager(ui as unknown as BaseWindow, {
      getSession: (id) => this.workspace.session(id),
      attached: (tab) => this.onTabAttached(tab),
      detached: (tab) => this.onTabDetached(tab),
      popupAttached: (popupId, tabId, sessionId, wc) => this.onPopupAttached(popupId, tabId, sessionId, wc),
      popupDetached: (popupId) => this.onPopupDetached(popupId),
      shouldIgnoreCertError: () => this.networkSettings().ignoreTlsErrors,
      devToolsClosed: (tab) => this.onTabDevToolsClosed(tab),
      onAuthRequired: (tab, info, callback, ownerId) => this.onAuthRequired(tab, info, callback, ownerId),
      onAuthCancel: (ownerId) => this.cancelPendingAuth(ownerId),
      changed: (state) => this.send(CH.tabs, state),
      sendToDecoder: (text) => this.send(CH.decoder, text)
    })
    this.proxyReady = this.syncSessionProxies()
  }

  /** Wait until all current sessions have finished applying proxy settings and hooks. */
  waitForSessionProxies(): Promise<void> {
    return this.proxyReady
  }

  // ---- messaging to the (trusted) UI --------------------------------------

  private rendererUnavailable = false

  setRendererUnavailable(value: boolean): void {
    this.rendererUnavailable = value
    if (value) this.cancelPendingAuth()
  }

  send(channel: string, payload: unknown): void {
    if (this.rendererUnavailable || this.ui.isDestroyed()) return
    const wc = this.ui.webContents
    // A queued update can run after frame disposal but before render-process-gone.
    if (wc.isDestroyed() || wc.isCrashed?.()) return
    const frame = wc.mainFrame
    if (frame?.isDestroyed() || frame?.detached) return
    wc.send(channel, payload)
  }

  shortcut(name: ShortcutName): void {
    // Menu accelerators fire while the page may have focus: hand focus back to the UI first.
    if (name === 'userGuide' || name === 'focusAddress' || name === 'focusSearch' || name === 'sendToReplay' || name === 'sendReplay' || name === 'palette' || name === 'newProject' || name === 'openSettings') {
      this.ui.webContents.focus()
    }
    this.send(CH.shortcut, name)
  }

  /**
   * Show / hide the native page view (hidden while a UI overlay covers it).
   * Hiding a focused page would leave keyboard focus nowhere, so the overlay
   * that caused it could not be typed into or dismissed with Esc.
   */
  setPageVisible(visible: boolean): void {
    this.tabs.setVisible(visible)
    if (!visible && !this.ui.webContents.isFocused()) this.ui.webContents.focus()
  }

  // ---- tab instrumentation -------------------------------------------------

  private inScope = (url: string): boolean => isInScope(this.workspace.scope, url)

  private evictPausedForTab(tabId: string): void {
    let changed = false
    for (const [id, p] of this.paused) {
      if (!p.proxyResolve && p.item.tabId === tabId) changed = this.paused.delete(id) || changed
    }
    if (changed) this.broadcastIntercept()
  }

  private onChildDetached(tabId: string, cdpSession: string): void {
    let changed = false
    for (const [id, p] of this.paused) {
      if (!p.proxyResolve && p.item.tabId === tabId && p.cdpSession === cdpSession) {
        changed = this.paused.delete(id) || changed
      }
    }
    if (changed) this.broadcastIntercept()
  }

  private loadInterceptFilter(): InterceptFilter {
    try {
      const raw = this.db?.getMeta?.(`interceptfilter:${this.workspace.project.id}`)
      return raw ? sanitizeInterceptFilter(JSON.parse(raw)) : sanitizeInterceptFilter(null)
    } catch {
      return sanitizeInterceptFilter(null)
    }
  }

  /** Handle an incoming Local Proxy request through Intercept + live Match & Replace rules. */
  private onProxyRequest(
    original: ReplayRequestSnapshot,
    meta: { resourceType: string; sessionId: string; projectId?: string; signal?: AbortSignal }
  ): Promise<ProxyRequestDecision> {
    if (meta.signal?.aborted || (meta.projectId && meta.projectId !== this.workspace.project.id)) {
      return Promise.resolve({ action: 'forward', request: original })
    }
    const hold =
      this.intercept.enabled &&
      (this.intercept.stage === 'request' || this.intercept.stage === 'both') &&
      shouldPause({
        resourceType: meta.resourceType,
        url: original.url,
        method: original.method,
        inScope: this.inScope(original.url),
        scoped: hasScope(this.workspace.scope),
        onlyInScope: this.intercept.onlyInScope,
        queued: this.paused.size,
        filter: this.intercept.filter
      })
    if (!hold) {
      const live = liveRules(this.rules())
      const next = live.length ? applyRules(original, live, { env: this.env() }).request : original
      return Promise.resolve({ action: 'forward', request: next })
    }
    return new Promise<ProxyRequestDecision>((resolve) => {
      const item: InterceptedRequest = {
        id: randomUUID(),
        tabId: 'proxy',
        sessionId: meta.sessionId,
        resourceType: meta.resourceType,
        stage: 'request',
        request: original,
        pausedAt: Date.now()
      }
      const onAbort = () => {
        if (this.paused.delete(item.id)) {
          this.broadcastIntercept()
          resolve({ action: 'drop' })
        }
      }
      meta.signal?.addEventListener('abort', onAbort, { once: true })
      const cleanup = () => meta.signal?.removeEventListener('abort', onAbort)
      this.paused.set(item.id, { item, proxyResolve: resolve as (d: ProxyRequestDecision | ProxyResponseDecision) => void, cleanup })
      this.broadcastIntercept()
    })
  }

  private proxyWantsResponseHook(req: ReplayRequestSnapshot, resourceType: string): boolean {
    if (
      this.intercept.enabled &&
      (this.intercept.stage === 'response' || this.intercept.stage === 'both') &&
      shouldPause({
        resourceType,
        url: req.url,
        method: req.method,
        inScope: this.inScope(req.url),
        scoped: hasScope(this.workspace.scope),
        onlyInScope: this.intercept.onlyInScope,
        queued: this.paused.size,
        filter: this.intercept.filter
      })
    ) {
      return true
    }
    const live = liveRules(this.rules())
    return live.some(
      (r) =>
        r.enabled &&
        ruleMatches(r, req) &&
        r.actions.some((a) => a.type === 'setResponseHeader' || a.type === 'removeResponseHeader' || a.type === 'replaceResponseBody')
    )
  }

  private onProxyResponse(
    originalReq: ReplayRequestSnapshot,
    originalRes: InterceptResponseSnapshot,
    meta: { resourceType: string; sessionId: string; projectId?: string; signal?: AbortSignal }
  ): Promise<ProxyResponseDecision> {
    if (meta.signal?.aborted || (meta.projectId && meta.projectId !== this.workspace.project.id)) {
      return Promise.resolve({ action: 'forward', response: originalRes, modified: false })
    }
    const hold =
      this.intercept.enabled &&
      (this.intercept.stage === 'response' || this.intercept.stage === 'both') &&
      shouldPause({
        resourceType: meta.resourceType,
        url: originalReq.url,
        method: originalReq.method,
        status: originalRes.status,
        inScope: this.inScope(originalReq.url),
        scoped: hasScope(this.workspace.scope),
        onlyInScope: this.intercept.onlyInScope,
        queued: this.paused.size,
        filter: this.intercept.filter
      })
    if (!hold) {
      const { response: next, changed } = applyResponseRules(originalReq, originalRes, liveRules(this.rules()), { env: this.env() })
      return Promise.resolve({ action: 'forward', response: next, modified: changed })
    }
    return new Promise<ProxyResponseDecision>((resolve) => {
      const item: InterceptedRequest = {
        id: randomUUID(),
        tabId: 'proxy',
        sessionId: meta.sessionId,
        resourceType: meta.resourceType,
        stage: 'response',
        request: originalReq,
        response: originalRes,
        pausedAt: Date.now()
      }
      const onAbort = () => {
        if (this.paused.delete(item.id)) {
          this.broadcastIntercept()
          resolve({ action: 'drop' })
        }
      }
      meta.signal?.addEventListener('abort', onAbort, { once: true })
      const cleanup = () => meta.signal?.removeEventListener('abort', onAbort)
      this.paused.set(item.id, { item, proxyResolve: resolve as (d: ProxyRequestDecision | ProxyResponseDecision) => void, cleanup })
      this.broadcastIntercept()
    })
  }

  private releaseProxyPaused(): void {
    for (const p of this.paused.values()) {
      if (!p.proxyResolve) continue
      p.cleanup?.()
      if (p.item.stage === 'response') {
        p.proxyResolve({ action: 'forward', response: p.item.response ?? { status: 200, statusText: 'OK', headers: [], body: '' }, modified: false })
      } else {
        p.proxyResolve({ action: 'forward', request: p.item.request })
      }
    }
  }

  private async onTabAttached(tab: ManagedTab): Promise<void> {
    const projectId = this.workspace.project.id
    this.captures.get(tab.id)?.stop()
    this.tabs.setCaptureError(tab.id, null)
    const capture = new TabCapture(new ElectronCdp(tab.view.webContents), {
      tabId: tab.id,
      sessionId: tab.sessionId,
      newId: randomUUID,
      isInScope: this.inScope,
      onUpdate: (req) => {
        if (this.workspace.project.id !== projectId) return
        this.traffic.upsert(req)
        this.auth.observe(req)
        this.maybeQueueAutoAuthz(req)
      },
      onWsFrame: (frame) => {
        if (this.workspace.project.id !== projectId) return
        this.ws.add(frame)
      },
      onError: (error) => this.tabs.setCaptureError(tab.id, error),
      onDomMonitor: (state) => {
        if (this.workspace.project.id !== projectId) return
        this.send(CH.domMonitor, state)
      },
      onPaused: (params, cdpSession) => this.onPaused(tab, capture, params, cdpSession),
      onChildDetached: (childSession) => this.onChildDetached(tab.id, childSession),
      onDetached: () => this.evictPausedForTab(tab.id),
      onBodyCached: (reqId, body) => {
        if (this.workspace.project.id !== projectId) return
        this.persistBody(reqId, body)
      },
      bodies: this.bodies
    })
    this.captures.set(tab.id, capture)
    try {
      await capture.start()
      const mode = this.desiredFetchMode()
      if (mode !== 'off') await capture.setIntercept(mode)
      if (this.domMonitorTabs.has(tab.id)) {
        const state = await capture.setDomMonitor(true)
        this.send(CH.domMonitor, state)
      }
    } catch (error) {
      capture.stop()
      if (this.captures.get(tab.id) === capture) this.captures.delete(tab.id)
      this.tabs.setCaptureError(tab.id, `Capture: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  private onTabDetached(tab: ManagedTab): void {
    this.cancelPendingAuth(tab.id)
    this.captures.get(tab.id)?.stop()
    this.captures.delete(tab.id)
    // Its paused requests died with it.
    this.evictPausedForTab(tab.id)
  }

  /** Re-attach CDP network capture on a tab (e.g. after DevTools detached the debugger). */
  async reattachTabCapture(tabId: string): Promise<void> {
    const tab = this.tabs.get(tabId)
    if (!tab || tab.view.webContents.isDestroyed()) return
    this.captures.get(tabId)?.stop()
    this.captures.delete(tabId)
    this.evictPausedForTab(tabId)
    await this.onTabAttached(tab)
  }

  private async onTabDevToolsClosed(tab: ManagedTab): Promise<void> {
    if (this.tabs.get(tab.id) !== tab || tab.view.webContents.isDestroyed()) return
    const detached = !!tab.state.captureError || !tab.view.webContents.debugger.isAttached()
    if (detached) await this.reattachTabCapture(tab.id)
  }

  private onAuthRequired(
    tab: ManagedTab,
    info: Omit<BrowserAuthPrompt, 'id' | 'tabId'>,
    callback: (username?: string, password?: string) => void,
    ownerId = tab.id
  ): void {
    if (this.rendererUnavailable || (this.ui && this.ui.isDestroyed())) {
      try {
        callback()
      } catch {
        /* ignore */
      }
      return
    }
    const id = randomUUID()
    this.pendingAuth.set(id, { ownerId, callback })
    this.send(CH.authPrompt, { id, tabId: tab.id, ...info })
  }

  respondAuth(id: string, username: string | null, password?: string): void {
    const entry = this.pendingAuth.get(id)
    if (!entry) return
    this.pendingAuth.delete(id)
    if (username === null) entry.callback()
    else entry.callback(username, password ?? '')
  }

  private cancelPendingAuth(ownerId?: string): void {
    if (!this.pendingAuth) return
    for (const [id, entry] of [...this.pendingAuth.entries()]) {
      if (!ownerId || entry.ownerId === ownerId) {
        this.pendingAuth.delete(id)
        try {
          entry.callback()
        } catch {
          /* already answered */
        }
      }
    }
  }

  private async onPopupAttached(popupId: string, tabId: string, sessionId: string, wc: WebContents): Promise<void> {
    const projectId = this.workspace.project.id
    this.popupOwners.set(popupId, tabId)
    const capture = new TabCapture(new ElectronCdp(wc), {
      tabId,
      sessionId,
      newId: randomUUID,
      isInScope: this.inScope,
      onUpdate: (req) => {
        if (this.workspace.project.id !== projectId) return
        this.requestCaptureKey.set(req.id, popupId)
        this.traffic.upsert(req)
        this.auth.observe(req)
        this.maybeQueueAutoAuthz(req)
      },
      onWsFrame: (frame) => {
        if (this.workspace.project.id !== projectId) return
        this.ws.add(frame)
      },
      onPaused: (params, cdpSession) => this.onPaused({ id: popupId, sessionId }, capture, params, cdpSession),
      onChildDetached: (childSession) => this.onChildDetached(popupId, childSession),
      onDetached: () => this.evictPausedForTab(popupId),
      onBodyCached: (reqId, body) => {
        if (this.workspace.project.id !== projectId) return
        this.persistBody(reqId, body)
      },
      bodies: this.bodies
    })
    this.captures.set(popupId, capture)
    try {
      await capture.start()
      const mode = this.desiredFetchMode()
      if (mode !== 'off') await capture.setIntercept(mode)
    } catch {
      capture.stop()
      if (this.captures.get(popupId) === capture) this.captures.delete(popupId)
    }
  }

  private onPopupDetached(popupId: string): void {
    this.cancelPendingAuth(popupId)
    this.popupOwners.delete(popupId)
    for (const [reqId, owner] of this.requestCaptureKey) {
      if (owner === popupId) this.requestCaptureKey.delete(reqId)
    }
    this.captures.get(popupId)?.stop()
    this.captures.delete(popupId)
    this.evictPausedForTab(popupId)
  }

  // ---- environment & network settings -----------------------------------------

  env(): EnvVar[] {
    return this.db?.getEnv?.(this.workspace.project.id) ?? []
  }

  rules(): Rule[] {
    return this.db?.getRules?.(this.workspace.project.id) ?? []
  }

  networkSettings(): NetworkSettings {
    return this.db?.getNetworkSettings?.(this.workspace.project.id) ?? { ...DEFAULT_NETWORK_SETTINGS }
  }

  identityConfig(): IdentityConfig {
    return this.db?.getIdentityConfig?.(this.workspace.project.id) ?? { ...DEFAULT_IDENTITY_CONFIG }
  }

  setIdentityConfig(config: IdentityConfig): IdentityConfig {
    return this.db.setIdentityConfig(this.workspace.project.id, config)
  }

  authzConfig(): AuthzConfig {
    return this.db?.getAuthzConfig?.(this.workspace.project.id) ?? { ...DEFAULT_AUTHZ_CONFIG }
  }

  async setNetworkSettings(settings: NetworkSettings): Promise<NetworkSettings> {
    const cleanPath = (p: unknown): string => {
      if (typeof p !== 'string') return ''
      const t = p.trim()
      if (!t || /[\0\r\n]/.test(t)) return ''
      return t
    }
    const sanitizedInput: NetworkSettings =
      settings && typeof settings === 'object'
        ? {
            ...settings,
            clientCertPath: cleanPath(settings.clientCertPath),
            clientKeyPath: cleanPath(settings.clientKeyPath),
            clientPfxPath: cleanPath(settings.clientPfxPath)
          }
        : settings
    const saved = this.db.setNetworkSettings(this.workspace.project.id, sanitizedInput)
    this.db?.pruneResponseBodies?.(this.workspace.project.id, saved.bodyCacheMaxMb)
    this.proxyReady = this.syncSessionProxies()
    await this.proxyReady
    return saved
  }

  private persistBody(requestId: string, body: BodyResult): void {
    const maxMb = this.networkSettings().bodyCacheMaxMb
    if (maxMb <= 0) return
    this.db?.saveResponseBody?.(this.workspace.project.id, requestId, body, maxMb)
  }

  private ensureSessionHooks(sessionId: string, partition: string): void {
    if (typeof electronSession?.fromPartition !== 'function') return
    const ses = electronSession.fromPartition(partition)
    if (typeof ses.setCertificateVerifyProc === 'function') {
      ses.setCertificateVerifyProc((request, callback) => {
        if (request.errorCode === 0) {
          callback(-3)
          return
        }
        if (this.tabs.isCertHostAllowed(request.hostname, sessionId)) {
          callback(0)
          return
        }
        this.tabs.noteSubresourceCertError(sessionId, request.hostname, request.verificationResult || `TLS error ${request.errorCode}`)
        callback(-3)
      })
    }
    if (this.hookedPartitions.has(partition)) return
    let removeDownload: (() => void) | undefined
    if (typeof ses.on === 'function') {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const onDownload = (_event: any, item: any) => {
        const filename = sanitizeDownloadFilename(item.getFilename() || 'download')
        try {
          const downloadsDir = app.getPath('downloads')
          item.setSaveDialogOptions({ title: 'Save downloaded file', defaultPath: join(downloadsDir, filename) })
        } catch {
          /* default save dialog */
        }
        item.once('done', (_e: unknown, state: string) => {
          if (state === 'completed') {
            const savedPath = item.getSavePath()
            this.send(CH.notice, { message: `Downloaded ${filename}${savedPath ? ` → ${savedPath}` : ''}`, tone: 'success' })
          } else if (state === 'interrupted') {
            this.send(CH.notice, { message: `Download interrupted: ${filename}`, tone: 'warning' })
          }
        })
      }
      ses.on('will-download', onDownload)
      removeDownload = () => {
        if (typeof ses.removeListener === 'function') ses.removeListener('will-download', onDownload)
        else if (typeof ses.off === 'function') ses.off('will-download', onDownload)
      }
    }
    this.hookedPartitions.set(partition, () => {
      removeDownload?.()
      if (typeof ses.setCertificateVerifyProc === 'function') ses.setCertificateVerifyProc(null)
    })
  }

  private unhookPartition(partition: string): void {
    const cleanup = this.hookedPartitions.get(partition)
    if (cleanup) {
      this.hookedPartitions.delete(partition)
      try {
        cleanup()
      } catch {
        /* ignore during teardown */
      }
    }
  }

  private async syncSessionProxies(): Promise<void> {
    if (!this.workspace?.sessions?.length || typeof electronSession?.fromPartition !== 'function') return
    const net = this.networkSettings()
    const proxyConfig = net.upstreamProxy
      ? { proxyRules: net.upstreamProxy, proxyBypassRules: net.proxyBypass || 'localhost,127.0.0.1,::1' }
      : { mode: 'system' as const }
    await Promise.allSettled(
      this.workspace.sessions.map((s) => {
        const partition = partitionFor(s)
        applySessionUserAgent(partition, net.userAgent)
        this.ensureSessionHooks(s.id, partition)
        return electronSession.fromPartition(partition).setProxy(proxyConfig)
      })
    )
  }

  private safeClientTls(): ClientTlsCredentials | undefined {
    try {
      return loadClientTlsFromSettings(this.networkSettings())
    } catch {
      return undefined
    }
  }

  async pickNetworkCertFile(kind: 'cert' | 'key' | 'pfx'): Promise<{ path: string } | null> {
    const filters =
      kind === 'pfx'
        ? [{ name: 'PKCS#12 Bundles', extensions: ['p12', 'pfx'] }, { name: 'All Files', extensions: ['*'] }]
        : kind === 'key'
          ? [{ name: 'PEM Private Keys', extensions: ['key', 'pem'] }, { name: 'All Files', extensions: ['*'] }]
          : [{ name: 'PEM Certificates', extensions: ['pem', 'crt', 'cer'] }, { name: 'All Files', extensions: ['*'] }]
    const title = kind === 'pfx' ? 'Select PKCS#12 Client Certificate (.p12 / .pfx)' : kind === 'key' ? 'Select mTLS Client Private Key (.key / .pem)' : 'Select mTLS Client Certificate (.pem / .crt)'
    const picked = await dialog.showOpenDialog(this.ui, { title, properties: ['openFile'], filters })
    if (picked.canceled || !picked.filePaths[0]) return null
    return { path: picked.filePaths[0] }
  }

  private transportOptions(extra?: import('./replay/httpClient').SendOptions): import('./replay/httpClient').SendOptions {
    const net = this.networkSettings()
    const clientTls = loadClientTlsFromSettings(net)
    return {
      ignoreTlsErrors: net.ignoreTlsErrors,
      http2: net.defaultHttp2,
      followRedirects: net.defaultFollowRedirects,
      upstreamProxy: net.upstreamProxy || undefined,
      proxyBypass: net.proxyBypass || undefined,
      ...(clientTls ? { clientTls } : {}),
      ...(net.userAgent?.trim() ? { defaultUserAgent: net.userAgent.trim() } : {}),
      customAuthHeaders: this.identityConfig().customAuthHeaders,
      ...extra
    }
  }

  private scopedTransportOptions(scope: ScopeRule[], extra?: import('./replay/httpClient').SendOptions): import('./replay/httpClient').SendOptions {
    return this.transportOptions({
      canFollowUrl: (nextUrl) => isInScope(scope, nextUrl),
      ...extra
    })
  }

  // ---- site triage -------------------------------------------------------------

  /** Mark a site known/ignored (or `new` to clear). `inScope` also adds a scope include. */
  setSiteStatus(host: string, status: SiteStatus, inScope: boolean): { statuses: SiteStatusMap; scope: ScopeRule[] } {
    const map = this.db.getSiteStatus(this.workspace.project.id)
    if (status === 'new') delete map[host]
    else map[host] = { status, at: Date.now() }
    const statuses = this.db.setSiteStatus(this.workspace.project.id, map)
    let scope = this.workspace.scope
    if (inScope && !isInScope(scope, `https://${host}/`)) scope = this.addScope(host, 'include')
    return { statuses, scope }
  }

  // ---- intercept -------------------------------------------------------------

  interceptState(): InterceptState {
    return { ...this.intercept, queue: [...this.paused.values()].map((p) => p.item) }
  }

  /** Compute which CDP Fetch stage(s) must be active across tabs. */
  private desiredFetchMode(): 'off' | 'request' | 'response' | 'both' {
    const rules = this.rules()
    const wantReq = (this.intercept.enabled && (this.intercept.stage === 'request' || this.intercept.stage === 'both')) || hasLiveRequestRules(rules)
    const wantRes = (this.intercept.enabled && (this.intercept.stage === 'response' || this.intercept.stage === 'both')) || hasLiveResponseRules(rules)
    if (wantReq && wantRes) return 'both'
    if (wantRes) return 'response'
    if (wantReq) return 'request'
    return 'off'
  }

  /** Bring every tab's Fetch state in line with {@link desiredFetchMode} (after a rules or Intercept change). */
  private async syncFetch(): Promise<void> {
    const mode = this.desiredFetchMode()
    await Promise.all([...this.captures.values()].map((c) => c.setIntercept(mode)))
  }

  private broadcastIntercept(): void {
    this.send(CH.intercept, this.interceptState())
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private onPaused(tab: Pick<ManagedTab, 'id' | 'sessionId'>, capture: TabCapture, params: any, cdpSession: string | undefined): void {
    const isResponseStage = params.responseStatusCode !== undefined || params.responseErrorReason !== undefined
    const req = params.request ?? {}
    const url: string = req.url ?? ''
    const original: ReplayRequestSnapshot = { method: req.method ?? 'GET', url, headers: headersFromCdp(req.headers), body: req.postData ?? '' }

    if (isResponseStage) {
      void this.onPausedResponse(tab, capture, params, cdpSession, original)
      return
    }

    const hold =
      this.intercept.enabled &&
      (this.intercept.stage === 'request' || this.intercept.stage === 'both') &&
      shouldPause({
        resourceType: params.resourceType ?? 'Other',
        url,
        method: original.method,
        inScope: this.inScope(url),
        scoped: hasScope(this.workspace.scope),
        onlyInScope: this.intercept.onlyInScope,
        queued: this.paused.size,
        filter: this.intercept.filter
      })
    if (!hold) {
      // Live traffic still flows through here whenever Fetch is on; apply any live rules on the wire.
      const live = liveRules(this.rules())
      const overrides = live.length ? continueOverrides(original, applyRules(original, live, { env: this.env() }).request) : null
      void capture.continuePaused(params.requestId, cdpSession, overrides).catch((error) => {
        if (this.captures.get(tab.id) !== capture || isTerminalCdpError(error)) return
        this.tabs.setCaptureError(tab.id, `Could not continue request: ${String(error)}`)
        const item: InterceptedRequest = {
          id: randomUUID(),
          tabId: tab.id,
          sessionId: tab.sessionId,
          resourceType: params.resourceType ?? 'Other',
          stage: 'request',
          request: original,
          pausedAt: Date.now()
        }
        this.paused.set(item.id, { item, cdpId: params.requestId, cdpSession })
        this.broadcastIntercept()
      })
      return
    }
    const item: InterceptedRequest = {
      id: randomUUID(),
      tabId: tab.id,
      sessionId: tab.sessionId,
      resourceType: params.resourceType ?? 'Other',
      stage: 'request',
      request: original,
      pausedAt: Date.now()
    }
    this.paused.set(item.id, { item, cdpId: params.requestId, cdpSession })
    this.broadcastIntercept()
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private async onPausedResponse(tab: Pick<ManagedTab, 'id' | 'sessionId'>, capture: TabCapture, params: any, cdpSession: string | undefined, original: ReplayRequestSnapshot): Promise<void> {
    const projectId = this.workspace.project.id
    if (params.responseErrorReason) {
      await capture.continueResponse(params.requestId, cdpSession).catch(() => {})
      return
    }
    const status = typeof params.responseStatusCode === 'number' ? params.responseStatusCode : 200
    const hold =
      this.intercept.enabled &&
      (this.intercept.stage === 'response' || this.intercept.stage === 'both') &&
      shouldPause({
        resourceType: params.resourceType ?? 'Other',
        url: original.url,
        method: original.method,
        status,
        inScope: this.inScope(original.url),
        scoped: hasScope(this.workspace.scope),
        onlyInScope: this.intercept.onlyInScope,
        queued: this.paused.size,
        filter: this.intercept.filter
      })
    const live = liveRules(this.rules())
    const matchingRespRules = live.filter((r) => r.enabled && ruleMatches(r, original) && r.actions.some((a) => a.type === 'setResponseHeader' || a.type === 'removeResponseHeader' || a.type === 'replaceResponseBody'))
    if (!hold && !matchingRespRules.length) {
      await capture.continueResponse(params.requestId, cdpSession).catch(() => {})
      return
    }

    const headers = headersFromCdpArray(params.responseHeaders)
    const statusText = typeof params.responseStatusText === 'string' ? params.responseStatusText : ''
    const ct = headers.find(([k]) => k.toLowerCase() === 'content-type')?.[1] ?? ''
    const needsBody = hold || matchingRespRules.some((r) => r.actions.some((a) => a.type === 'replaceResponseBody'))

    if (!needsBody) {
      // Header-only live response rules (e.g. Strip CSP, Force CORS): never buffer body so SSE/304/204/streams keep working.
      const headerOnlySnap: InterceptResponseSnapshot = { status, statusText, headers, body: '', base64Encoded: true }
      const { response: next, changed } = applyResponseRules(original, headerOnlySnap, matchingRespRules, { env: this.env() })
      try {
        if (changed) {
          await capture.continueResponse(params.requestId, cdpSession, {
            responseCode: status,
            ...(statusText ? { responsePhrase: statusText } : {}),
            responseHeaders: next.headers.map(([name, value]) => ({ name, value }))
          })
        } else {
          await capture.continueResponse(params.requestId, cdpSession)
        }
      } catch {
        /* tab may have navigated or closed */
      }
      return
    }

    // Missing Content-Type defaults to binary-safe base64 so raw bytes are never corrupted as UTF-8.
    const isTextual = !!ct && /json|xml|html|text\/|javascript|ecmascript|css|x-www-form-urlencoded|graphql|svg/i.test(ct)

    let body = ''
    let base64Encoded = false
    let bodyFetched = false
    try {
      const raw = await capture.getPausedResponseBody(params.requestId, cdpSession)
      bodyFetched = true
      if (raw.base64Encoded) {
        if (isTextual) {
          body = Buffer.from(raw.body, 'base64').toString('utf8')
          base64Encoded = false
        } else {
          body = raw.body
          base64Encoded = true
        }
      } else {
        body = raw.body
        base64Encoded = false
      }
    } catch {
      /* 204 / 304 / empty body responses have no body buffer in CDP */
    }

    const responseSnap: InterceptResponseSnapshot = { status, statusText, headers, body, base64Encoded }

    // Re-check capture ownership, active project, and intercept enabled state after the async body fetch
    // so disabling Intercept or switching tabs/projects mid-fetch never strands a paused response.
    if (this.captures.get(tab.id) !== capture || this.workspace.project.id !== projectId) {
      await capture.continueResponse(params.requestId, cdpSession).catch(() => {})
      return
    }
    const stillHold = hold && this.intercept.enabled && (this.intercept.stage === 'response' || this.intercept.stage === 'both')
    if (!stillHold) {
      const { response: next, changed } = matchingRespRules.length
        ? applyResponseRules(original, responseSnap, matchingRespRules, { env: this.env() })
        : { response: responseSnap, changed: false }
      try {
        if (changed && bodyFetched) await capture.fulfillPaused(params.requestId, cdpSession, fulfillParams(next))
        else if (changed) {
          await capture.continueResponse(params.requestId, cdpSession, {
            responseCode: status,
            ...(statusText ? { responsePhrase: statusText } : {}),
            responseHeaders: next.headers.map(([name, value]) => ({ name, value }))
          })
        } else await capture.continueResponse(params.requestId, cdpSession)
      } catch {
        /* tab may have navigated or closed */
      }
      return
    }

    const item: InterceptedRequest = {
      id: randomUUID(),
      tabId: tab.id,
      sessionId: tab.sessionId,
      resourceType: params.resourceType ?? 'Other',
      stage: 'response',
      request: original,
      response: responseSnap,
      pausedAt: Date.now()
    }
    this.paused.set(item.id, { item, cdpId: params.requestId, cdpSession, bodyFetched })
    this.broadcastIntercept()
  }

  async setIntercept(patch: {
    enabled?: boolean
    onlyInScope?: boolean
    stage?: InterceptStage
    filter?: Partial<InterceptFilter>
  }): Promise<InterceptState> {
    const prevStage = this.intercept.stage
    if (typeof patch.onlyInScope === 'boolean') this.intercept.onlyInScope = patch.onlyInScope
    if (patch.stage === 'request' || patch.stage === 'response' || patch.stage === 'both') this.intercept.stage = patch.stage
    if (patch.filter && typeof patch.filter === 'object') {
      this.intercept.filter = sanitizeInterceptFilter({ ...this.intercept.filter, ...patch.filter })
      this.db?.setMeta?.(`interceptfilter:${this.workspace.project.id}`, JSON.stringify(this.intercept.filter))
    }
    const enabledChanged = typeof patch.enabled === 'boolean' && patch.enabled !== this.intercept.enabled
    if (enabledChanged) {
      const previous = this.intercept.enabled
      this.intercept.enabled = patch.enabled!
      // Turning Intercept off must never strand requests: release everything first.
      try {
        if (!patch.enabled) await this.forwardAll()
        await this.syncFetch()
      } catch (error) {
        this.intercept.enabled = previous
        this.intercept.stage = prevStage
        await this.syncFetch().catch(() => {})
        this.broadcastIntercept()
        throw error
      }
    } else if (this.intercept.stage !== prevStage) {
      try {
        await this.syncFetch()
      } catch (error) {
        this.intercept.stage = prevStage
        await this.syncFetch().catch(() => {})
        this.broadcastIntercept()
        throw error
      }
    }
    this.broadcastIntercept()
    return this.interceptState()
  }

  async forwardIntercepted(id: string, edited?: ReplayRequestSnapshot, editedResponse?: InterceptResponseSnapshot): Promise<void> {
    const p = this.paused.get(id)
    if (!p) return
    if (this.forwarding.has(id)) throw new Error('This request is already being forwarded')

    // Local Proxy intercepted item: resolve its awaiting promise directly (applying live rules too).
    if (p.proxyResolve) {
      this.paused.delete(id)
      p.cleanup?.()
      if (p.item.stage === 'response') {
        const origRes = p.item.response ?? { status: 200, statusText: 'OK', headers: [], body: '' }
        const baseRes = editedResponse ? checkResponseSnapshot(editedResponse) : origRes
        const { response: prepared } = applyResponseRules(p.item.request, baseRes, liveRules(this.rules()), { env: this.env() })
        p.proxyResolve({ action: 'forward', response: prepared, modified: responseChanged(origRes, prepared) })
      } else {
        const prepared = applyRules(edited ? checkSnapshot(edited) : p.item.request, liveRules(this.rules()), { env: this.env() }).request
        p.proxyResolve({ action: 'forward', request: prepared })
      }
      this.broadcastIntercept()
      return
    }

    const capture = this.captures.get(p.item.tabId)
    if (!capture) {
      this.paused.delete(id)
      this.broadcastIntercept()
      return
    }

    if (p.item.stage === 'response') {
      const origRes = p.item.response ?? { status: 200, statusText: 'OK', headers: [], body: '' }
      const baseRes = editedResponse ? checkResponseSnapshot(editedResponse) : origRes
      const { response: prepared } = applyResponseRules(p.item.request, baseRes, liveRules(this.rules()), { env: this.env() })
      const changed = responseChanged(origRes, prepared)
      const bodyChanged = prepared.body !== origRes.body || !!prepared.base64Encoded !== !!origRes.base64Encoded
      this.forwarding.add(id)
      try {
        if (changed && (bodyChanged || p.bodyFetched !== false)) {
          await capture.fulfillPaused(p.cdpId, p.cdpSession, fulfillParams(prepared))
        } else if (changed) {
          await capture.continueResponse(p.cdpId, p.cdpSession, {
            responseCode: prepared.status,
            ...(prepared.statusText ? { responsePhrase: prepared.statusText } : {}),
            responseHeaders: prepared.headers.map(([name, value]) => ({ name, value }))
          })
        } else {
          await capture.continueResponse(p.cdpId, p.cdpSession)
        }
        this.paused.delete(id)
      } catch (error) {
        if (isTerminalCdpError(error)) {
          this.paused.delete(id)
          return
        }
        throw error
      } finally {
        this.forwarding.delete(id)
        this.broadcastIntercept()
      }
      return
    }

    const prepared = applyRules(edited ? checkSnapshot(edited) : p.item.request, liveRules(this.rules()), { env: this.env() }).request
    const overrides = continueOverrides(p.item.request, prepared)
    this.forwarding.add(id)
    try {
      await capture.continuePaused(p.cdpId, p.cdpSession, overrides)
      this.paused.delete(id)
    } catch (error) {
      if (isTerminalCdpError(error)) {
        this.paused.delete(id)
        return
      }
      throw error
    } finally {
      this.forwarding.delete(id)
      this.broadcastIntercept()
    }
  }

  async dropIntercepted(id: string, mockResponse?: InterceptResponseSnapshot): Promise<void> {
    const p = this.paused.get(id)
    if (!p) return
    if (this.forwarding.has(id)) throw new Error('This request is already being forwarded')
    const clean = mockResponse ? checkResponseSnapshot(mockResponse) : undefined

    if (p.proxyResolve) {
      this.paused.delete(id)
      p.cleanup?.()
      if (clean && p.item.stage === 'request') p.proxyResolve({ action: 'mock', response: clean })
      else if (clean && p.item.stage === 'response') p.proxyResolve({ action: 'forward', response: clean, modified: true })
      else p.proxyResolve({ action: 'drop' })
      this.broadcastIntercept()
      return
    }

    const capture = this.captures.get(p.item.tabId)
    if (!capture) {
      this.paused.delete(id)
      this.broadcastIntercept()
      return
    }
    this.forwarding.add(id)
    try {
      if (clean) {
        await capture.fulfillPaused(p.cdpId, p.cdpSession, fulfillParams(clean))
      } else {
        await capture.failPaused(p.cdpId, p.cdpSession)
      }
      this.paused.delete(id)
    } catch (error) {
      if (isTerminalCdpError(error)) {
        this.paused.delete(id)
        return
      }
      throw error
    } finally {
      this.forwarding.delete(id)
      this.broadcastIntercept()
    }
  }

  async forwardAll(): Promise<void> {
    const results = await Promise.allSettled([...this.paused.keys()].map((id) => this.forwardIntercepted(id)))
    this.broadcastIntercept()
    const failures = results.filter((r) => r.status === 'rejected')
    if (failures.length) throw new Error(`${failures.length} request(s) could not be forwarded and remain in the queue`)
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
      browserDetached: this.tabs.isDetached(),
      requests: this.traffic.all(),
      replays: this.db.listReplays(this.workspace.project.id),
      findings: this.db.listFindings(this.workspace.project.id),
      notes: this.db.listNotes(this.workspace.project.id),
      siteStatus: this.db.getSiteStatus(this.workspace.project.id)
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
    const s = this.workspace.addSession(name, ephemeral)
    this.proxyReady = this.syncSessionProxies()
    return s
  }

  renameSession(id: string, name: string): BrowserSession[] {
    if (!name.trim()) throw new Error('Identity name cannot be empty')
    if (!this.workspace.session(id)) throw new Error('Identity not found')
    this.workspace.renameSession(id, name)
    return this.workspace.sessions
  }

  /** Clear cookies, storage, cache, and captured auth headers for an identity without deleting it. */
  async clearSession(id: string): Promise<void> {
    const session = this.workspace.session(id)
    if (!session) throw new Error('Identity not found')
    this.auth.forget(id)
    this.db.clearSeenAuth(id)
    if (typeof electronSession?.fromPartition === 'function') {
      const ses = electronSession.fromPartition(partitionFor(session))
      await Promise.allSettled([ses.clearStorageData(), ses.clearCache(), ses.clearAuthCache()])
    }
  }

  listIdentityAuth(): Record<string, import('@shared/identity').SeenAuth[]> {
    const out: Record<string, import('@shared/identity').SeenAuth[]> = {}
    for (const s of this.workspace.sessions) out[s.id] = this.auth.records(s.id)
    return out
  }

  setIdentityAuth(sessionId: string, origin: string, name: string, value: string): import('@shared/identity').SeenAuth[] {
    if (!this.workspace.session(sessionId)) throw new Error('Identity not found')
    const cleanName = name.trim()
    if (!cleanName) throw new Error('Header name is required')
    let normalizedOrigin: string
    try {
      const raw = /^https?:\/\//i.test(origin.trim()) ? origin.trim() : `https://${origin.trim()}`
      normalizedOrigin = new URL(raw).origin
    } catch {
      throw new Error('Enter a valid origin (e.g. https://api.example.com)')
    }
    return this.auth.setManual(sessionId, normalizedOrigin, cleanName, value)
  }

  removeIdentityAuth(sessionId: string, origin: string, name?: string): import('@shared/identity').SeenAuth[] {
    if (!this.workspace.session(sessionId)) throw new Error('Identity not found')
    const rawOrigin = origin.trim().replace(/\/+$/, '').toLowerCase()
    const cleanOrigin = normalizeAuthOrigin(origin)
    this.db.removeSeenAuth(sessionId, cleanOrigin, name)
    if (rawOrigin && rawOrigin !== cleanOrigin) this.db.removeSeenAuth(sessionId, rawOrigin, name)
    return this.auth.removeManual(sessionId, cleanOrigin, name)
  }

  async listIdentityCookies(sessionId: string): Promise<CookieInfo[]> {
    const session = this.workspace.session(sessionId)
    if (!session || typeof electronSession?.fromPartition !== 'function') return []
    const cookies = await electronSession.fromPartition(partitionFor(session)).cookies.get({})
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

  async setIdentityCookie(sessionId: string, c: CookieInfo): Promise<void> {
    const session = this.workspace.session(sessionId)
    if (!session) throw new Error('Identity not found')
    if (!c || typeof c.name !== 'string' || !c.name.trim()) throw new Error('Cookie name is required')
    const domain = typeof c.domain === 'string' ? c.domain.trim() : ''
    if (!domain) throw new Error('Cookie domain is required')
    const rawPath = typeof c.path === 'string' ? c.path.trim() : ''
    const path = !rawPath ? '/' : rawPath.startsWith('/') ? rawPath : `/${rawPath}`
    const ses = electronSession.fromPartition(partitionFor(session))
    await ses.cookies.set({
      url: this.cookieUrl({ ...c, domain, path }),
      name: c.name.trim(),
      value: typeof c.value === 'string' ? c.value : '',
      domain: domain.startsWith('.') ? domain : undefined,
      path,
      secure: !!c.secure,
      httpOnly: !!c.httpOnly,
      sameSite: c.sameSite === 'None' ? 'no_restriction' : c.sameSite === 'Lax' ? 'lax' : c.sameSite === 'Strict' ? 'strict' : 'unspecified',
      expirationDate: c.expires ? c.expires / 1000 : undefined
    })
  }

  async removeIdentityCookie(sessionId: string, c: CookieInfo): Promise<void> {
    const session = this.workspace.session(sessionId)
    if (!session) throw new Error('Identity not found')
    await electronSession.fromPartition(partitionFor(session)).cookies.remove(this.cookieUrl(c), c.name)
  }

  /** Close a session's tabs, drop it, and erase its cookies / storage / cache. */
  async removeSession(id: string): Promise<BrowserSession[]> {
    const session = this.workspace.session(id)
    if (!session || this.workspace.sessions.length <= 1) return this.workspace.sessions
    for (const t of this.tabs.list().filter((t) => t.sessionId === id)) this.tabs.close(t.id)
    this.workspace.removeSession(id)
    this.auth.forget(id)
    this.ensureTab()
    const partition = partitionFor(session)
    const ses = electronSession.fromPartition(partition)
    await Promise.allSettled([ses.clearStorageData(), ses.clearCache(), ses.clearAuthCache()])
    this.unhookPartition(partition)
    unprepareSession(partition)
    return this.workspace.sessions
  }

  /** Write the current project to a JSON file the user chooses. Returns the path, or null if cancelled. */
  async exportProject(): Promise<{ path: string } | null> {
    const doc = this.db.exportProject(this.workspace.project.id)
    const safe = this.workspace.project.name.replace(/[^\w.-]+/g, '-').slice(0, 60) || 'project'
    const res = await dialog.showSaveDialog(this.ui, {
      title: 'Export project',
      defaultPath: `${safe}.wirestoat.json`,
      filters: [{ name: 'Wirestoat project', extensions: ['json'] }]
    })
    if (res.canceled || !res.filePath) return null
    await writeFile(res.filePath, JSON.stringify(doc, null, 2), 'utf8')
    return { path: res.filePath }
  }

  /** Import a project from a JSON file the user chooses, then open it. Returns the snapshot, or null if cancelled. */
  async importProject(): Promise<AppSnapshot | null> {
    const res = await dialog.showOpenDialog(this.ui, {
      title: 'Import project',
      properties: ['openFile'],
      filters: [{ name: 'Wirestoat project', extensions: ['json'] }]
    })
    if (res.canceled || !res.filePaths[0]) return null
    const info = await stat(res.filePaths[0])
    if (info.size > 100 * 1024 * 1024) throw new Error('Project export file is too large (limit: 100 MiB).')
    let raw: unknown
    try {
      raw = JSON.parse(await readFile(res.filePaths[0], 'utf8'))
    } catch {
      throw new Error('Could not read that file as JSON.')
    }
    const project = this.db.importProject(raw)
    return this.switchProject(() => this.workspace.open(project.id))
  }

  private trackReplaySend(replayId: string, abort: AbortController): void {
    let set = this.replaySends.get(replayId)
    if (!set) this.replaySends.set(replayId, (set = new Set()))
    set.add(abort)
  }

  private untrackReplaySend(replayId: string, abort: AbortController): void {
    const set = this.replaySends.get(replayId)
    if (!set) return
    set.delete(abort)
    if (!set.size) this.replaySends.delete(replayId)
  }

  cancelReplay(replayId: string): void {
    const set = this.replaySends.get(replayId)
    if (!set) return
    for (const a of set) a.abort()
  }

  private cancelAllReplays(): void {
    if (!this.replaySends) return
    for (const set of this.replaySends.values()) {
      if (set instanceof AbortController) set.abort()
      else for (const a of set) a.abort()
    }
    this.replaySends.clear()
  }

  async removeProject(id: string): Promise<AppSnapshot> {
    const sessions = this.db.listSessions(id)
    const isActive = id === this.workspace.project.id
    const clearPartitions = async () => {
      if (typeof electronSession?.fromPartition !== 'function') return
      await Promise.allSettled(
        sessions.flatMap((s) => {
          const partition = partitionFor(s)
          this.unhookPartition(partition)
          unprepareSession(partition)
          const ses = electronSession.fromPartition(partition)
          return [ses.clearStorageData(), ses.clearCache(), ses.clearAuthCache()]
        })
      )
    }
    if (isActive) {
      const snap = this.switchProject(() => this.workspace.remove(id))
      await clearPartitions()
      return snap
    }
    this.workspace.remove(id)
    await clearPartitions()
    return this.snapshot()
  }

  switchProject(action: () => void): AppSnapshot {
    if (this.intruderRun) {
      this.cancelIntruder(this.intruderRun)
      this.intruderRun = null
    }
    if (this.sequenceRun) {
      this.stopSequence(this.sequenceRun.id)
      this.sequenceRun = null
    }
    this.cancelAllReplays()
    this.cancelAllAuthz?.()
    this.cancelPendingAuth()
    this.traffic.flushNow()
    this.ws.flushNow?.()
    this.tabs.closeAll()
    this.tabs.clearAllowedCertHosts?.()
    if (this.paused?.size) {
      this.releaseProxyPaused()
      this.paused.clear()
      this.broadcastIntercept()
    }
    this.domMonitorTabs?.clear()
    this.popupOwners?.clear()
    this.requestCaptureKey?.clear()
    this.bodies.clear()
    this.ws.clear()
    this.wsClient?.closeAll()
    this.stopOastPoller?.()
    action()
    this.localProxy?.clearSessionIfNotIn?.(new Set(this.workspace.sessions.map((s) => s.id)))
    this.traffic.reset(restored(this.db.listRequests(this.workspace.project.id, RESTORE_LIMIT)))
    if (this.intercept) {
      this.intercept.filter = this.loadInterceptFilter()
      this.broadcastIntercept()
    }
    this.ws.reset?.(this.db?.listWsFrames?.(this.workspace.project.id) ?? [])
    this.auth.reset(this.db.listSeenAuth(this.workspace.project.id))
    if (this.authzEntries) {
      this.authzEntries = this.db?.listAuthzEntries?.(this.workspace.project.id) ?? []
      this.authzSeenKeys?.clear()
      this.authzTriggeredIds?.clear()
      for (const e of this.authzEntries) this.authzSeenKeys?.add(authzDedupKey(e.method, e.url, e.baselineRequest?.body))
      this.broadcastAuthz?.()
    }
    if (this.oastPayloads) {
      const oastData = this.db?.getOastData?.(this.workspace.project.id) ?? { payloads: [], callbacks: [] }
      this.oastPayloads = oastData.payloads
      this.oastCallbacks = oastData.callbacks
      this.oastLastPollAt = undefined
      this.oastLastError = null
      this.oastPollInFlight = null
      this.interactsh?.reset()
      this.syncOastPoller?.()
      this.broadcastOast?.()
    }
    this.proxyReady = this.syncSessionProxies()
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
    for (const capture of this.captures.values()) {
      capture.recorder.rescope(this.inScope)
    }
  }

  // ---- traffic -------------------------------------------------------------

  async getBody(id: string): Promise<BodyResult | { error: string }> {
    const cached = this.bodies.get(id)
    if (cached) return cached
    const persisted = this.db?.getResponseBody?.(this.workspace.project.id, id)
    if (persisted) {
      this.bodies.set(id, persisted, Buffer.byteLength(persisted.body))
      return persisted
    }
    const req = this.traffic.get(id)
    if (!req) return { error: 'Request not found' }
    const capture = this.captures.get(this.requestCaptureKey.get(id) ?? req.tabId)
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
      return (await this.captures.get(this.requestCaptureKey.get(id) ?? req.tabId)?.getPostData(id)) ?? null
    } catch {
      return null
    }
  }

  clearTraffic(tabId?: string): void {
    for (const [id, capture] of this.captures) {
      if (!tabId || id === tabId || this.popupOwners.get(id) === tabId) capture.clear()
    }
    this.traffic.clear(tabId)
    if (tabId) {
      for (const reqId of this.requestCaptureKey.keys()) {
        if (!this.traffic.get(reqId)) this.requestCaptureKey.delete(reqId)
      }
    } else {
      this.requestCaptureKey.clear()
    }
    this.bodies.clear()
    this.ws.clear((id) => !!this.traffic.get(id))
    this.db.clearRequests(this.workspace.project.id, tabId)
    this.db.clearWsFrames(this.workspace.project.id, tabId ? new Set(this.traffic.all().map((r) => r.id)) : undefined)
  }

  /** Import a HAR 1.2 archive into the active project's Traffic history. */
  async importHar(): Promise<{ count: number } | null> {
    const res = await dialog.showOpenDialog(this.ui, {
      title: 'Import HAR archive',
      properties: ['openFile'],
      filters: [{ name: 'HTTP Archive (HAR)', extensions: ['har', 'json'] }]
    })
    if (res.canceled || !res.filePaths[0]) return null
    const buf = await readBoundedFile(res.filePaths[0], MAX_HAR_FILE_BYTES, 'HAR archive')
    let raw: unknown
    try {
      raw = JSON.parse(buf.toString('utf8'))
    } catch {
      throw new Error('Could not read that file as JSON.')
    }
    const { requests, bodies } = parseHar(raw, {
      sessionId: this.workspace.defaultSession().id,
      isInScope: this.inScope,
      newId: randomUUID
    })
    for (const [id, b] of bodies) {
      this.bodies.set(id, b, Buffer.byteLength(b.body))
      this.persistBody(id, b)
    }
    for (const r of requests) {
      const tagged: NetworkRequest = { ...r, source: 'import' }
      this.traffic.upsert(tagged)
      this.auth.observe(tagged)
    }
    this.traffic.flushNow()
    return { count: requests.length }
  }

  /** Export captured traffic (all project requests, or a filtered subset of requestIds) as a HAR 1.2 archive. */
  async exportHar(opts?: { requestIds?: string[]; targetPath?: string }): Promise<{ path: string; count: number } | null> {
    const all = this.traffic.all()
    const idSet = opts?.requestIds?.length ? new Set(opts.requestIds) : null
    const selected = idSet ? all.filter((r) => idSet.has(r.id)) : all
    if (!selected.length) throw new Error('There are no requests to export.')

    let targetPath = opts?.targetPath
    if (!targetPath) {
      const slug = this.workspace.project.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'wirestoat'
      const picked = await dialog.showSaveDialog(this.ui, {
        title: 'Export HAR archive',
        defaultPath: `${slug}-traffic.har`,
        filters: [{ name: 'HTTP Archive (HAR)', extensions: ['har'] }]
      })
      if (picked.canceled || !picked.filePath) return null
      targetPath = picked.filePath
    }

    const projectId = this.workspace.project.id
    const har = buildHar(selected, (reqId) => this.bodies.get(reqId) ?? this.db?.getResponseBody?.(projectId, reqId))
    await writeFile(targetPath, JSON.stringify(har, null, 2), 'utf8')
    return { path: targetPath, count: selected.length }
  }

  /** Set or clear a highlight color tag and/or inline note on a captured request. */
  setRequestAnnotation(id: string, patch: { color?: RequestColorTag | null; note?: string }): NetworkRequest | null {
    const validColors = new Set<RequestColorTag>(['red', 'orange', 'yellow', 'green', 'blue', 'purple'])
    const cleanPatch: { color?: RequestColorTag | null; note?: string } = {}
    if (patch.color === null) cleanPatch.color = null
    else if (patch.color && validColors.has(patch.color)) cleanPatch.color = patch.color
    if (patch.note !== undefined) cleanPatch.note = patch.note.trim().slice(0, 500)
    const updated = this.traffic.annotate(id, cleanPatch)
    if (updated) this.traffic.flushNow()
    return updated
  }

  // ---- local developer proxy ------------------------------------------------

  proxyState(): LocalProxyState {
    return this.localProxy.state()
  }

  async setProxyConfig(patch: Partial<LocalProxyConfig>): Promise<LocalProxyState> {
    const cur = this.localProxy.state()
    return this.localProxy.applyConfig({
      enabled: patch.enabled ?? cur.enabled,
      host: patch.host ?? cur.host,
      port: patch.port ?? cur.port,
      mitmTls: patch.mitmTls ?? cur.mitmTls,
      sessionId: 'sessionId' in patch ? patch.sessionId : cur.sessionId
    })
  }

  async exportProxyCa(): Promise<{ path: string } | null> {
    const { certPem } = await this.localProxy.ensureCa()
    const res = await dialog.showSaveDialog(this.ui, {
      title: 'Export Wirestoat Local CA Certificate',
      defaultPath: 'wirestoat-local-ca.pem',
      filters: [{ name: 'PEM Certificate', extensions: ['pem', 'crt'] }]
    })
    if (res.canceled || !res.filePath) return null
    await writeFile(res.filePath, certPem, 'utf8')
    return { path: res.filePath }
  }

  // ---- observations & body search ---------------------------------------------

  private cachedText(id: string): string | undefined {
    let b = this.bodies.get(id)
    if (!b) {
      b = this.db?.getResponseBody?.(this.workspace.project.id, id)
      if (b) this.bodies.set(id, b, Buffer.byteLength(b.body))
    }
    return b && !b.base64Encoded ? b.body : undefined
  }

  observations(): Observation[] {
    return observe(this.traffic.all(), (id) => this.cachedText(id))
  }

  jsRecon(): JsReconReport {
    return runJsRecon(this.traffic.all(), (id) => this.cachedText(id))
  }

  /** Run standard GraphQL introspection against an in-scope endpoint. */
  async introspectGraphql(urlStr: string, opts?: { sessionId?: string }): Promise<GraphqlSchemaSummary> {
    let url: URL
    try {
      url = new URL(urlStr)
    } catch {
      throw new Error('Invalid GraphQL URL')
    }
    const scope = this.workspace.scope
    if (!hasScope(scope)) throw new Error('Set a project scope before running GraphQL introspection.')
    if (!isInScope(scope, url.href)) throw new Error(`${url.host} is outside the project scope.`)

    let req: ReplayRequestSnapshot = {
      method: 'POST',
      url: url.href,
      headers: [
        ['Content-Type', 'application/json'],
        ['Accept', 'application/json']
      ],
      body: JSON.stringify({ query: INTROSPECTION_QUERY, operationName: 'IntrospectionQuery' })
    }
    const env = this.env()
    req = applyRules(req, this.rules(), { env }).request
    const finalTarget = effectiveTargetUrl(req)
    let finalUrl: URL
    try {
      finalUrl = new URL(finalTarget)
    } catch {
      throw new Error(`Invalid GraphQL target URL: ${finalTarget}`)
    }
    if (!isInScope(scope, finalUrl.href)) throw new Error(`${finalUrl.host} is outside the project scope.`)
    if (opts?.sessionId) {
      const session = this.workspace.session(opts.sessionId)
      if (session) {
        const creds = await this.credentialsFor(session, finalUrl)
        const idCfg = this.identityConfig()
        req = applyCredentials(req, creds, {
          customAuthHeaders: idCfg.customAuthHeaders,
          bodyQueryRules: idCfg.bodyQueryRules,
          sessionId: session.id
        }).request
      }
    }
    const sent = await this.engine.send(req, this.scopedTransportOptions(scope, { maxBodyBytes: 10 * 1024 * 1024 }))
    if (sent.error || !sent.response) throw new Error(sent.error ?? 'Introspection request failed')
    let parsed: unknown
    try {
      parsed = JSON.parse(sent.response.body)
    } catch {
      throw new Error(`Endpoint returned HTTP ${sent.response.status} (not JSON)`)
    }
    return parseIntrospection(parsed, url.href)
  }

  // ---- BYO OAST / Callback monitor ------------------------------------------

  oastConfig(): OastConfig {
    return this.db?.getOastConfig?.(this.workspace.project.id) ?? { ...DEFAULT_OAST_CONFIG }
  }

  oastState(): OastState {
    const sess = this.interactsh?.current()
    return {
      config: this.oastConfig(),
      payloads: this.oastPayloads,
      callbacks: this.oastCallbacks,
      interactshDomain: sess ? `${sess.correlationId}.${sess.serverHost}` : undefined,
      lastPollAt: this.oastLastPollAt,
      lastError: this.oastLastError
    }
  }

  private broadcastOast(): void {
    this.send(CH.oast, this.oastState())
  }

  private stopOastPoller(): void {
    if (this.oastTimer) {
      clearInterval(this.oastTimer)
      this.oastTimer = null
    }
  }

  private usesNativeInteractsh(cfg: OastConfig): boolean {
    return cfg.mode === 'interactsh' && !cfg.pollUrl.trim() && !!cfg.baseDomain.trim()
  }

  private syncOastPoller(): void {
    this.stopOastPoller()
    const cfg = this.oastConfig()
    if (!cfg.enabled) return
    if (!cfg.pollUrl && !this.usesNativeInteractsh(cfg)) return
    this.oastTimer = setInterval(() => {
      void this.pollOast().catch(() => {})
    }, cfg.pollIntervalSec * 1000)
  }

  setOastConfig(patch: Partial<OastConfig>): OastState {
    const cur = this.oastConfig()
    const next = sanitizeOastConfig({ ...cur, ...patch })
    if (cur.baseDomain !== next.baseDomain || cur.mode !== next.mode) {
      void this.interactsh.deregister(cur.authHeader, this.engine, this.transportOptions())
    }
    this.db.setOastConfig(this.workspace.project.id, next)
    this.oastLastError = null
    this.syncOastPoller()
    this.broadcastOast()
    return this.oastState()
  }

  async generateOastPayload(label = 'Manual', sourceUrl?: string): Promise<OastPayloadRecord> {
    const projectId = this.workspace.project.id
    const cfg = this.oastConfig()
    if (!cfg.baseDomain) throw new Error('Configure an OAST domain or webhook URL in Settings → OAST first.')
    const tag = `tb${randomUUID().replace(/-/g, '').slice(0, 10)}`
    let payload: string
    if (this.usesNativeInteractsh(cfg)) {
      await this.interactsh.ensureRegistered(cfg.baseDomain, cfg.authHeader, this.engine, this.transportOptions())
      if (this.workspace.project.id !== projectId) {
        throw new Error('Active project changed during OAST registration.')
      }
      payload = this.interactsh.buildHostname(tag)
    } else {
      payload = buildOastPayload(cfg, tag)
    }
    if (this.workspace.project.id !== projectId) {
      throw new Error('Active project changed during OAST payload generation.')
    }
    const rec: OastPayloadRecord = { id: randomUUID(), tag, payload, label: label.slice(0, 120), sourceUrl, createdAt: Date.now() }
    this.oastPayloads = [rec, ...this.oastPayloads].slice(0, 200)
    this.db.setOastData(projectId, { payloads: this.oastPayloads, callbacks: this.oastCallbacks })
    this.broadcastOast()
    return rec
  }

  /** Env list augmented with an auto-generated `{{oast}}` variable when OAST is configured and the request references it. */
  private async envWithOast(request: ReplayRequestSnapshot, label: string): Promise<EnvVar[]> {
    const base = this.env()
    if (base.some((v) => v.enabled && v.name === 'oast')) return base
    const raw = `${request.url}\n${request.headers.map(([k, v]) => `${k}:${v}`).join('\n')}\n${request.body}`
    if (!/\{\{\s*oast\s*\}\}/.test(raw)) return base
    const cfg = this.oastConfig()
    if (!cfg.baseDomain) return base
    const rec = await this.generateOastPayload(label, request.url)
    return [...base, { name: 'oast', value: rec.payload, enabled: true }]
  }

  pollOast(): Promise<OastState> {
    const projectId = this.workspace.project.id
    if (this.oastPollInFlight?.projectId === projectId) return this.oastPollInFlight.promise
    const entry: { projectId: string; promise: Promise<OastState> } = {
      projectId,
      promise: null as unknown as Promise<OastState>
    }
    entry.promise = this.doPollOast().finally(() => {
      if (this.oastPollInFlight === entry) this.oastPollInFlight = null
    })
    this.oastPollInFlight = entry
    return entry.promise
  }

  private async doPollOast(): Promise<OastState> {
    const projectId = this.workspace.project.id
    const cfg = this.oastConfig()

    // Native Interactsh v2 protocol (RSA registration + RSA-OAEP/AES-CFB decryption) when mode=interactsh & no custom pollUrl
    if (this.usesNativeInteractsh(cfg)) {
      try {
        const items = await this.interactsh.poll(cfg.baseDomain, cfg.authHeader, this.engine, this.transportOptions())
        if (this.workspace.project.id !== projectId) return this.oastState()
        this.oastLastPollAt = Date.now()
        const incoming = normalizePolledCallbacks(items, this.oastPayloads)
        const known = new Set(this.oastCallbacks.map((c) => c.id))
        const fresh = incoming.filter((c) => !known.has(c.id))
        if (fresh.length) {
          this.oastCallbacks = [...fresh, ...this.oastCallbacks].sort((a, b) => b.timestamp - a.timestamp).slice(0, 500)
          this.db.setOastData(projectId, { payloads: this.oastPayloads, callbacks: this.oastCallbacks })
        }
        this.oastLastError = null
      } catch (e) {
        if (this.workspace.project.id !== projectId) return this.oastState()
        this.oastLastPollAt = Date.now()
        this.oastLastError = e instanceof Error ? e.message : String(e)
      }
      this.broadcastOast()
      return this.oastState()
    }

    if (!cfg.pollUrl) {
      this.oastLastError = 'Set a Poll URL (or use Interactsh mode with a server host) in Settings → OAST.'
      this.broadcastOast()
      return this.oastState()
    }
    const headers: Array<[string, string]> = [['Accept', 'application/json']]
    if (cfg.authHeader) headers.push(['Authorization', cfg.authHeader])
    const res = await this.engine.send(
      { method: 'GET', url: cfg.pollUrl, headers, body: '' },
      this.transportOptions({ timeoutMs: 12_000, maxBodyBytes: 4 * 1024 * 1024 })
    )
    if (this.workspace.project.id !== projectId) return this.oastState()
    this.oastLastPollAt = Date.now()
    if (res.error || !res.response) {
      this.oastLastError = res.error ?? 'Polling failed'
      this.broadcastOast()
      return this.oastState()
    }
    if (res.response.status >= 400) {
      this.oastLastError = `Poll endpoint returned HTTP ${res.response.status}`
      this.broadcastOast()
      return this.oastState()
    }
    try {
      const parsed = JSON.parse(res.response.body)
      const incoming = normalizePolledCallbacks(parsed, this.oastPayloads)
      const known = new Set(this.oastCallbacks.map((c) => c.id))
      const fresh = incoming.filter((c) => !known.has(c.id))
      if (fresh.length) {
        this.oastCallbacks = [...fresh, ...this.oastCallbacks].sort((a, b) => b.timestamp - a.timestamp).slice(0, 500)
        this.db.setOastData(projectId, { payloads: this.oastPayloads, callbacks: this.oastCallbacks })
      }
      this.oastLastError = null
    } catch {
      this.oastLastError = 'Poll endpoint did not return valid JSON'
    }
    this.broadcastOast()
    return this.oastState()
  }

  clearOast(): OastState {
    const cfg = this.oastConfig()
    void this.interactsh.deregister(cfg.authHeader, this.engine, this.transportOptions())
    this.oastPayloads = []
    this.oastCallbacks = []
    this.oastLastError = null
    this.db.setOastData(this.workspace.project.id, { payloads: [], callbacks: [] })
    this.broadcastOast()
    return this.oastState()
  }

  /** Search request bodies, cached/disk response bodies, and headers (plain text or `/regex/flags`). */
  searchBodies(query: string, limit = 200): BodyMatch[] {
    const trimmed = query.trim()
    if (trimmed.length < 2) return []
    const cap = Math.max(1, Math.min(500, Math.round(Number(limit) || 200)))
    let regex: RegExp | null = null
    const rm = trimmed.match(/^\/(.+)\/([gimsuy]*)$/)
    if (rm) {
      const flags = rm[2].replace(/[gy]/g, '')
      regex = compileSafeRegex(rm[1], flags.includes('i') ? flags : `${flags}i`)
      if (!regex) return []
    }
    const lower = trimmed.toLowerCase()
    const out: BodyMatch[] = []
    const seen = new Set<string>()
    const deadline = Date.now() + 1500
    const timedOut = () => Date.now() > deadline
    const testText = (text: string): string | null => {
      if (regex) {
        const m = regex.exec(text)
        if (!m) return null
        const start = Math.max(0, m.index - 40)
        return `${start ? '…' : ''}${text.slice(start, m.index + m[0].length + 60).replace(/\s+/g, ' ')}`
      }
      const i = text.toLowerCase().indexOf(lower)
      if (i === -1) return null
      const start = Math.max(0, i - 40)
      return `${start ? '…' : ''}${text.slice(start, i + lower.length + 60).replace(/\s+/g, ' ')}`
    }
    const pushHit = (requestId: string, where: 'request' | 'response' | 'header', snippet: string): boolean => {
      const key = `${requestId}:${where}`
      if (seen.has(key)) return false
      seen.add(key)
      out.push({ requestId, where, snippet })
      return out.length >= cap
    }

    // 1. Request bodies (postData)
    const allReqs = [...this.traffic.all()].reverse()
    for (let i = 0; i < allReqs.length; i++) {
      if ((i & 63) === 0 && timedOut()) return out
      const req = allReqs[i]
      if (!req.postData) continue
      const snip = testText(req.postData)
      if (snip && pushHit(req.id, 'request', `[Request] ${snip}`)) return out
    }
    // 2. In-memory cached response bodies
    let memIdx = 0
    for (const [id, b] of this.bodies.entries()) {
      if ((memIdx++ & 31) === 0 && timedOut()) return out
      if (b.base64Encoded || !this.traffic.get(id)) continue
      const snip = testText(b.body)
      if (snip && pushHit(id, 'response', snip)) return out
    }
    // 3. Disk-backed SQLite response bodies (paged so large projects never load all bodies into RAM at once)
    if (this.db?.listTextResponseBodies) {
      const PAGE = 100
      const visitedDisk = new Set<string>()
      for (let offset = 0; !timedOut(); offset += PAGE) {
        const batch = this.db.listTextResponseBodies(this.workspace.project.id, PAGE, offset)
        if (!batch.length) break
        let freshInPage = 0
        for (const row of batch) {
          if (visitedDisk.has(row.requestId)) continue
          visitedDisk.add(row.requestId)
          freshInPage++
          if (seen.has(`${row.requestId}:response`) || !this.traffic.get(row.requestId)) continue
          const snip = testText(row.body)
          if (snip && pushHit(row.requestId, 'response', snip)) return out
          if (timedOut()) return out
        }
        if (batch.length < PAGE || freshInPage === 0) break
      }
    }
    // 4. Request & response headers
    for (let i = 0; i < allReqs.length; i++) {
      if ((i & 63) === 0 && timedOut()) return out
      const req = allReqs[i]
      const hdrText = [...req.headers, ...(req.response?.headers ?? [])].map(([k, v]) => `${k}: ${v}`).join('\n')
      const snip = testText(hdrText)
      if (snip && pushHit(req.id, 'header', `[Header] ${snip}`)) return out
    }
    return out
  }

  // ---- notebook ----------------------------------------------------------------

  /** JPEG of the tab's visible page, for screenshot evidence. */
  async screenshot(tabId: string): Promise<{ dataUrl: string; url: string } | null> {
    const tab = this.tabs.get(tabId)
    if (!tab || tab.view.webContents.isDestroyed() || !/^https?:/.test(tab.state.url)) return null
    let img = await tab.view.webContents.capturePage()
    if (img.isEmpty()) return null
    if (img.getSize().width > 1280) img = img.resize({ width: 1280 })
    return { dataUrl: `data:image/jpeg;base64,${img.toJPEG(72).toString('base64')}`, url: tab.state.url }
  }

  private checkNoteLink(l: unknown): NoteLinkInput {
    const link = l as NoteLinkInput
    const kinds = ['request', 'attempt', 'identityRun', 'endpoint', 'wsFrame', 'observation', 'finding', 'site', 'session']
    if (!link || typeof link !== 'object' || !kinds.includes(link.kind) || typeof link.summary !== 'string') throw new Error('Invalid note link')
    return { ...link, summary: link.summary.slice(0, 500) }
  }

  private checkEvidence(e: unknown): EvidenceInput {
    const ev = e as EvidenceInput
    const kinds = ['request', 'attempt', 'identityRun', 'authz', 'endpoint', 'wsFrame', 'screenshot', 'observation', 'session']
    if (!ev || typeof ev !== 'object' || !kinds.includes(ev.kind) || typeof ev.summary !== 'string') throw new Error('Invalid evidence')
    if (ev.kind === 'screenshot' && (!/^data:image\/(jpeg|png);base64,/.test(ev.dataUrl) || ev.dataUrl.length > 4 * 1024 * 1024))
      throw new Error('Invalid screenshot')
    return { ...ev, snapshot: undefined, summary: ev.summary.slice(0, 500) }
  }

  private async preserveEvidence(input: unknown): Promise<EvidenceInput> {
    const ev = this.checkEvidence(input)
    if (ev.kind === 'screenshot') return ev
    const snapshot: NonNullable<EvidenceInput['snapshot']> = { savedAt: Date.now(), unavailable: [] }
    if (ev.kind === 'request' || ev.kind === 'wsFrame') {
      const request = this.traffic.get(ev.requestId)
      if (!request) throw new Error('The request is no longer available to save as evidence')
      snapshot.request = structuredClone(request)
      if (ev.kind === 'wsFrame') {
        const frame = this.ws.get(ev.requestId).find((f) => f.seq === ev.seq)
        if (!frame) throw new Error('The WebSocket frame is no longer available to save')
        snapshot.frame = structuredClone(frame)
        if (frame.truncated) snapshot.unavailable.push('WebSocket message was truncated before saving')
      } else {
        if (request.hasPostData) {
          const body = await this.getPostData(request.id)
          if (body === null || request.postDataTruncated) snapshot.unavailable.push('Complete request body unavailable')
          else snapshot.requestBody = body
        }
        if (request.response) {
          const body = await this.getBody(request.id)
          if ('error' in body) snapshot.unavailable.push(body.error)
          else {
            snapshot.responseBody = structuredClone(body)
            if (body.truncated) snapshot.unavailable.push('Response body exceeds the capture limit; saved content is partial')
          }
        } else snapshot.unavailable.push('No captured response')
      }
    } else if (ev.kind === 'attempt' || ev.kind === 'identityRun') {
      if (!this.db.listReplays(this.workspace.project.id).some((r) => r.id === ev.replayId)) throw new Error('Replay does not belong to this project')
      snapshot.attempts = this.db.listAttempts(ev.replayId).filter((a) => ev.kind === 'attempt' ? a.id === ev.attemptId : a.identity?.runId === ev.runId)
      snapshot.attempts = snapshot.attempts.map((a) => ({ ...a, response: this.db.fullAttemptResponse(a.id) ?? a.response }))
      if (!snapshot.attempts.length) throw new Error('The attempt is no longer available to save')
      if (snapshot.attempts.some((a) => !a.response || a.response.truncated)) snapshot.unavailable.push('Some responses are missing or partial; full-body hashes are retained when available')
    } else if (ev.kind === 'authz') {
      const entry = this.authzEntries.find((x) => x.id === ev.entryId) ?? this.db.listAuthzEntries(this.workspace.project.id).find((x) => x.id === ev.entryId)
      if (!entry) throw new Error('Auto-Authz entry no longer available')
      const baseSession = this.workspace.session(entry.baselineSessionId)
      const attempts: ReplayAttempt[] = [
        {
          id: `${entry.id}:base`,
          replayId: entry.id,
          number: 1,
          request: entry.baselineRequest,
          response: entry.baselineResponse,
          sentAt: entry.timestamp,
          durationMs: 0,
          identity: {
            sessionId: entry.baselineSessionId,
            name: `${entry.baselineSessionName} (baseline)`,
            color: baseSession?.color ?? '#5b8def',
            runId: entry.id,
            cookies: [],
            headers: []
          }
        },
        ...entry.cells.map((c, idx): ReplayAttempt => ({
          id: `${entry.id}:${idx + 2}`,
          replayId: entry.id,
          number: idx + 2,
          request: c.request,
          response: c.response,
          error: c.error,
          sentAt: entry.timestamp,
          durationMs: c.durationMs,
          identity: {
            sessionId: c.targetId,
            name: `${c.targetName} [${c.verdict}]`,
            color: c.targetColor,
            runId: entry.id,
            cookies: [],
            headers: []
          }
        }))
      ]
      snapshot.attempts = attempts
      snapshot.details = JSON.stringify(
        {
          url: entry.url,
          method: entry.method,
          overall: entry.overall,
          baseline: { session: entry.baselineSessionName, status: entry.baselineStatus, size: entry.baselineSize },
          results: entry.cells.map((c) => ({ target: c.targetName, status: c.status, size: c.size, verdict: c.verdict, reason: c.reason }))
        },
        null,
        2
      )
    } else if (ev.kind === 'endpoint') {
      const endpoint = buildEndpoints(this.traffic.all()).find((e) => e.key === ev.endpointKey)
      if (!endpoint) throw new Error('Endpoint no longer available')
      snapshot.details = JSON.stringify(endpoint, null, 2)
    } else if (ev.kind === 'observation') {
      const observation = this.observations().find((o) => o.key === ev.observationKey)
      if (!observation) throw new Error('Observation no longer available')
      snapshot.details = JSON.stringify(observation, null, 2)
    } else if (ev.kind === 'session') {
      const session = this.workspace.session(ev.sessionId)
      if (!session) throw new Error('Session no longer available')
      snapshot.details = JSON.stringify(session, null, 2)
    }
    return { ...ev, snapshot }
  }

  async createFinding(title: string, evidence: unknown[] = []): Promise<import('@shared/types').Finding> {
    const projectId = this.workspace.project.id
    const saved = await Promise.all(evidence.map((e) => this.preserveEvidence(e)))
    if (this.workspace.project.id !== projectId) throw new Error('Project changed while evidence was being saved')
    return this.db.createFinding(projectId, title, saved)
  }

  async addFindingEvidence(id: string, input: unknown): Promise<import('@shared/types').Finding | undefined> {
    const projectId = this.workspace.project.id
    if (!this.db.listFindings(projectId).some((f) => f.id === id)) throw new Error('Finding does not belong to this project')
    const evidence = await this.preserveEvidence(input)
    if (this.workspace.project.id !== projectId) throw new Error('Project changed while evidence was being saved')
    return this.db.addEvidence(id, evidence, projectId)
  }

  /** Export a finding as a folder bundle (`report.md` + embedded screenshots) with optional credential/PII redaction. */
  async exportFindingBundle(id: string, opts?: { redact?: boolean; targetDir?: string }): Promise<{ dir: string; files: string[] } | null> {
    const f = this.db.getFinding(id)
    if (!f || f.projectId !== this.workspace.project.id) throw new Error('Finding not found in this project')
    let parentDir = opts?.targetDir
    if (!parentDir) {
      const res = await dialog.showOpenDialog(this.ui, {
        title: 'Choose folder for exported report bundle',
        properties: ['openDirectory', 'createDirectory']
      })
      if (res.canceled || !res.filePaths[0]) return null
      parentDir = res.filePaths[0]
    }
    return publishBundle(parentDir, f, opts?.redact)
  }

  /** Export all project findings as a combined engagement report (folder bundle with MD+HTML+images, or standalone HTML). */
  async exportProjectReport(opts?: {
    redact?: boolean
    format?: 'bundle' | 'html'
    includeClosed?: boolean
    targetPath?: string
  }): Promise<{ path: string; files: string[]; count: number } | null> {
    const project = this.workspace.project
    const findings = this.db.listFindings(project.id)
    if (!findings.length) throw new Error('There are no findings in this project to export.')
    const scopePatterns = this.workspace.scope.filter((r) => r.enabled).map((r) => `${r.kind === 'exclude' ? '-' : ''}${r.pattern}`)
    const slug = project.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'project'
    const format = opts?.format === 'html' ? 'html' : 'bundle'

    if (format === 'html') {
      let targetPath = opts?.targetPath
      if (!targetPath) {
        const picked = await dialog.showSaveDialog(this.ui, {
          title: 'Export Full Engagement Report (HTML)',
          defaultPath: `${slug}-report.html`,
          filters: [{ name: 'HTML Report', extensions: ['html', 'htm'] }]
        })
        if (picked.canceled || !picked.filePath) return null
        targetPath = picked.filePath
      }
      return publishProjectHtml(targetPath, project.name, findings, {
        redact: opts?.redact,
        includeClosed: opts?.includeClosed,
        scopePatterns
      })
    }

    let parentDir = opts?.targetPath
    if (!parentDir) {
      const picked = await dialog.showOpenDialog(this.ui, {
        title: 'Choose folder for full engagement report bundle',
        properties: ['openDirectory', 'createDirectory']
      })
      if (picked.canceled || !picked.filePaths[0]) return null
      parentDir = picked.filePaths[0]
    }
    return publishProjectBundle(parentDir, project.name, findings, {
      redact: opts?.redact,
      includeClosed: opts?.includeClosed,
      scopePatterns
    })
  }

  /** Pick a local binary or text file (max 10 MB) for Repeater raw binary or multipart uploads. */
  async pickReplayFile(): Promise<{ name: string; mimeType: string; base64: string; size: number } | null> {
    const res = await dialog.showOpenDialog(this.ui, {
      title: 'Choose file to attach',
      properties: ['openFile']
    })
    if (res.canceled || !res.filePaths[0]) return null
    const filePath = res.filePaths[0]
    const buf = await readBoundedFile(filePath, MAX_REPLAY_FILE_BYTES, 'Upload attachment')
    const name = filePath.split(/[/\\]/).pop() ?? 'file.bin'
    const ext = name.split('.').pop()?.toLowerCase() ?? ''
    const mimeByExt: Record<string, string> = {
      txt: 'text/plain',
      json: 'application/json',
      xml: 'application/xml',
      html: 'text/html',
      htm: 'text/html',
      csv: 'text/csv',
      svg: 'image/svg+xml',
      png: 'image/png',
      jpg: 'image/jpeg',
      jpeg: 'image/jpeg',
      gif: 'image/gif',
      webp: 'image/webp',
      pdf: 'application/pdf',
      zip: 'application/zip'
    }
    return {
      name,
      mimeType: mimeByExt[ext] ?? 'application/octet-stream',
      base64: buf.toString('base64'),
      size: buf.length
    }
  }

  /** Import an OpenAPI 3.x or Swagger 2.0 JSON file into Repeater requests. */
  async importOpenApi(): Promise<{ replays: ReplayRequest[] } | null> {
    const res = await dialog.showOpenDialog(this.ui, {
      title: 'Import OpenAPI / Swagger JSON',
      properties: ['openFile'],
      filters: [{ name: 'OpenAPI JSON', extensions: ['json'] }]
    })
    if (res.canceled || !res.filePaths[0]) return null
    const buf = await readBoundedFile(res.filePaths[0], MAX_OPENAPI_FILE_BYTES, 'OpenAPI document')
    let raw: unknown
    try {
      raw = JSON.parse(buf.toString('utf8'))
    } catch {
      throw new Error('Could not read that file as JSON.')
    }
    const items = parseOpenApi(raw)
    if (!items.length) throw new Error('No HTTP operations found in this OpenAPI document.')
    const projectId = this.workspace.project.id
    const replays = items.map((it) => this.db.createReplay(projectId, it.name, it.request))
    return { replays }
  }

  // ---- replay ----------------------------------------------------------------

  async createReplay(opts: { fromRequestId?: string; request?: ReplayRequestSnapshot; name?: string }): Promise<ReplayRequest> {
    const projectId = this.workspace.project.id
    let request = opts.request
    let source: NetworkRequest | undefined
    if (!request && opts.fromRequestId) {
      source = this.traffic.get(opts.fromRequestId)
      if (!source) throw new Error('Request not found')
      if (source.postDataTruncated) throw new Error('This saved request body is incomplete. Capture the request again before replaying.')
      const body = await this.getPostData(source.id)
      if (source.hasPostData && body === null) throw new Error('Request body unavailable. Capture the request again before replaying.')
      request = replayFromCaptured(source, body ?? undefined)
    }
    request ??= { method: 'GET', url: 'https://', headers: [], body: '' }
    const name = opts.name ?? replayName({ request })
    if (this.workspace.project.id !== projectId) throw new Error('Project changed while request was being prepared')
    return this.db.createReplay(projectId, name, request, source?.id)
  }

  async sendReplay(id: string, request: ReplayRequestSnapshot): Promise<ReplayAttempt> {
    const projectId = this.workspace.project.id
    if (!this.db.listReplays(projectId).some((r) => r.id === id)) throw new Error('Replay does not belong to this project')
    this.db.updateReplay(id, { request })
    const abort = new AbortController()
    this.trackReplaySend(id, abort)
    try {
      const extraApplied: string[] = []
      // Optional pre-request macro: run before resolving variables (e.g. fetch fresh CSRF token or nonce).
      const preId = request.options?.preRequestSequenceId
      if (preId && !abort.signal.aborted) {
        const preName = await this.runRefreshSequence(projectId, preId, abort.signal)
        if (this.workspace.project.id !== projectId) throw new Error('Replay cancelled by project change')
        if (abort.signal.aborted) throw new Error('Request cancelled')
        if (preName) extraApplied.push(`Pre-request macro: ${preName}`)
      }

      // The tab keeps `{{vars}}`; the attempt records what actually went out (after vars and rules).
      let env = await this.envWithOast(request, `Repeater ${request.method}`)
      let { request: resolved, applied } = applyRules(resolveRequest(request, env), this.rules(), { env, strictVars: true })
      applied = [...extraApplied, ...applied]
      const sentAt = Date.now()
      let result = await this.engine.send(resolved, this.transportOptions({ signal: abort.signal, maxBodyBytes: 20 * 1024 * 1024 }))
      if (this.workspace.project.id !== projectId) throw new Error('Replay cancelled by project change')
      if (abort.signal.aborted && result.error === 'Stopped') throw new Error('Request cancelled')

      // Optional session-refresh macro: on HTTP 401, run the configured sequence once, update env, and retry.
      const refreshId = request.options?.refreshSequenceId
      if (refreshId && result.response?.status === 401 && !abort.signal.aborted) {
        let refreshed: string | null = null
        try {
          refreshed = await this.runRefreshSequence(projectId, refreshId, abort.signal)
        } catch {
          refreshed = null
        }
        if (refreshed && this.workspace.project.id === projectId && !abort.signal.aborted) {
          const prevOast = env.find((v) => v.name === 'oast' && v.enabled)
          const freshEnv = this.env()
          env = prevOast && !freshEnv.some((v) => v.name === 'oast' && v.enabled) ? [...freshEnv, prevOast] : freshEnv
          const next = applyRules(resolveRequest(request, env), this.rules(), { env, strictVars: true })
          resolved = next.request
          applied = [...extraApplied, ...next.applied, `Refresh macro: ${refreshed}`]
          result = await this.engine.send(resolved, this.transportOptions({ signal: abort.signal, maxBodyBytes: 20 * 1024 * 1024 }))
          if (this.workspace.project.id !== projectId) throw new Error('Replay cancelled by project change')
          if (abort.signal.aborted && result.error === 'Stopped') throw new Error('Request cancelled')
        }
      }

      return this.db.addAttempt(id, {
        request: resolved,
        response: result.response,
        error: result.error,
        sentAt,
        durationMs: result.durationMs,
        appliedRules: applied
      })
    } finally {
      this.untrackReplaySend(id, abort)
    }
  }

  /**
   * Send `count` (2..30) concurrent copies of a request in a synchronized parallel wave
   * for testing business-logic concurrency / race conditions (in-scope targets only).
   */
  async sendReplayParallel(id: string, request: ReplayRequestSnapshot, count: number): Promise<ReplayAttempt[]> {
    const projectId = this.workspace.project.id
    if (!this.db.listReplays(projectId).some((r) => r.id === id)) throw new Error('Replay does not belong to this project')
    const n = Math.max(2, Math.min(MAX_PARALLEL_BURST, Math.round(Number(count) || 5)))
    const scope = this.workspace.scope
    if (!hasScope(scope)) throw new Error('Set a project scope before sending a parallel burst.')
    this.db.updateReplay(id, { request })
    const env = await this.envWithOast(request, `Repeater burst ×${n}`)
    const { request: resolved, applied } = applyRules(resolveRequest(request, env), this.rules(), { env, strictVars: true })
    const targetUrl = effectiveTargetUrl(resolved)
    if (!isInScope(scope, resolved.url) || !isInScope(scope, targetUrl)) {
      throw new Error('Target host is outside the project scope.')
    }
    const abort = new AbortController()
    this.trackReplaySend(id, abort)
    try {
      const sentAt = Date.now()
      const transport = this.scopedTransportOptions(scope, { signal: abort.signal, maxBodyBytes: 5 * 1024 * 1024 })
      const results = await Promise.all(Array.from({ length: n }, () => this.engine.send(resolved, transport)))
      if (this.workspace.project.id !== projectId) throw new Error('Parallel send cancelled by project change')
      if (abort.signal.aborted && results.every((r) => r.error === 'Stopped')) throw new Error('Request cancelled')
      const appliedRules = [...applied, `Parallel burst ×${n}`]
      return results.map((res) =>
        this.db.addAttempt(id, {
          request: resolved,
          response: res.response,
          error: res.error,
          sentAt,
          durationMs: res.durationMs,
          appliedRules
        })
      )
    } finally {
      this.untrackReplaySend(id, abort)
    }
  }

  // ---- replay as ---------------------------------------------------------------

  /** An identity's credentials for `url`: its cookie jar plus the auth headers its pages last sent to that host (or mapped origin). */
  private async credentialsFor(session: BrowserSession, url: URL): Promise<Credentials & { seenAt?: number }> {
    const jar = await electronSession.fromPartition(partitionFor(session)).cookies.get({ url: url.href })
    const cfg = this.identityConfig()
    const seen = pickSeenHeaders(this.auth.records(session.id), url.origin, cfg.crossOriginMaps)
    return { cookies: jar.map((c): [string, string] => [c.name, c.value]), headers: seen?.headers ?? [], seenAt: seen?.updatedAt }
  }

  /** Which credentials each identity would contribute for `url` (names only). */
  async identityPreview(url: string): Promise<IdentityAuthPreview[]> {
    let u: URL
    try {
      u = new URL(url)
    } catch {
      return []
    }
    return Promise.all(
      this.workspace.sessions.map(async (s) => {
        const c = await this.credentialsFor(s, u)
        return { sessionId: s.id, cookies: c.cookies.map(([k]) => k), headers: c.headers.map(([k]) => k), headersSeenAt: c.seenAt }
      })
    )
  }

  /**
   * Send `request` once per target identity (null = no credentials), in order,
   * replacing its cookies and auth headers. Only in-scope hosts: this spreads
   * several identities' credentials, so it is an active tool.
   */
  async replayAs(id: string, template: ReplayRequestSnapshot, targets: Array<string | null>): Promise<ReplayAttempt[]> {
    const projectId = this.workspace.project.id
    if (!this.db.listReplays(projectId).some((r) => r.id === id)) throw new Error('Replay does not belong to this project')
    const env = await this.envWithOast(template, `Replay As ${template.method}`)
    const { request, applied: appliedRules } = applyRules(resolveRequest(template, env), this.rules(), { env, strictVars: true })
    let url: URL
    let targetUrl: URL
    try {
      url = new URL(request.url)
      targetUrl = new URL(effectiveTargetUrl(request))
    } catch {
      throw new Error(`Invalid URL: ${request.url}`)
    }
    const scope = this.workspace.scope
    if (!hasScope(scope)) throw new Error('Set a project scope before using Replay As.')
    if (!isInScope(scope, url.href) || !isInScope(scope, targetUrl.href)) {
      throw new Error(`${targetUrl.host} is outside the project scope.`)
    }
    const seen = new Set<string | null>()
    const plan = targets.filter((t) => !seen.has(t) && (seen.add(t), t === null || !!this.workspace.session(t)))
    if (!plan.length) throw new Error('Choose at least one identity.')

    this.db.updateReplay(id, { request: template })
    const runId = randomUUID()
    const attempts: ReplayAttempt[] = []
    // Sequential on purpose: predictable order and no burst against the target.
    const sessions = plan.map((target) => target ? { ...this.workspace.session(target)! } : null)
    const abort = new AbortController()
    this.trackReplaySend(id, abort)
    try { for (const session of sessions) {
      if (abort.signal.aborted || this.workspace.project.id !== projectId) throw new Error('Replay As cancelled by project change')
      const creds = session ? await this.credentialsFor(session, targetUrl) : null
      if (abort.signal.aborted || this.workspace.project.id !== projectId) throw new Error('Replay As cancelled by project change')
      const idCfg = this.identityConfig()
      const { request: sent, applied } = applyCredentials(request, creds, {
        customAuthHeaders: idCfg.customAuthHeaders,
        bodyQueryRules: idCfg.bodyQueryRules,
        sessionId: session?.id ?? null
      })
      const sentAt = Date.now()
      const result = await this.engine.send(sent, this.scopedTransportOptions(scope, { signal: abort.signal, maxBodyBytes: 20 * 1024 * 1024 }))
      if (abort.signal.aborted || this.workspace.project.id !== projectId) throw new Error('Replay As cancelled by project change')
      attempts.push(
        this.db.addAttempt(id, {
          request: sent,
          response: result.response,
          error: result.error,
          sentAt,
          durationMs: result.durationMs,
          appliedRules,
          identity: {
            sessionId: session?.id ?? null,
            name: session?.name ?? 'No credentials',
            color: session?.color ?? NO_CREDENTIALS_COLOR,
            runId,
            cookies: applied.cookies,
            headers: applied.headers
          }
        })
      )
    } } finally { this.untrackReplaySend(id, abort) }
    return attempts
  }

  // ---- live background Auto-Authz ("Autorize") ------------------------------

  authzState(): AuthzState {
    return {
      config: this.authzConfig(),
      entries: this.authzEntries,
      activeCount: this.authzRunning + this.authzQueue.length
    }
  }

  private broadcastAuthz(): void {
    this.send(CH.authz, this.authzState())
  }

  setAuthzConfig(patch: Partial<AuthzConfig>): AuthzState {
    const cur = this.authzConfig()
    const next = sanitizeAuthzConfig({
      ...cur,
      ...patch,
      detector: patch.detector ? { ...cur.detector, ...patch.detector } : cur.detector
    })
    if (next.enabled && !hasScope(this.workspace.scope)) {
      throw new Error('Set a project scope before enabling Auto-Authz.')
    }
    this.db.setAuthzConfig(this.workspace.project.id, next)
    if (!next.enabled) this.cancelAllAuthz()
    this.broadcastAuthz()
    return this.authzState()
  }

  clearAuthz(): AuthzState {
    this.cancelAllAuthz()
    this.authzEntries = []
    this.authzSeenKeys.clear()
    this.authzTriggeredIds.clear()
    this.db.clearAuthzEntries(this.workspace.project.id)
    this.broadcastAuthz()
    return this.authzState()
  }

  private cancelAllAuthz(): void {
    if (this.authzQueue) this.authzQueue.length = 0
    if (this.authzInFlight) {
      for (const a of this.authzInFlight) a.abort()
      this.authzInFlight.clear()
    }
  }

  private maybeQueueAutoAuthz(req: NetworkRequest): void {
    const cfg = this.authzConfig()
    if (!cfg.enabled) return
    if (req.postDataTruncated) return
    if (this.authzTriggeredIds.has(req.id)) return
    if (this.authzQueue.length >= MAX_AUTHZ_QUEUE) return
    if (!shouldAutoTestRequest(req, cfg, { scoped: hasScope(this.workspace.scope) })) return
    // When a request has a POST body not yet loaded inline (e.g. large GraphQL body), defer dedup until body is fetched.
    const needsPostBodyForDedup = req.hasPostData && req.postData === undefined
    if (!needsPostBodyForDedup) {
      const dedup = authzDedupKey(req.method, req.url, req.postData)
      if (cfg.deduplicate && this.authzSeenKeys.has(dedup)) return
      if (cfg.deduplicate) addBounded(this.authzSeenKeys, dedup, MAX_AUTHZ_SEEN_KEYS)
    }
    addBounded(this.authzTriggeredIds, req.id, MAX_AUTHZ_TRIGGERED_IDS)
    const projectId = this.workspace.project.id
    this.enqueueAuthz(() => this.runAuthzForRequest(projectId, req, cfg, needsPostBodyForDedup))
  }

  async testRequestInAuthz(requestId: string): Promise<boolean> {
    const req = this.traffic.get(requestId)
    if (!req) throw new Error('Request not found')
    if (!req.response) throw new Error('Request has not received a response yet')
    if (!hasScope(this.workspace.scope) || !isInScope(this.workspace.scope, req.url)) {
      throw new Error('Request must be in project scope to test in Auto-Authz.')
    }
    const cfg = this.authzConfig()
    const plan = cfg.testTargets.filter((t) => t === null || (t !== req.sessionId && !!this.workspace.session(t)))
    if (!plan.length) {
      throw new Error("Select at least one test identity (other than this request's identity) or No credentials in Auto-Authz.")
    }
    const projectId = this.workspace.project.id
    this.enqueueAuthz(() => this.runAuthzForRequest(projectId, req, cfg))
    return true
  }

  async retestAuthzEntry(entryId: string): Promise<void> {
    const entry = this.authzEntries.find((e) => e.id === entryId)
    if (!entry) throw new Error('Auto-Authz entry not found')
    if (!hasScope(this.workspace.scope) || !isInScope(this.workspace.scope, entry.url)) {
      throw new Error('Request is outside the current project scope.')
    }
    const cfg = this.authzConfig()
    const plan = cfg.testTargets.filter((t) => t === null || (t !== entry.baselineSessionId && !!this.workspace.session(t)))
    if (!plan.length) {
      throw new Error("Select at least one test identity (other than this entry's baseline identity) or No credentials in Auto-Authz.")
    }
    const projectId = this.workspace.project.id
    this.enqueueAuthz(() =>
      this.runAuthzSnapshot(
        projectId,
        {
          entryId: entry.id,
          sourceRequestId: entry.sourceRequestId,
          method: entry.method,
          url: entry.url,
          host: entry.host,
          path: entry.path,
          baselineSessionId: entry.baselineSessionId,
          baselineSessionName: entry.baselineSessionName,
          baselineStatus: entry.baselineStatus,
          baselineSize: entry.baselineSize,
          baselineRequest: entry.baselineRequest,
          baselineResponse: entry.baselineResponse
        },
        cfg
      )
    )
  }

  private enqueueAuthz(task: () => Promise<void>): void {
    this.authzQueue.push(task)
    this.broadcastAuthz()
    this.drainAuthz()
  }

  private drainAuthz(): void {
    const MAX_CONCURRENCY = 2
    while (this.authzRunning < MAX_CONCURRENCY && this.authzQueue.length > 0) {
      const task = this.authzQueue.shift()!
      this.authzRunning++
      this.broadcastAuthz()
      void task()
        .catch(() => {})
        .finally(() => {
          this.authzRunning = Math.max(0, this.authzRunning - 1)
          this.broadcastAuthz()
          this.drainAuthz()
        })
    }
  }

  private async runAuthzForRequest(projectId: string, req: NetworkRequest, cfg: AuthzConfig, checkDedupAfterBody = false): Promise<void> {
    if (this.workspace.project.id !== projectId || !req.response || req.postDataTruncated) return
    const postData = req.hasPostData ? ((await this.getPostData(req.id)) ?? '') : ''
    if (checkDedupAfterBody && cfg.deduplicate) {
      const dedup = authzDedupKey(req.method, req.url, postData)
      if (this.authzSeenKeys.has(dedup)) return
      addBounded(this.authzSeenKeys, dedup, MAX_AUTHZ_SEEN_KEYS)
    }
    const baselineRequest = replayFromCaptured(req, postData)
    let baselineResponse: import('@shared/types').ReplayResponseSnapshot | undefined
    const bodyRes = await this.getBody(req.id)
    if (!('error' in bodyRes)) {
      baselineResponse = {
        status: req.response.status,
        statusText: req.response.statusText,
        httpVersion: req.response.protocol || 'HTTP/1.1',
        headers: req.response.headers,
        body: bodyRes.base64Encoded ? '' : bodyRes.body,
        bodyBase64: bodyRes.base64Encoded ? bodyRes.body : undefined,
        truncated: bodyRes.truncated,
        size: bodyRes.size,
        mimeType: req.response.mimeType
      }
    }
    const baseSession = this.workspace.session(req.sessionId)
    await this.runAuthzSnapshot(
      projectId,
      {
        entryId: randomUUID(),
        sourceRequestId: req.id,
        method: req.method,
        url: req.url,
        host: req.host,
        path: `${req.path}${req.query ? `?${req.query}` : ''}`,
        baselineSessionId: req.sessionId,
        baselineSessionName: baseSession?.name ?? 'Default',
        baselineStatus: req.response.status,
        baselineSize: baselineResponse?.size ?? req.response.bodySize ?? req.response.size ?? 0,
        baselineRequest,
        baselineResponse
      },
      cfg
    )
  }

  private async runAuthzSnapshot(
    projectId: string,
    base: {
      entryId: string
      sourceRequestId: string
      method: string
      url: string
      host: string
      path: string
      baselineSessionId: string
      baselineSessionName: string
      baselineStatus: number
      baselineSize: number
      baselineRequest: ReplayRequestSnapshot
      baselineResponse?: import('@shared/types').ReplayResponseSnapshot
    },
    cfg: AuthzConfig
  ): Promise<void> {
    if (this.workspace.project.id !== projectId) return
    const scope = this.workspace.scope
    const env = this.env()
    const rules = this.rules()
    const idCfg = this.identityConfig()
    const baseReq = applyRules(base.baselineRequest, rules, { env }).request
    let targetUrl: URL
    try {
      targetUrl = new URL(effectiveTargetUrl(baseReq))
    } catch {
      return
    }
    if (!hasScope(scope) || !isInScope(scope, baseReq.url) || !isInScope(scope, targetUrl.href)) return

    const plan = cfg.testTargets.filter((t) => t === null || (t !== base.baselineSessionId && !!this.workspace.session(t)))
    if (!plan.length) return

    const abort = new AbortController()
    this.authzInFlight.add(abort)
    const cells: AuthzCell[] = []
    try {
      for (const target of plan) {
        if (abort.signal.aborted || this.workspace.project.id !== projectId) return
        const session = target ? this.workspace.session(target) : null
        const creds = session ? await this.credentialsFor(session, targetUrl) : null
        if (abort.signal.aborted || this.workspace.project.id !== projectId) return
        const { request: sent } = applyCredentials(baseReq, creds, {
          customAuthHeaders: idCfg.customAuthHeaders,
          bodyQueryRules: idCfg.bodyQueryRules,
          sessionId: session?.id ?? null
        })
        const result = await this.engine.send(sent, this.scopedTransportOptions(scope, { signal: abort.signal, maxBodyBytes: 5 * 1024 * 1024 }))
        if (abort.signal.aborted || this.workspace.project.id !== projectId) return
        const evalRes = evaluateAuthzCell(
          {
            status: base.baselineStatus,
            headers: base.baselineResponse?.headers,
            body: base.baselineResponse ? (base.baselineResponse.bodyBase64 ? undefined : base.baselineResponse.body) : undefined,
            size: base.baselineSize,
            mimeType: base.baselineResponse?.mimeType,
            truncated: base.baselineResponse?.truncated
          },
          { response: result.response, error: result.error },
          cfg.detector
        )
        cells.push({
          targetId: session?.id ?? null,
          targetName: session?.name ?? 'No credentials',
          targetColor: session?.color ?? NO_CREDENTIALS_COLOR,
          status: result.response?.status,
          size: result.response?.size,
          durationMs: result.durationMs,
          verdict: evalRes.verdict,
          reason: evalRes.reason,
          error: result.error,
          request: sent,
          response: result.response
        })
      }

      if (this.workspace.project.id !== projectId) return
      const entry: AuthzEntry = {
        id: base.entryId,
        sourceRequestId: base.sourceRequestId,
        timestamp: Date.now(),
        method: base.method,
        url: base.url,
        host: base.host,
        path: base.path,
        baselineSessionId: base.baselineSessionId,
        baselineSessionName: base.baselineSessionName,
        baselineStatus: base.baselineStatus,
        baselineSize: base.baselineSize,
        baselineRequest: base.baselineRequest,
        baselineResponse: base.baselineResponse,
        cells,
        overall: summarizeAuthzVerdict(cells)
      }
      this.db.saveAuthzEntry(projectId, entry)
      const idx = this.authzEntries.findIndex((e) => e.id === entry.id)
      if (idx >= 0) this.authzEntries = [entry, ...this.authzEntries.filter((e) => e.id !== entry.id)]
      else this.authzEntries = [entry, ...this.authzEntries].slice(0, 500)
      this.broadcastAuthz()
    } finally {
      this.authzInFlight.delete(abort)
    }
  }

  // ---- intruder --------------------------------------------------------------

  /**
   * Launch a run: send `request` once per payload, each spliced into the single
   * marked position of the raw template. In-scope hosts only (like Replay As)
   * and one run at a time, so the tool cannot be turned into a flood. Results
   * stream back over CH.intruder; nothing is persisted.
   */
  async startIntruder(replayId: string, config: IntruderConfig): Promise<string> {
    if (this.intruderRun) throw new Error('An Intruder run is already in progress.')
    const positions = typeof config.rawTemplate === 'string' ? countPositions(config.rawTemplate) : 0
    if (positions < 1) throw new Error(`Mark at least one insertion point (${MARKER}…${MARKER}) in the request.`)
    const mode = config.mode === 'pitchfork' || config.mode === 'clusterbomb' ? config.mode : 'sniper'
    const lists = (Array.isArray(config.lists) ? config.lists : []).map((l) => (Array.isArray(l) ? l.filter((p) => typeof p === 'string') : []))
    if (jobCount(mode, positions, lists) < 1) {
      throw new Error(mode === 'sniper' ? 'Add at least one payload.' : 'Add payloads for every position.')
    }
    const env = this.env()
    const envMap = new Map(env.filter((v) => v.enabled).map((v) => [v.name, v.value]))
    const rawBaseUrl = String(config.baseUrl)
    if (!envMap.has('oast') && /\{\{\s*oast\s*\}\}/.test(rawBaseUrl) && this.oastConfig().baseDomain) {
      const rec = await this.generateOastPayload('Intruder base URL', rawBaseUrl)
      envMap.set('oast', rec.payload)
    }
    const missing = new Set<string>()
    const baseUrl = substitute(rawBaseUrl, envMap, missing)
    if (missing.size) throw new Error(`Undefined variable: ${[...missing].map((n) => `{{${n}}}`).join(', ')}. Define it in Settings → Environment.`)
    let url: URL
    try {
      url = new URL(baseUrl)
    } catch {
      throw new Error('Enter a valid URL first.')
    }
    const scope = this.workspace.scope
    if (!hasScope(scope)) throw new Error('Set a project scope before using Intruder.')
    if (!isInScope(scope, baseUrl)) throw new Error(`${url.host} is outside the project scope.`)
    if (this.intruderRun) throw new Error('An Intruder run is already in progress.')

    const delayMs = Math.max(0, Math.min(MAX_DELAY_MS, Math.round(Number(config.delayMs) || 0)))
    const concurrency = Math.max(1, Math.min(MAX_CONCURRENCY, Math.round(Number(config.concurrency) || 1)))
    const parallelBurst = config.parallelBurst === true
    const runId = randomUUID()
    this.intruderRun = { id: runId, cancel: false, abort: new AbortController() }
    const runConfig: IntruderConfig = {
      rawTemplate: config.rawTemplate,
      baseUrl,
      mode,
      lists,
      encode: !!config.encode,
      delayMs,
      concurrency,
      ...(parallelBurst ? { parallelBurst: true } : {}),
      processors: Array.isArray(config.processors) ? config.processors : undefined,
      grepMatch: Array.isArray(config.grepMatch) ? config.grepMatch : undefined,
      grepExtract: Array.isArray(config.grepExtract) ? config.grepExtract : undefined,
      ...(typeof config.preRequestSequenceId === 'string' && config.preRequestSequenceId
        ? { preRequestSequenceId: config.preRequestSequenceId }
        : {})
    }
    // Defer execution by one microtask so the IPC caller receives `runId` before synchronous skips/errors emit `done`.
    queueMicrotask(() => {
      if (this.intruderRun?.id === runId && !this.intruderRun.cancel) {
        void this.runIntruder(runId, replayId, runConfig)
      }
    })
    return runId
  }

  /** Load a newline-separated `.txt` test-data file for parameterized runner lists. */
  async loadIntruderListFile(): Promise<{ name: string; lines: string[] } | null> {
    const res = await dialog.showOpenDialog(this.ui, {
      title: 'Load test-data list',
      properties: ['openFile'],
      filters: [{ name: 'Text files', extensions: ['txt', 'list', 'csv'] }]
    })
    if (res.canceled || !res.filePaths[0]) return null
    const filePath = res.filePaths[0]
    const raw = (await readBoundedFile(filePath, MAX_INTRUDER_LIST_BYTES, 'Test-data list')).toString('utf8')
    const lines = parsePayloads(raw).slice(0, MAX_PAYLOADS)
    const name = filePath.split(/[/\\]/).pop() ?? 'list.txt'
    return { name, lines }
  }

  stopIntruder(runId: string): void {
    if (this.intruderRun?.id === runId) this.cancelIntruder(this.intruderRun)
  }

  /** Flag the run as cancelled and interrupt the in-flight request and any pending delay. */
  private cancelIntruder(run: { cancel: boolean; abort: AbortController }): void {
    run.cancel = true
    run.abort.abort()
  }

  /** Wait `ms`, resolving early if `signal` aborts (so Stop ends the throttle at once). */
  private interruptibleDelay(ms: number, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return Promise.resolve()
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', onAbort)
        resolve()
      }, ms)
      const onAbort = (): void => {
        clearTimeout(timer)
        resolve()
      }
      signal.addEventListener('abort', onAbort, { once: true })
    })
  }

  private async runIntruder(runId: string, replayId: string, config: IntruderConfig): Promise<void> {
    const projectId = this.workspace.project.id
    const env = structuredClone(this.env())
    const envMap = new Map(env.filter((v) => v.enabled && v.name).map((v) => [v.name, v.value]))
    const rules = structuredClone(this.rules())
    const originals = markedSpans(config.rawTemplate)
    const jobs = planJobs(config.mode, originals, config.lists)
    const total = jobs.length
    const scope = structuredClone(this.workspace.scope)
    const collected: IntruderResult[] = []
    let stopped = false
    const emit = (p: { results?: IntruderResult[]; done?: boolean; stopped?: boolean; error?: string }): void => {
      if (this.workspace.project.id === projectId) this.send(CH.intruder, { runId, total, ...p })
    }
    const templateUsesOast =
      !envMap.has('oast') &&
      !!this.oastConfig().baseDomain &&
      config.rawTemplate
        .split(/(§[^§]*§)/g)
        .some((part) => !(part.startsWith(MARKER) && part.endsWith(MARKER) && part.length >= 2) && /\{\{\s*oast\s*\}\}/.test(part))
    // Resolve {{env}} in the static template parts ONCE before splicing payloads, so SSTI payloads like
    // {{config}} or {{token}} are never treated as env variables or leaking secrets.
    let baseTemplateError: string | null = null
    let resolvedTemplate = config.rawTemplate
    if (!templateUsesOast && !config.preRequestSequenceId) {
      const missing = new Set<string>()
      const parts = config.rawTemplate.split(/(§[^§]*§)/g)
      resolvedTemplate = parts
        .map((part) => (part.startsWith(MARKER) && part.endsWith(MARKER) && part.length >= 2 ? part : substitute(part, envMap, missing)))
        .join('')
      if (missing.size) {
        baseTemplateError = `Undefined variable${missing.size > 1 ? 's' : ''}: ${[...missing].map((n) => `{{${n}}}`).join(', ')}. Define it in Settings → Environment.`
      }
    }
    const concurrency = Math.max(1, Math.min(MAX_CONCURRENCY, Math.round(Number(config.concurrency) || 1)))
    const parallelBurst = config.parallelBurst === true
    const isCancelled = () => this.intruderRun?.id !== runId || this.intruderRun.cancel

    const executeOne = async (i: number): Promise<IntruderResult | null> => {
      if (isCancelled()) return null
      const job = jobs[i]
      const sentAt = Date.now()
      let processedValues = job.values
      let payload = jobLabel(job.values, job.position)
      let result: IntruderResult
      try {
        let activeEnv = env
        let activeEnvMap = envMap
        let activeTemplate = resolvedTemplate
        let jobTemplateError: string | null = baseTemplateError
        const inactiveUsesOast =
          !!this.oastConfig().baseDomain &&
          job.values.some((v, pIdx) => job.position !== undefined && job.position !== pIdx && /\{\{\s*oast\s*\}\}/.test(v))

        if (config.preRequestSequenceId && this.intruderRun) {
          await this.runRefreshSequence(projectId, config.preRequestSequenceId, this.intruderRun.abort.signal)
          if (isCancelled()) return null
          activeEnv = structuredClone(this.env())
          activeEnvMap = new Map(activeEnv.filter((v) => v.enabled && v.name).map((v) => [v.name, v.value]))
          if (!activeEnvMap.has('oast') && (templateUsesOast || inactiveUsesOast)) {
            const rec = await this.generateOastPayload(`Intruder #${i + 1}`, config.baseUrl)
            if (isCancelled()) return null
            activeEnvMap.set('oast', rec.payload)
            activeEnv = [...activeEnv, { name: 'oast', value: rec.payload, enabled: true }]
          }
          const missingFresh = new Set<string>()
          activeTemplate = config.rawTemplate
            .split(/(§[^§]*§)/g)
            .map((part) => (part.startsWith(MARKER) && part.endsWith(MARKER) && part.length >= 2 ? part : substitute(part, activeEnvMap, missingFresh)))
            .join('')
          jobTemplateError = missingFresh.size
            ? `Undefined variable${missingFresh.size > 1 ? 's' : ''}: ${[...missingFresh].map((n) => `{{${n}}}`).join(', ')}. Define it in Settings → Environment.`
            : null
        } else if (templateUsesOast || (!envMap.has('oast') && inactiveUsesOast)) {
          const rec = await this.generateOastPayload(`Intruder #${i + 1}`, config.baseUrl)
          if (isCancelled()) return null
          activeEnvMap = new Map(envMap)
          activeEnvMap.set('oast', rec.payload)
          activeEnv = [...env, { name: 'oast', value: rec.payload, enabled: true }]
          const missingPerReq = new Set<string>()
          activeTemplate = config.rawTemplate
            .split(/(§[^§]*§)/g)
            .map((part) => (part.startsWith(MARKER) && part.endsWith(MARKER) && part.length >= 2 ? part : substitute(part, activeEnvMap, missingPerReq)))
            .join('')
          jobTemplateError = missingPerReq.size
            ? `Undefined variable${missingPerReq.size > 1 ? 's' : ''}: ${[...missingPerReq].map((n) => `{{${n}}}`).join(', ')}. Define it in Settings → Environment.`
            : null
        }

        const missingSpan = new Set<string>()
        processedValues = job.values.map((v, pIdx) => {
          const activePos = job.position === undefined || job.position === pIdx
          if (!activePos) return substitute(v, activeEnvMap, missingSpan)
          const chain = config.mode === 'sniper' ? config.processors?.[0] : config.processors?.[pIdx]
          return chain?.length ? applyPayloadProcessors(v, chain) : v
        })
        const wireValues = processedValues.map((v, pIdx) => {
          const activePos = job.position === undefined || job.position === pIdx
          return activePos && config.encode ? encodeURIComponent(v) : v
        })
        payload = jobLabel(processedValues, job.position)

        if (jobTemplateError) throw new Error(jobTemplateError)
        if (missingSpan.size) {
          throw new Error(`Undefined variable${missingSpan.size > 1 ? 's' : ''}: ${[...missingSpan].map((n) => `{{${n}}}`).join(', ')}. Define it in Settings → Environment.`)
        }
        const parsedReq = parseRawRequest(applyPayloads(activeTemplate, wireValues, false), config.baseUrl)
        const request = applyRules(parsedReq, rules, { env: activeEnv, strictVars: true }).request
        const effUrl = effectiveTargetUrl(request)
        if (!isInScope(scope, request.url) || !isInScope(scope, effUrl)) {
          result = { id: randomUUID(), index: i, payload, payloads: processedValues, request, error: 'Skipped: out of scope', sentAt, durationMs: 0 }
        } else {
          const sent = await this.engine.send(request, this.scopedTransportOptions(scope, { signal: this.intruderRun?.abort.signal }))
          const grepMatches = sent.response && config.grepMatch?.length ? evaluateGrepMatches(sent.response, config.grepMatch) : undefined
          const grepExtracts = sent.response && config.grepExtract?.length ? evaluateGrepExtracts(sent.response, config.grepExtract) : undefined
          result = {
            id: randomUUID(),
            index: i,
            payload,
            payloads: processedValues,
            request,
            response: sent.response,
            error: sent.error,
            sentAt,
            durationMs: sent.durationMs,
            ...(grepMatches ? { grepMatches } : {}),
            ...(grepExtracts ? { grepExtracts } : {})
          }
        }
      } catch (e) {
        result = { id: randomUUID(), index: i, payload, payloads: processedValues, request: { method: '', url: config.baseUrl, headers: [], body: '' }, error: e instanceof Error ? e.message : 'Could not build request', sentAt, durationMs: 0 }
      }
      if (isCancelled()) return null
      return result
    }

    let pendingBatch: IntruderResult[] = []
    let batchTimer: NodeJS.Timeout | null = null
    const flushBatch = () => {
      if (batchTimer) {
        clearTimeout(batchTimer)
        batchTimer = null
      }
      if (!pendingBatch.length) return
      const out = pendingBatch
      pendingBatch = []
      emit({ results: out })
    }
    const recordResult = (res: IntruderResult) => {
      collected.push(res)
      if (concurrency <= 1) {
        emit({ results: [res] })
      } else {
        pendingBatch.push(res)
        if (pendingBatch.length >= 25) flushBatch()
        else if (!batchTimer) batchTimer = setTimeout(flushBatch, 50)
      }
    }

    try {
      if (parallelBurst) {
        // Synchronized wave execution: release up to `concurrency` requests simultaneously per wave.
        const waveSize = Math.max(2, concurrency)
        for (let start = 0; start < total; start += waveSize) {
          if (isCancelled()) {
            stopped = true
            break
          }
          const indices = Array.from({ length: Math.min(waveSize, total - start) }, (_, k) => start + k)
          const waveResults = await Promise.all(indices.map((idx) => executeOne(idx)))
          for (const res of waveResults) if (res) recordResult(res)
          flushBatch()
          if (isCancelled()) {
            stopped = true
            break
          }
          if (config.delayMs > 0 && start + waveSize < total) await this.interruptibleDelay(config.delayMs, this.intruderRun!.abort.signal)
        }
      } else if (concurrency <= 1) {
        for (let i = 0; i < total; i++) {
          if (isCancelled()) {
            stopped = true
            break
          }
          const res = await executeOne(i)
          if (!res) {
            stopped = true
            break
          }
          recordResult(res)
          if (config.delayMs > 0 && i < total - 1) await this.interruptibleDelay(config.delayMs, this.intruderRun!.abort.signal)
        }
      } else {
        let nextIndex = 0
        const worker = async () => {
          while (!isCancelled()) {
            const idx = nextIndex++
            if (idx >= total) break
            const res = await executeOne(idx)
            if (!res) {
              stopped = true
              break
            }
            recordResult(res)
            if (config.delayMs > 0 && nextIndex < total && !isCancelled()) {
              await this.interruptibleDelay(config.delayMs, this.intruderRun!.abort.signal)
            }
          }
        }
        await Promise.all(Array.from({ length: Math.min(concurrency, total) }, () => worker()))
        if (isCancelled()) stopped = true
      }
      flushBatch()
      collected.sort((a, b) => a.index - b.index)
      this.persistIntruderRun(projectId, runId, replayId, config, collected, stopped)
      emit({ done: true, stopped })
    } catch (e) {
      flushBatch()
      collected.sort((a, b) => a.index - b.index)
      this.persistIntruderRun(projectId, runId, replayId, config, collected, true)
      emit({ done: true, stopped: true, error: e instanceof Error ? e.message : String(e) })
    } finally {
      if (batchTimer) clearTimeout(batchTimer)
      if (this.intruderRun?.id === runId) this.intruderRun = null
    }
  }

  /** Save a finished run so its results survive a restart. Never lets a save error break the stream. */
  private persistIntruderRun(projectId: string, runId: string, replayId: string, config: IntruderConfig, results: IntruderResult[], stopped: boolean): void {
    if (!results.length) return
    try {
      const replayName = this.db.listReplays(projectId).find((r) => r.id === replayId)?.name
      const name = replayName ?? new URL(config.baseUrl).host
      this.db.saveIntruderRun({
        id: runId,
        projectId,
        replayId: replayId || null,
        name,
        config,
        results,
        status: stopped ? 'stopped' : 'complete'
      })
    } catch {
      /* a failed history save must not interrupt the run */
    }
  }

  // ---- sequences -------------------------------------------------------------

  runSequence(sequenceId: string): string {
    const seq = this.db.getSequence(sequenceId)
    if (!seq) throw new Error('Sequence not found.')
    if (!seq.steps.length) throw new Error('Add at least one step.')
    if (!hasScope(this.workspace.scope)) throw new Error('Set a project scope before running a sequence.')
    if (this.sequenceRun) throw new Error('A sequence is already running.')
    const runId = randomUUID()
    this.sequenceRun = { id: runId, cancel: false, abort: new AbortController() }
    queueMicrotask(() => {
      if (this.sequenceRun?.id === runId && !this.sequenceRun.cancel) {
        void this.execSequence(runId, seq)
      }
    })
    return runId
  }

  stopSequence(runId: string): void {
    if (this.sequenceRun?.id === runId) {
      this.sequenceRun.cancel = true
      this.sequenceRun.abort.abort()
    }
  }

  private async execSequence(runId: string, seq: Sequence): Promise<void> {
    const projectId = this.workspace.project.id
    const abort = this.sequenceRun!.abort
    const rules = structuredClone(this.rules())
    const total = seq.steps.length
    const scope = structuredClone(this.workspace.scope)
    const useJar = seq.options?.cookieJar !== false
    const followRedirects = seq.options?.followRedirects === true
    const jar: SequenceCookieJar = new Map()
    // Start from the project environment; each step's extractions add to this scope.
    const vars = new Map<string, string>(this.env().filter((v) => v.enabled && v.name).map((v) => [v.name, v.value]))
    const collected: SequenceStepResult[] = []
    let finalStatus: 'complete' | 'stopped' | 'error' = 'complete'
    const emit = (p: Partial<SequenceRunProgress> & { stepIndex: number }): void => {
      if (this.workspace.project.id === projectId) this.send(CH.sequence, { runId, total, ...p })
    }
    try {
      for (let i = 0; i < total; i++) {
        if (this.sequenceRun?.id !== runId || this.sequenceRun.cancel) {
          finalStatus = 'stopped'
          emit({ stepIndex: i, done: true, stopped: true })
          return
        }
        const step = seq.steps[i]
        const sentAt = Date.now()
        let result: SequenceStepResult
        try {
          const env = [...vars].map(([name, value]) => ({ name, value, enabled: true }))
          const rawStep = `${step.request.url}\n${step.request.headers.map(([k, v]) => `${k}:${v}`).join('\n')}\n${step.request.body}`
          if (!vars.has('oast') && /\{\{\s*oast\s*\}\}/.test(rawStep) && this.oastConfig().baseDomain) {
            const rec = await this.generateOastPayload(`Sequence ${seq.name} · ${step.name}`, step.request.url)
            if (abort.signal.aborted || this.workspace.project.id !== projectId) {
              finalStatus = 'stopped'
              emit({ stepIndex: i, done: true, stopped: true })
              return
            }
            env.push({ name: 'oast', value: rec.payload, enabled: true })
          }
          let request = applyRules(resolveRequest(step.request, env), rules, { env, strictVars: true }).request
          if (useJar) request = applyCookieJar(request, jar)
          const effUrl = effectiveTargetUrl(request)
          if (!isInScope(scope, request.url) || !isInScope(scope, effUrl)) {
            result = { stepId: step.id, request, error: 'Skipped: out of scope', extracted: {}, durationMs: 0 }
          } else {
            let finalUrl = request.url
            const sent = await this.engine.send(
              request,
              this.scopedTransportOptions(scope, {
                signal: abort.signal,
                followRedirects,
                onRedirectHop: (hopRes, hopUrl, nextUrl, nextHeaders) => {
                  finalUrl = nextUrl.href
                  if (!useJar) return nextHeaders
                  collectSetCookies(hopRes, hopUrl, jar)
                  return applyCookieJar({ ...request, url: nextUrl.href, headers: nextHeaders }, jar).headers
                }
              })
            )
            if (abort.signal.aborted) {
              finalStatus = 'stopped'
              emit({ stepIndex: i, done: true, stopped: true })
              return
            }
            if (sent.response && useJar) collectSetCookies(sent.response, finalUrl, jar)
            const extracted = sent.response ? applyExtractions(step, sent.response) : {}
            for (const [k, v] of Object.entries(extracted)) vars.set(k, v)
            result = { stepId: step.id, request, response: sent.response, error: sent.error, extracted, durationMs: sent.durationMs }
          }
        } catch (e) {
          result = { stepId: step.id, request: step.request, error: e instanceof Error ? e.message : 'Could not build request', extracted: {}, durationMs: Date.now() - sentAt }
        }
        collected.push(result)
        emit({ stepIndex: i, result, vars: Object.fromEntries(vars) })
        // A real failure (not an out-of-scope skip) aborts the chain: later steps likely depend on it.
        if (result.error && !result.error.startsWith('Skipped')) {
          finalStatus = 'error'
          emit({ stepIndex: i, done: true, stopped: true, error: result.error })
          return
        }
      }
      emit({ stepIndex: total, done: true, vars: Object.fromEntries(vars) })
    } finally {
      if (collected.length) {
        try {
          this.db?.saveSequenceRun?.({
            id: runId,
            sequenceId: seq.id,
            projectId,
            sequenceName: seq.name,
            status: finalStatus,
            results: collected,
            vars: Object.fromEntries(vars)
          })
        } catch {
          /* failed history save must not break execution */
        }
      }
      if (this.sequenceRun?.id === runId) this.sequenceRun = null
    }
  }

  /** Run a sequence inline as a session-refresh macro (e.g. on HTTP 401), updating project env vars. */
  private async runRefreshSequence(projectId: string, sequenceId: string, signal: AbortSignal): Promise<string | null> {
    const seq = this.db?.getSequence?.(sequenceId)
    if (!seq || seq.projectId !== projectId || !seq.steps.length) return null
    const scope = this.workspace.scope
    if (!hasScope(scope)) return null
    const rules = this.rules()
    const useJar = seq.options?.cookieJar !== false
    const followRedirects = seq.options?.followRedirects === true
    const jar: SequenceCookieJar = new Map()
    const vars = new Map<string, string>(this.env().filter((v) => v.enabled && v.name).map((v) => [v.name, v.value]))
    const extractedAll: Record<string, string> = {}

    for (const step of seq.steps) {
      if (signal.aborted || this.workspace.project.id !== projectId) return null
      const env = [...vars].map(([name, value]) => ({ name, value, enabled: true }))
      const rawStep = `${step.request.url}\n${step.request.headers.map(([k, v]) => `${k}:${v}`).join('\n')}\n${step.request.body}`
      if (!vars.has('oast') && /\{\{\s*oast\s*\}\}/.test(rawStep) && this.oastConfig().baseDomain) {
        const rec = await this.generateOastPayload(`Macro ${seq.name} · ${step.name}`, step.request.url)
        if (signal.aborted || this.workspace.project.id !== projectId) return null
        env.push({ name: 'oast', value: rec.payload, enabled: true })
      }
      let req = applyRules(resolveRequest(step.request, env), rules, { env, strictVars: true }).request
      if (useJar) req = applyCookieJar(req, jar)
      const effUrl = effectiveTargetUrl(req)
      if (!isInScope(scope, req.url) || !isInScope(scope, effUrl)) continue
      let finalUrl = req.url
      const sent = await this.engine.send(
        req,
        this.scopedTransportOptions(scope, {
          signal,
          followRedirects,
          onRedirectHop: (hopRes, hopUrl, nextUrl, nextHeaders) => {
            finalUrl = nextUrl.href
            if (!useJar) return nextHeaders
            collectSetCookies(hopRes, hopUrl, jar)
            return applyCookieJar({ ...req, url: nextUrl.href, headers: nextHeaders }, jar).headers
          }
        })
      )
      if (signal.aborted || this.workspace.project.id !== projectId || sent.error || !sent.response) return null
      if (useJar) collectSetCookies(sent.response, finalUrl, jar)
      const ex = applyExtractions(step, sent.response)
      for (const [k, v] of Object.entries(ex)) {
        vars.set(k, v)
        extractedAll[k] = v
      }
    }
    if (signal.aborted || this.workspace.project.id !== projectId) return null
    if (Object.keys(extractedAll).length) this.exportVarsToEnv(extractedAll)
    return seq.name
  }

  /** Merge extracted sequence variables into the active project's Environment variables. */
  exportVarsToEnv(vars: Record<string, string>): EnvVar[] {
    const current = this.env()
    const map = new Map(current.map((v) => [v.name, { ...v }]))
    for (const [name, value] of Object.entries(vars)) {
      const k = name.trim()
      if (!k || typeof value !== 'string') continue
      map.set(k, { name: k, value, enabled: true })
    }
    return this.db.setEnv(this.workspace.project.id, [...map.values()])
  }

  // ---- standalone WebSocket client ------------------------------------------

  async connectWsClient(urlStr: string, opts?: { sessionId?: string; subprotocol?: string }): Promise<WsClientConnection> {
    let parsed: URL
    try {
      parsed = new URL(urlStr)
    } catch {
      throw new Error('Enter a valid ws:// or wss:// URL.')
    }
    if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
      throw new Error('WebSocket URL must start with ws:// or wss://')
    }
    const httpEquivalent = `${parsed.protocol === 'wss:' ? 'https:' : 'http:'}//${parsed.host}${parsed.pathname}${parsed.search}`
    if (!hasScope(this.workspace.scope)) throw new Error('Set a project scope before connecting with the WebSocket client.')
    if (!isInScope(this.workspace.scope, httpEquivalent)) throw new Error(`${parsed.host} is outside the project scope.`)

    let cookieHeader: string | undefined
    let extraHeaders: Header[] | undefined
    if (opts?.sessionId) {
      const session = this.workspace.session(opts.sessionId)
      if (session) {
        if (typeof electronSession?.fromPartition === 'function') {
          const cookies = await electronSession.fromPartition(partitionFor(session)).cookies.get({ url: httpEquivalent })
          if (cookies.length) cookieHeader = buildCookieHeader(cookies.map((c): [string, string] => [c.name, c.value]))
        }
        const httpOrigin = new URL(httpEquivalent).origin
        const seen = pickSeenHeaders(this.auth.records(session.id), httpOrigin, this.identityConfig().crossOriginMaps)
        const headers = seen?.headers.filter(([k]) => k.toLowerCase() !== 'cookie') ?? []
        if (headers.length) extraHeaders = headers
      }
    }
    const transport = this.transportOptions()
    return this.wsClient.connect(parsed.href, {
      cookieHeader,
      extraHeaders,
      subprotocol: opts?.subprotocol,
      ignoreTlsErrors: transport.ignoreTlsErrors,
      upstreamProxy: transport.upstreamProxy,
      proxyBypass: transport.proxyBypass,
      clientTls: transport.clientTls,
      defaultUserAgent: transport.defaultUserAgent
    })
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
    const domain = typeof c.domain === 'string' ? c.domain.trim().replace(/^\./, '') : ''
    if (!domain) throw new Error('Cookie domain is required')
    const rawPath = typeof c.path === 'string' ? c.path.trim() : ''
    const path = !rawPath ? '/' : rawPath.startsWith('/') ? rawPath : `/${rawPath}`
    return `${c.secure ? 'https' : 'http'}://${domain}${path}`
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
      url: this.cookieUrl({ ...c, domain, path }),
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

  async extendedStorage(tabId: string): Promise<import('@shared/types').ExtendedStorageSnapshot | null> {
    const origin = this.originOf(tabId)
    const capture = this.captures.get(tabId)
    return origin && capture ? capture.extendedStorage(origin) : null
  }

  domMonitorState(tabId: string): import('@shared/types').DomMonitorState {
    const capture = this.captures.get(tabId)
    return capture ? capture.domMonitorState() : { tabId, enabled: this.domMonitorTabs.has(tabId), events: [] }
  }

  async setDomMonitor(tabId: string, enabled: boolean): Promise<import('@shared/types').DomMonitorState> {
    if (enabled) this.domMonitorTabs.add(tabId)
    else this.domMonitorTabs.delete(tabId)
    let capture = this.captures.get(tabId)
    if (!capture && enabled && this.tabs.get(tabId)) {
      await this.tabs.ensureReady(tabId)
      capture = this.captures.get(tabId)
    }
    if (!capture) {
      const state = { tabId, enabled: this.domMonitorTabs.has(tabId), events: [] }
      this.send(CH.domMonitor, state)
      return state
    }
    const state = await capture.setDomMonitor(enabled)
    this.send(CH.domMonitor, state)
    return state
  }

  clearDomMonitor(tabId: string): import('@shared/types').DomMonitorState {
    const capture = this.captures.get(tabId)
    return capture ? capture.clearDomMonitor() : { tabId, enabled: false, events: [] }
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
    const obj = (v: unknown, what: string): Record<string, unknown> => {
      if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`${what} must be an object`)
      return v as Record<string, unknown>
    }
    const pid = () => this.workspace.project.id
    const VALID_TAG_COLORS = new Set<RequestColorTag>(['red', 'orange', 'yellow', 'green', 'blue', 'purple'])
    const sanitizeReplayDraftPatch = (raw: unknown): { name?: string; request?: ReplayRequestSnapshot } => {
      const p = obj(raw ?? {}, 'patch')
      const out: { name?: string; request?: ReplayRequestSnapshot } = {}
      if (p.name !== undefined) out.name = str(p.name, 'name').slice(0, 160)
      if (p.request !== undefined) out.request = checkDraftSnapshot(p.request)
      return out
    }
    const sanitizeAnnotationPatch = (raw: unknown): { color?: RequestColorTag | null; note?: string } => {
      const p = obj(raw ?? {}, 'patch')
      const out: { color?: RequestColorTag | null; note?: string } = {}
      if ('color' in p) {
        if (p.color === null || p.color === '') out.color = null
        else if (typeof p.color === 'string' && VALID_TAG_COLORS.has(p.color as RequestColorTag)) out.color = p.color as RequestColorTag
        else throw new Error('Invalid tag color')
      }
      if (p.note !== undefined) out.note = str(p.note, 'note').slice(0, 1000)
      return out
    }
    const kind = (v: unknown): 'local' | 'session' => (v === 'session' ? 'session' : 'local')
    return {
      'traffic.getBody': (id) => this.getBody(str(id, 'id')),
      'traffic.getPostData': (id) => this.getPostData(str(id, 'id')),
      'traffic.clear': (tabId) => this.clearTraffic(typeof tabId === 'string' ? tabId : undefined),
      'traffic.importHar': () => this.importHar(),
      'traffic.exportHar': (opts) =>
        this.exportHar(
          opts && typeof opts === 'object' && Array.isArray((opts as { requestIds?: unknown }).requestIds)
            ? { requestIds: ((opts as { requestIds: unknown[] }).requestIds).filter((x): x is string => typeof x === 'string') }
            : undefined
        ),
      'traffic.setAnnotation': (id, patch) => this.setRequestAnnotation(str(id, 'id'), sanitizeAnnotationPatch(patch)),
      'proxy.state': () => this.proxyState(),
      'proxy.setConfig': (patch) => this.setProxyConfig((patch ?? {}) as Partial<LocalProxyConfig>),
      'proxy.exportCa': () => this.exportProxyCa(),

      'replay.create': (opts) => this.createReplay(opts ?? {}),
      'replay.update': (id, patch) => this.db.updateReplay(str(id, 'id'), sanitizeReplayDraftPatch(patch), pid()),
      'replay.remove': (id) => this.db.removeReplay(str(id, 'id'), pid()),
      'replay.importOpenApi': () => this.importOpenApi(),
      'replay.pickFile': () => this.pickReplayFile(),
      'env.get': () => this.env(),
      'env.set': (vars) => this.db.setEnv(this.workspace.project.id, vars as EnvVar[]),
      'rules.get': () => this.rules(),
      'rules.set': async (rules) => {
        const saved = this.db.setRules(this.workspace.project.id, rules as Rule[])
        await this.syncFetch()
        return saved
      },
      'network.get': () => this.networkSettings(),
      'network.set': (settings) => this.setNetworkSettings(settings as NetworkSettings),
      'network.bodyCacheStats': () => this.db.responseBodyStats(this.workspace.project.id),
      'network.clearBodyCache': () => {
        this.bodies.clear()
        this.db.clearResponseBodies(this.workspace.project.id)
        return this.db.responseBodyStats(this.workspace.project.id)
      },
      'network.pickCertFile': (k) => this.pickNetworkCertFile(k === 'key' ? 'key' : k === 'pfx' ? 'pfx' : 'cert'),
      'sites.get': () => this.db.getSiteStatus(this.workspace.project.id),
      'sites.set': (host, status, inScope) => this.setSiteStatus(str(host, 'host'), status as SiteStatus, inScope === true),
      'intercept.state': () => this.interceptState(),
      'intercept.set': (patch) => this.setIntercept(patch ?? {}),
      'intercept.forward': (id, edited, editedResponse) => this.forwardIntercepted(str(id, 'id'), edited ?? undefined, editedResponse ?? undefined),
      'intercept.drop': (id, mockResponse) => this.dropIntercepted(str(id, 'id'), mockResponse ?? undefined),
      'intercept.forwardAll': () => this.forwardAll(),
      'replay.send': (id, request) => this.sendReplay(str(id, 'id'), request),
      'replay.sendParallel': (id, request, count) => this.sendReplayParallel(str(id, 'id'), request, Number(count)),
      'replay.cancel': (id) => this.cancelReplay(str(id, 'id')),
      'replay.attempts': (id) => this.db.listAttempts(str(id, 'id'), pid()),
      'replay.sendAs': (id, request, targets) =>
        this.replayAs(str(id, 'id'), request, Array.isArray(targets) ? targets.map((t) => (typeof t === 'string' ? t : null)) : []),
      'identity.preview': (url) => this.identityPreview(str(url, 'url')),
      'identity.getConfig': () => this.identityConfig(),
      'identity.setConfig': (config) => this.setIdentityConfig(config as IdentityConfig),
      'identity.listAuth': () => this.listIdentityAuth(),
      'identity.setAuth': (sid, origin, name, value) => this.setIdentityAuth(str(sid, 'sessionId'), str(origin, 'origin'), str(name, 'name'), str(value, 'value')),
      'identity.removeAuth': (sid, origin, name) => this.removeIdentityAuth(str(sid, 'sessionId'), str(origin, 'origin'), typeof name === 'string' ? name : undefined),
      'identity.listCookies': (sid) => this.listIdentityCookies(str(sid, 'sessionId')),
      'identity.setCookie': (sid, c) => this.setIdentityCookie(str(sid, 'sessionId'), c),
      'identity.removeCookie': (sid, c) => this.removeIdentityCookie(str(sid, 'sessionId'), c),
      'authz.state': () => this.authzState(),
      'authz.setConfig': (patch) => this.setAuthzConfig((patch ?? {}) as Partial<AuthzConfig>),
      'authz.clear': () => this.clearAuthz(),
      'authz.retest': (entryId) => this.retestAuthzEntry(str(entryId, 'entryId')),
      'authz.testRequest': (requestId) => this.testRequestInAuthz(str(requestId, 'requestId')),

      'browser.setDetached': (on) => this.tabs.setDetached(!!on),
      'browser.allowCertHost': (host) => this.tabs.allowCertHost(str(host, 'host')),
      'browser.respondAuth': (id, username, password) =>
        this.respondAuth(str(id, 'id'), username === null ? null : str(username, 'username'), typeof password === 'string' ? password : ''),
      'sequence.list': () => this.db.listSequences(pid()),
      'sequence.create': (name) => this.db.createSequence(pid(), str(name, 'name')),
      'sequence.update': (id, patch) =>
        this.db.updateSequence(
          str(id, 'id'),
          obj(patch ?? {}, 'patch') as {
            name?: string
            steps?: import('@shared/types').SequenceStep[]
            options?: import('@shared/types').SequenceOptions
          },
          pid()
        ),
      'sequence.remove': (id) => this.db.removeSequence(str(id, 'id'), pid()),
      'sequence.run': (id) => this.runSequence(str(id, 'id')),
      'sequence.stop': (runId) => this.stopSequence(str(runId, 'runId')),
      'sequence.runs': (sequenceId) => this.db.listSequenceRuns(pid(), typeof sequenceId === 'string' ? sequenceId : undefined),
      'sequence.deleteRun': (id) => this.db.removeSequenceRun(str(id, 'id'), pid()),
      'sequence.exportVarsToEnv': (vars) => this.exportVarsToEnv((vars ?? {}) as Record<string, string>),
      'intruder.start': (id, config) => this.startIntruder(str(id, 'id'), config as IntruderConfig),
      'intruder.stop': (runId) => this.stopIntruder(str(runId, 'runId')),
      'intruder.runs': () => this.db.listIntruderRuns(pid()),
      'intruder.run': (id) => this.db.getIntruderRun(str(id, 'id'), pid()),
      'intruder.deleteRun': (id) => this.db.removeIntruderRun(str(id, 'id'), pid()),
      'intruder.loadListFile': () => this.loadIntruderListFile(),
      'decoder.runStep': (op, input, arg) => runDecoderStepAsync(str(op, 'op') as TransformOp, str(input, 'input'), typeof arg === 'string' ? arg : ''),
      'decoder.signJwtHs256': (headerJson, payloadJson, secret) => signJwtHs256(str(headerJson, 'header'), str(payloadJson, 'payload'), str(secret, 'secret')),
      'decoder.verifyJwtHs256': (token, secret) => verifyJwtHs256(str(token, 'token'), str(secret, 'secret')),
      'decoder.signJwt': (headerJson, payloadJson, key, alg) =>
        signJwt(str(headerJson, 'header'), str(payloadJson, 'payload'), typeof key === 'string' ? key : '', (typeof alg === 'string' ? alg : 'HS256') as JwtSignAlg),
      'decoder.verifyJwt': (token, key) => verifyJwt(str(token, 'token'), typeof key === 'string' ? key : ''),
      'wsClient.list': () => this.wsClient.list(),
      'wsClient.frames': (id) => this.wsClient.frames(str(id, 'id')),
      'wsClient.connect': (url, opts) => this.connectWsClient(str(url, 'url'), opts ?? undefined),
      'wsClient.send': (id, data, binary) => this.wsClient.send(str(id, 'id'), str(data, 'data'), !!binary),
      'wsClient.close': (id) => this.wsClient.close(str(id, 'id')),
      'traffic.wsFrames': (id) => this.ws.get(str(id, 'id')),
      'traffic.observations': () => this.observations(),
      'traffic.jsRecon': () => this.jsRecon(),
      'traffic.searchBodies': (query, limit) => this.searchBodies(str(query, 'query'), typeof limit === 'number' ? limit : undefined),
      'graphql.introspect': (url, opts) => this.introspectGraphql(str(url, 'url'), opts ?? undefined),
      'domMonitor.state': (tabId) => this.domMonitorState(str(tabId, 'tabId')),
      'domMonitor.setEnabled': (tabId, enabled) => this.setDomMonitor(str(tabId, 'tabId'), !!enabled),
      'domMonitor.clear': (tabId) => this.clearDomMonitor(str(tabId, 'tabId')),
      'oast.state': () => this.oastState(),
      'oast.setConfig': (patch) => this.setOastConfig((patch ?? {}) as Partial<OastConfig>),
      'oast.generate': (label, sourceUrl) =>
        this.generateOastPayload(typeof label === 'string' ? label : undefined, typeof sourceUrl === 'string' ? sourceUrl : undefined),
      'oast.poll': () => this.pollOast(),
      'oast.clear': () => this.clearOast(),

      'notebook.list': () => this.db.listFindings(pid()),
      'notebook.create': (title, evidence) =>
        this.createFinding(str(title, 'title'), Array.isArray(evidence) ? evidence : []),
      'notebook.update': (id, patch) => this.db.updateFinding(str(id, 'id'), obj(patch ?? {}, 'patch'), pid()),
      'notebook.addEvidence': (id, evidence) => this.addFindingEvidence(str(id, 'id'), evidence),
      'notebook.removeEvidence': (id, evidenceId) => this.db.removeEvidence(str(id, 'id'), str(evidenceId, 'evidenceId'), pid()),
      'notebook.remove': (id) => this.db.removeFinding(str(id, 'id'), pid()),
      'notebook.exportBundle': (id, opts) =>
        this.exportFindingBundle(
          str(id, 'id'),
          opts && typeof opts === 'object' ? { redact: (opts as { redact?: unknown }).redact !== false } : undefined
        ),
      'notebook.exportAll': (opts) =>
        this.exportProjectReport(
          opts && typeof opts === 'object'
            ? {
                redact: (opts as { redact?: unknown }).redact !== false,
                format: (opts as { format?: unknown }).format === 'html' ? 'html' : 'bundle',
                includeClosed: (opts as { includeClosed?: unknown }).includeClosed !== false
              }
            : undefined
        ),
      'notes.list': () => this.db.listNotes(pid()),
      'notes.create': (title, links) =>
        this.db.createNote(pid(), str(title, 'title'), Array.isArray(links) ? links.map((l) => this.checkNoteLink(l)) : []),
      'notes.update': (id, patch) => this.db.updateNote(str(id, 'id'), obj(patch ?? {}, 'patch') as { title?: string; body?: string }, pid()),
      'notes.addLink': (id, link) => this.db.addNoteLink(str(id, 'id'), this.checkNoteLink(link), pid()),
      'notes.removeLink': (id, linkId) => this.db.removeNoteLink(str(id, 'id'), str(linkId, 'linkId'), pid()),
      'notes.remove': (id) => this.db.removeNote(str(id, 'id'), pid()),
      'notebook.screenshot': (tabId) => this.screenshot(str(tabId, 'tabId')),

      'storage.cookies': (tabId, all) => this.getCookies(str(tabId, 'tabId'), !!all),
      'storage.setCookie': (tabId, c) => this.setCookie(str(tabId, 'tabId'), c),
      'storage.removeCookie': (tabId, c) => this.removeCookie(str(tabId, 'tabId'), c),
      'storage.domStorage': (tabId) => this.domStorage(str(tabId, 'tabId')),
      'storage.extended': (tabId) => this.extendedStorage(str(tabId, 'tabId')),
      'storage.setItem': (tabId, k, key, value) => this.setStorageItem(str(tabId, 'tabId'), kind(k), str(key, 'key'), str(value, 'value')),
      'storage.removeItem': (tabId, k, key) => this.removeStorageItem(str(tabId, 'tabId'), kind(k), str(key, 'key'))
    }
  }

  dispose(): void {
    if (this.intruderRun) this.cancelIntruder(this.intruderRun)
    if (this.sequenceRun) this.stopSequence(this.sequenceRun.id)
    this.cancelAllReplays()
    this.cancelAllAuthz()
    this.cancelPendingAuth()
    this.stopOastPoller()
    this.interactsh.reset()
    this.releaseProxyPaused()
    this.wsClient.closeAll()
    void this.localProxy.stop()
    this.traffic.flushNow()
    this.ws.flushNow()
    this.tabs.closeAll()
    for (const partition of [...this.hookedPartitions.keys()]) this.unhookPartition(partition)
    this.db.close()
  }
}

/** Strip path separators, traversal segments (`.` / `..`), and control chars from a browser download filename. */
export function sanitizeDownloadFilename(raw: string): string {
  const normalized = String(raw ?? '').replace(/\\/g, '/').replace(/[\x00-\x1f\x7f]/g, '')
  const base = basename(normalized).replace(/^\.+/, '').trim()
  if (!base || base === '.' || base === '..') return 'download'
  return base.slice(0, 200)
}

/** Requests restored from disk belong to a previous run: nothing about them is still in flight. */
function restored(reqs: NetworkRequest[]): NetworkRequest[] {
  return reqs.map((r) => (r.finished ? r : { ...r, finished: true, ...(r.resourceType === 'WebSocket' ? {} : { failed: r.failed ?? 'interrupted' }) }))
}

function bodyError(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e)
  if (/No resource with given identifier|No data found/i.test(msg))
    return 'Chromium no longer holds this response body (it was evicted or the page navigated).'
  return msg
}

function isTerminalCdpError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error)
  return /invalid interceptionid|session with given id not found|target closed|webcontents.*destroyed|debugger is not attached|cannot find context/i.test(msg)
}

/** Validates a draft request snapshot persisted by Repeater (allows in-progress URLs & binary/rawWire metadata). */
function checkDraftSnapshot(v: unknown): ReplayRequestSnapshot {
  const r = v as ReplayRequestSnapshot
  if (!r || typeof r.method !== 'string' || typeof r.url !== 'string' || typeof r.body !== 'string' || !Array.isArray(r.headers)) {
    throw new Error('Invalid request')
  }
  return {
    method: r.method,
    url: r.url,
    body: r.body,
    headers: r.headers.filter((h) => Array.isArray(h) && typeof h[0] === 'string' && typeof h[1] === 'string').map(([n, val]) => [n, val]),
    ...(typeof r.bodyBase64 === 'string' ? { bodyBase64: r.bodyBase64 } : {}),
    ...(typeof r.rawPath === 'string' ? { rawPath: r.rawPath } : {}),
    ...(r.target && typeof r.target === 'object' ? { target: r.target } : {}),
    ...(r.options && typeof r.options === 'object' ? { options: r.options } : {})
  }
}

/** Validates a request snapshot coming from the renderer. */
function checkSnapshot(v: unknown): ReplayRequestSnapshot {
  const r = v as ReplayRequestSnapshot
  if (!r || typeof r.method !== 'string' || typeof r.url !== 'string' || typeof r.body !== 'string' || !Array.isArray(r.headers))
    throw new Error('Invalid request')
  if (!/^https?:\/\//i.test(r.url)) throw new Error('Only http(s) URLs can be forwarded')
  return {
    method: r.method,
    url: r.url,
    body: r.body,
    headers: r.headers.filter((h) => Array.isArray(h) && typeof h[0] === 'string' && typeof h[1] === 'string').map(([n, v]) => [n, v])
  }
}

/** Validates an intercepted or mock response snapshot coming from the renderer. */
function checkResponseSnapshot(v: unknown): InterceptResponseSnapshot {
  const r = v as InterceptResponseSnapshot
  if (!r || typeof r.status !== 'number' || !Number.isFinite(r.status) || r.status < 100 || r.status > 599 || typeof r.body !== 'string' || !Array.isArray(r.headers))
    throw new Error('Invalid response')
  return {
    status: Math.round(r.status),
    statusText: typeof r.statusText === 'string' ? r.statusText : '',
    body: r.body,
    base64Encoded: r.base64Encoded === true,
    headers: r.headers.filter((h) => Array.isArray(h) && typeof h[0] === 'string' && typeof h[1] === 'string').map(([n, v]) => [n, v])
  }
}
