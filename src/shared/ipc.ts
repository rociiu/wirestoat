import type { Observation } from './observations'
import type { JsReconReport } from './jsRecon'
import type { GraphqlSchemaSummary } from './graphql'
import type { OastConfig, OastPayloadRecord, OastState } from './oast'
import type { TransformOp } from './decode'
import type { InterceptFilter, InterceptResponseSnapshot, InterceptStage, InterceptState } from './intercept'
import type { AuthzConfig, AuthzState } from './authz'
import type { IdentityConfig, SeenAuth } from './identity'
import type { EnvVar } from './env'
import type { Rule } from './rules'
import type { SiteStatus, SiteStatusMap } from './sites'
import type {
  AppSnapshot,
  BodyMatch,
  BodyResult,
  BrowserAuthPrompt,
  BrowserNotice,
  BrowserSession,
  BrowserTab,
  CookieInfo,
  DomMonitorState,
  DomStorageSnapshot,
  EvidenceInput,
  ExtendedStorageSnapshot,
  Finding,
  Note,
  NoteLinkInput,
  IdentityAuthPreview,
  IntruderConfig,
  IntruderProgress,
  IntruderRun,
  IntruderRunSummary,
  LocalProxyConfig,
  LocalProxyState,
  NetworkRequest,
  NetworkSettings,
  Project,
  ProjectStats,
  RequestColorTag,
  Sequence,
  SequenceOptions,
  SequenceRunRecord,
  SequenceStep,
  SequenceRunProgress,
  ReplayAttempt,
  ReplayRequest,
  ReplayRequestSnapshot,
  ScopeRule,
  WsClientConnection,
  WsClientEvent,
  WsFrame
} from './types'

export interface Bounds {
  x: number
  y: number
  width: number
  height: number
}

/** The complete, minimal surface the renderer may call on the main process. */
export interface WirestoatApi {
  app: {
    snapshot(): Promise<AppSnapshot>
    setTheme(mode: 'dark' | 'light' | 'system'): void
  }
  project: {
    create(name: string): Promise<AppSnapshot>
    open(id: string): Promise<AppSnapshot>
    rename(id: string, name: string): Promise<Project[]>
    remove(id: string): Promise<AppSnapshot>
    stats(): Promise<Record<string, ProjectStats>>
    /** Save the current project to a file the user picks. Resolves to the path, or null if cancelled. */
    export(): Promise<{ path: string } | null>
    /** Import a project from a file the user picks and open it. Resolves to the new snapshot, or null if cancelled. */
    import(): Promise<AppSnapshot | null>
  }
  session: {
    create(name: string, ephemeral: boolean): Promise<BrowserSession>
    rename(id: string, name: string): Promise<BrowserSession[]>
    clear(id: string): Promise<void>
    remove(id: string): Promise<BrowserSession[]>
  }
  scope: {
    add(pattern: string, kind: 'include' | 'exclude'): Promise<ScopeRule[]>
    update(rule: ScopeRule): Promise<ScopeRule[]>
    remove(id: string): Promise<ScopeRule[]>
  }
  tab: {
    create(opts?: { url?: string; sessionId?: string }): Promise<string>
    close(id: string): Promise<void>
    activate(id: string): Promise<void>
    navigate(id: string, input: string): Promise<void>
    back(id: string): Promise<void>
    forward(id: string): Promise<void>
    reload(id: string): Promise<void>
    stop(id: string): Promise<void>
    setSession(id: string, sessionId: string): Promise<void>
    /** Open or close detached Chrome DevTools for the inspected page. */
    toggleDevTools(id: string): Promise<void>
    /** Re-attach CDP network capture on a tab (e.g. after DevTools detached the debugger). */
    reattachCapture(id: string): Promise<void>
  }
  layout: {
    setPageBounds(bounds: Bounds): void
    setPageVisible(visible: boolean): void
  }
  traffic: {
    getBody(id: string): Promise<BodyResult | { error: string }>
    getPostData(id: string): Promise<string | null>
    clear(tabId?: string): Promise<void>
    /** WebSocket messages of one connection (memory only). */
    wsFrames(requestId: string): Promise<WsFrame[]>
    /** Passive observations over captured traffic (and cached bodies). */
    observations(): Promise<Observation[]>
    /** Passive JS Recon over captured scripts, inline JS, and source maps. */
    jsRecon(): Promise<JsReconReport>
    searchBodies(query: string, limit?: number): Promise<BodyMatch[]>
    /** Import a HAR 1.2 archive via native file dialog. Returns count imported, or null if cancelled. */
    importHar(): Promise<{ count: number } | null>
    /** Export project (or filtered) traffic as a HAR 1.2 archive via save dialog. */
    exportHar(opts?: { requestIds?: string[] }): Promise<{ path: string; count: number } | null>
    /** Set or clear a Traffic row highlight color tag and/or inline note. */
    setAnnotation(id: string, patch: { color?: RequestColorTag | null; note?: string }): Promise<NetworkRequest | null>
  }
  proxy: {
    state(): Promise<LocalProxyState>
    setConfig(patch: Partial<LocalProxyConfig>): Promise<LocalProxyState>
    /** Export the local CA certificate (.pem) via save dialog. */
    exportCa(): Promise<{ path: string } | null>
  }
  graphql: {
    /** Run standard GraphQL Introspection against an in-scope endpoint. */
    introspect(url: string, opts?: { sessionId?: string }): Promise<GraphqlSchemaSummary>
  }
  domMonitor: {
    state(tabId: string): Promise<DomMonitorState>
    setEnabled(tabId: string, enabled: boolean): Promise<DomMonitorState>
    clear(tabId: string): Promise<DomMonitorState>
  }
  oast: {
    state(): Promise<OastState>
    setConfig(config: Partial<OastConfig>): Promise<OastState>
    generate(label?: string, sourceUrl?: string): Promise<OastPayloadRecord>
    poll(): Promise<OastState>
    clear(): Promise<OastState>
  }
  replay: {
    create(opts: { fromRequestId?: string; request?: ReplayRequestSnapshot; name?: string }): Promise<ReplayRequest>
    update(id: string, patch: { name?: string; request?: ReplayRequestSnapshot }): Promise<void>
    remove(id: string): Promise<void>
    send(id: string, request: ReplayRequestSnapshot): Promise<ReplayAttempt>
    cancel(id: string): Promise<void>
    attempts(id: string): Promise<ReplayAttempt[]>
    /** Replay As: one attempt per identity (null = no credentials). */
    sendAs(id: string, request: ReplayRequestSnapshot, targets: Array<string | null>): Promise<ReplayAttempt[]>
    /** Send `count` concurrent copies of a request in a synchronized parallel burst (in-scope only). */
    sendParallel(id: string, request: ReplayRequestSnapshot, count: number): Promise<ReplayAttempt[]>
    /** Import OpenAPI 3.x / Swagger 2.0 JSON into Repeater tabs. */
    importOpenApi(): Promise<{ replays: ReplayRequest[] } | null>
    /** Pick a local binary/text file for Repeater body or multipart upload (capped at 10 MB). */
    pickFile(): Promise<{ name: string; mimeType: string; base64: string; size: number } | null>
  }
  intruder: {
    /** Start a run; results stream back over `on.intruder`. Returns the run id. */
    start(replayId: string, config: IntruderConfig): Promise<string>
    stop(runId: string): Promise<void>
    /** Past runs for this project, newest first (no results). */
    runs(): Promise<IntruderRunSummary[]>
    /** A past run with its full results, or undefined if gone. */
    run(id: string): Promise<IntruderRun | undefined>
    deleteRun(id: string): Promise<void>
    /** Load a newline-separated `.txt` test-data file via native file dialog. */
    loadListFile(): Promise<{ name: string; lines: string[] } | null>
  }
  decoder: {
    /** Run an async crypto/compression step (hash, HMAC, gzip/deflate) in main process. */
    runStep(op: TransformOp, input: string, arg?: string): Promise<string>
    /** Sign a JWT with standard HMAC-SHA256 (HS256) using a user-supplied secret. */
    signJwtHs256(headerJson: string, payloadJson: string, secret: string): Promise<string>
    /** Verify an HS256 JWT signature with a user-supplied secret. */
    verifyJwtHs256(token: string, secret: string): Promise<{ valid: boolean; reason: string }>
    /** Sign a JWT with HS256/384/512, RS256/384/512, ES256/384/512, PS256/384/512, or unsigned `none`. */
    signJwt(headerJson: string, payloadJson: string, key: string, alg?: string): Promise<string>
    /** Verify a JWT using HMAC secret, PEM public key/cert, or JWK/JWKS JSON. */
    verifyJwt(token: string, keyOrSecret: string): Promise<{ valid: boolean; reason: string; alg?: string }>
  }
  wsClient: {
    list(): Promise<WsClientConnection[]>
    frames(connectionId: string): Promise<WsFrame[]>
    connect(url: string, opts?: { sessionId?: string; subprotocol?: string }): Promise<WsClientConnection>
    send(connectionId: string, data: string, binary?: boolean): Promise<WsFrame>
    close(connectionId: string): Promise<void>
  }
  env: {
    get(): Promise<EnvVar[]>
    set(vars: EnvVar[]): Promise<EnvVar[]>
  }
  rules: {
    get(): Promise<Rule[]>
    set(rules: Rule[]): Promise<Rule[]>
  }
  sites: {
    get(): Promise<SiteStatusMap>
    /** Triage a site. `new` clears any stored status; `inScope` also adds a scope include. */
    set(host: string, status: SiteStatus, inScope?: boolean): Promise<{ statuses: SiteStatusMap; scope: ScopeRule[] }>
  }
  browser: {
    /** Pop the persistent browser into its own window, or re-dock it. Page state is preserved. */
    setDetached(on: boolean): Promise<void>
    /** Trust TLS certificate errors for `host` (e.g. staging/self-signed) and reload affected tabs. */
    allowCertHost(host: string): Promise<void>
    /** Respond to (or cancel, with username=null) a pending HTTP Basic/Digest/Proxy authentication prompt. */
    respondAuth(id: string, username: string | null, password?: string): Promise<void>
  }
  network: {
    get(): Promise<NetworkSettings>
    set(settings: NetworkSettings): Promise<NetworkSettings>
    bodyCacheStats(): Promise<{ count: number; bytes: number }>
    clearBodyCache(): Promise<{ count: number; bytes: number }>
    /** Pick a local mTLS PEM certificate, private key, or PKCS#12 (.p12/.pfx) file via native file dialog. */
    pickCertFile(kind: 'cert' | 'key' | 'pfx'): Promise<{ path: string } | null>
  }
  sequence: {
    list(): Promise<Sequence[]>
    create(name: string): Promise<Sequence>
    update(id: string, patch: { name?: string; steps?: SequenceStep[]; options?: SequenceOptions }): Promise<Sequence | undefined>
    remove(id: string): Promise<void>
    /** Run a sequence; steps stream back over `on.sequence`. Returns the run id. */
    run(id: string): Promise<string>
    stop(runId: string): Promise<void>
    /** Past sequence runs for this project, newest first. */
    runs(sequenceId?: string): Promise<SequenceRunRecord[]>
    deleteRun(id: string): Promise<void>
    /** Merge a map of extracted variables into the active project's Environment. */
    exportVarsToEnv(vars: Record<string, string>): Promise<EnvVar[]>
  }
  intercept: {
    state(): Promise<InterceptState>
    set(patch: { enabled?: boolean; onlyInScope?: boolean; stage?: InterceptStage; filter?: Partial<InterceptFilter> }): Promise<InterceptState>
    /** Forward a held request or response, optionally edited. */
    forward(id: string, edited?: ReplayRequestSnapshot, editedResponse?: InterceptResponseSnapshot): Promise<void>
    /** Drop a held item, or fulfill it with a custom mock response. */
    drop(id: string, mockResponse?: InterceptResponseSnapshot): Promise<void>
    forwardAll(): Promise<void>
  }
  identity: {
    preview(url: string): Promise<IdentityAuthPreview[]>
    getConfig(): Promise<IdentityConfig>
    setConfig(config: IdentityConfig): Promise<IdentityConfig>
    listAuth(): Promise<Record<string, SeenAuth[]>>
    setAuth(sessionId: string, origin: string, name: string, value: string): Promise<SeenAuth[]>
    removeAuth(sessionId: string, origin: string, name?: string): Promise<SeenAuth[]>
    listCookies(sessionId: string): Promise<CookieInfo[]>
    setCookie(sessionId: string, cookie: CookieInfo): Promise<void>
    removeCookie(sessionId: string, cookie: CookieInfo): Promise<void>
  }
  authz: {
    state(): Promise<AuthzState>
    setConfig(patch: Partial<AuthzConfig>): Promise<AuthzState>
    clear(): Promise<AuthzState>
    retest(entryId: string): Promise<void>
    testRequest(requestId: string): Promise<boolean>
  }
  notes: {
    list(): Promise<Note[]>
    create(title: string, links?: NoteLinkInput[]): Promise<Note>
    update(id: string, patch: { title?: string; body?: string }): Promise<Note | undefined>
    addLink(id: string, link: NoteLinkInput): Promise<Note | undefined>
    removeLink(id: string, linkId: string): Promise<Note | undefined>
    remove(id: string): Promise<void>
  }
  notebook: {
    list(): Promise<Finding[]>
    create(title: string, evidence?: EvidenceInput[]): Promise<Finding>
    update(
      id: string,
      patch: Partial<
        Omit<Pick<Finding, 'title' | 'status' | 'severity' | 'cvssScore' | 'cvssVector' | 'cwe' | 'asset' | 'steps' | 'impact' | 'remediation' | 'notes' | 'tags'>, 'severity'> & {
          severity?: import('./types').FindingSeverity | null
        }
      >
    ): Promise<Finding | undefined>
    addEvidence(id: string, evidence: EvidenceInput): Promise<Finding | undefined>
    removeEvidence(id: string, evidenceId: string): Promise<Finding | undefined>
    remove(id: string): Promise<void>
    /** JPEG of the tab's page, or null for blank / non-http tabs. */
    screenshot(tabId: string): Promise<{ dataUrl: string; url: string } | null>
    /** Export finding as a folder bundle containing report.md + screenshot image files (with optional redaction). */
    exportBundle(id: string, opts?: { redact?: boolean }): Promise<{ dir: string; files: string[] } | null>
    /** Export all project findings as a combined engagement report (folder bundle with MD+HTML+images, or standalone HTML). */
    exportAll(opts?: { redact?: boolean; format?: 'bundle' | 'html'; includeClosed?: boolean }): Promise<{ path: string; files: string[]; count: number } | null>
  }
  storage: {
    cookies(tabId: string, all?: boolean): Promise<CookieInfo[]>
    setCookie(tabId: string, cookie: CookieInfo): Promise<void>
    removeCookie(tabId: string, cookie: CookieInfo): Promise<void>
    domStorage(tabId: string): Promise<DomStorageSnapshot | null>
    extended(tabId: string): Promise<ExtendedStorageSnapshot | null>
    setItem(tabId: string, kind: 'local' | 'session', key: string, value: string): Promise<void>
    removeItem(tabId: string, kind: 'local' | 'session', key: string): Promise<void>
  }
  on: {
    tabs(cb: (state: { tabs: BrowserTab[]; activeTabId: string | null; detached: boolean }) => void): () => void
    traffic(cb: (batch: NetworkRequest[]) => void): () => void
    shortcut(cb: (name: ShortcutName) => void): () => void
    decoder(cb: (text: string) => void): () => void
    ws(cb: (batch: WsFrame[]) => void): () => void
    wsClient(cb: (event: WsClientEvent) => void): () => void
    intruder(cb: (progress: IntruderProgress) => void): () => void
    intercept(cb: (state: InterceptState) => void): () => void
    sequence(cb: (progress: SequenceRunProgress) => void): () => void
    authz(cb: (state: AuthzState) => void): () => void
    domMonitor(cb: (state: DomMonitorState) => void): () => void
    oast(cb: (state: OastState) => void): () => void
    proxy(cb: (state: LocalProxyState) => void): () => void
    authPrompt(cb: (prompt: BrowserAuthPrompt) => void): () => void
    notice(cb: (notice: BrowserNotice) => void): () => void
  }
}

export type ShortcutName =
  | 'userGuide'
  | 'focusAddress'
  | 'focusSearch'
  | 'sendToReplay'
  | 'sendReplay'
  | 'toggleTraffic'
  | 'toggleBrowser'
  | 'maximizePanel'
  | 'palette'
  | 'toggleIntercept'
  | 'newProject'
  | 'openSettings'

export const CH = {
  invoke: 'wirestoat:invoke',
  send: 'wirestoat:send',
  tabs: 'wirestoat:tabs',
  traffic: 'wirestoat:traffic',
  shortcut: 'wirestoat:shortcut',
  decoder: 'wirestoat:decoder',
  ws: 'wirestoat:ws',
  wsClient: 'wirestoat:wsClient',
  intruder: 'wirestoat:intruder',
  intercept: 'wirestoat:intercept',
  sequence: 'wirestoat:sequence',
  authz: 'wirestoat:authz',
  domMonitor: 'wirestoat:domMonitor',
  oast: 'wirestoat:oast',
  proxy: 'wirestoat:proxy',
  authPrompt: 'wirestoat:authPrompt',
  notice: 'wirestoat:notice'
} as const

/** Request/response methods exposed through the preload bridge (allow-list). */
export const INVOKE_METHODS = [
  'app.snapshot',
  'project.create', 'project.open', 'project.rename', 'project.remove', 'project.stats', 'project.export', 'project.import',
  'session.create', 'session.rename', 'session.clear', 'session.remove',
  'scope.add', 'scope.update', 'scope.remove',
  'tab.create', 'tab.close', 'tab.activate', 'tab.navigate', 'tab.back', 'tab.forward',
  'tab.reload', 'tab.stop', 'tab.setSession', 'tab.toggleDevTools', 'tab.reattachCapture',
  'traffic.getBody', 'traffic.getPostData', 'traffic.clear', 'traffic.wsFrames', 'traffic.observations', 'traffic.jsRecon', 'traffic.searchBodies', 'traffic.importHar', 'traffic.exportHar', 'traffic.setAnnotation',
  'proxy.state', 'proxy.setConfig', 'proxy.exportCa',
  'graphql.introspect',
  'domMonitor.state', 'domMonitor.setEnabled', 'domMonitor.clear',
  'oast.state', 'oast.setConfig', 'oast.generate', 'oast.poll', 'oast.clear',
  'replay.create', 'replay.update', 'replay.remove', 'replay.send', 'replay.sendParallel', 'replay.cancel', 'replay.attempts', 'replay.sendAs', 'replay.importOpenApi', 'replay.pickFile',
  'intruder.start', 'intruder.stop', 'intruder.runs', 'intruder.run', 'intruder.deleteRun', 'intruder.loadListFile',
  'decoder.runStep', 'decoder.signJwtHs256', 'decoder.verifyJwtHs256', 'decoder.signJwt', 'decoder.verifyJwt',
  'wsClient.list', 'wsClient.frames', 'wsClient.connect', 'wsClient.send', 'wsClient.close',
  'env.get', 'env.set',
  'rules.get', 'rules.set',
  'network.get', 'network.set', 'network.bodyCacheStats', 'network.clearBodyCache', 'network.pickCertFile',
  'sites.get', 'sites.set',
  'browser.setDetached', 'browser.allowCertHost', 'browser.respondAuth',
  'sequence.list', 'sequence.create', 'sequence.update', 'sequence.remove', 'sequence.run', 'sequence.stop',
  'sequence.runs', 'sequence.deleteRun', 'sequence.exportVarsToEnv',
  'intercept.state', 'intercept.set', 'intercept.forward', 'intercept.drop', 'intercept.forwardAll',
  'identity.preview', 'identity.getConfig', 'identity.setConfig', 'identity.listAuth', 'identity.setAuth', 'identity.removeAuth', 'identity.listCookies', 'identity.setCookie', 'identity.removeCookie',
  'authz.state', 'authz.setConfig', 'authz.clear', 'authz.retest', 'authz.testRequest',
  'notebook.list', 'notebook.create', 'notebook.update', 'notebook.addEvidence', 'notebook.removeEvidence',
  'notebook.remove', 'notebook.screenshot', 'notebook.exportBundle', 'notebook.exportAll',
  'notes.list', 'notes.create', 'notes.update', 'notes.addLink', 'notes.removeLink', 'notes.remove',
  'storage.cookies', 'storage.setCookie', 'storage.removeCookie', 'storage.domStorage', 'storage.extended',
  'storage.setItem', 'storage.removeItem'
] as const

/** Fire-and-forget methods (high frequency, no result). */
export const SEND_METHODS = ['layout.setPageBounds', 'layout.setPageVisible', 'app.setTheme'] as const

export type InvokeMethod = (typeof INVOKE_METHODS)[number]
export type SendMethod = (typeof SEND_METHODS)[number]
