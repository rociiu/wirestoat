/**
 * Wirestoat domain model. These types are shared by the main process, the
 * preload bridge and the renderer, so they must stay plain JSON-serialisable
 * data (no classes, Maps or functions).
 */

/** Ordered header list. Order and duplicates matter for HTTP, so no object map. */
export type Header = [name: string, value: string]

export interface Project {
  id: string
  name: string
  createdAt: number
  updatedAt: number
}

/** Counts shown in the project switcher. A site is a distinct captured host. */
export interface ProjectStats {
  requests: number
  sites: number
  findings: number
}

export interface BrowserSession {
  id: string
  projectId: string
  name: string
  /** Hex colour shown next to the session name. */
  color: string
  /** Ephemeral sessions use an in-memory partition and are wiped on quit. */
  ephemeral: boolean
  createdAt: number
}

export interface ScopeRule {
  id: string
  projectId: string
  /** Host pattern, e.g. `*.example.com`, `api.example.com`, `example.com:8443`. */
  pattern: string
  kind: 'include' | 'exclude'
  enabled: boolean
}

export interface BrowserAuthPrompt {
  id: string
  tabId: string
  url: string
  host: string
  realm: string
  scheme: string
  isProxy: boolean
  /** Top-level page/popup origin requesting auth (for spoofing / cross-origin subresource awareness). */
  pageOrigin?: string
  /** True when triggered from an OAuth/SSO popup window. */
  isPopup?: boolean
  /** True when an HTTP auth challenge originated from a different origin than the top-level page. */
  crossOrigin?: boolean
}

export interface BrowserNotice {
  message: string
  tone?: 'info' | 'success' | 'warning' | 'error'
}

export interface BrowserTab {
  id: string
  sessionId: string
  url: string
  title: string
  favicon: string | null
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  /** True when the committed URL is https (and no certificate error was seen). */
  secure: boolean
  /** Human readable reason when the page failed to load. */
  error: string | null
  /** Present when the active page hit a TLS certificate error (allows per-host bypass). */
  certError?: { host: string; url: string; error: string } | null
  /** Capture/interception failures must remain visible while the page still browses. */
  captureError?: string | null
}

export type ResourceType =
  | 'Document'
  | 'Stylesheet'
  | 'Image'
  | 'Media'
  | 'Font'
  | 'Script'
  | 'TextTrack'
  | 'XHR'
  | 'Fetch'
  | 'Prefetch'
  | 'EventSource'
  | 'WebSocket'
  | 'Manifest'
  | 'SignedExchange'
  | 'Ping'
  | 'CSPViolationReport'
  | 'Preflight'
  | 'Other'

export interface StackFrame {
  functionName: string
  url: string
  lineNumber: number
  columnNumber: number
  /** Set on frames that come from an async parent stack (e.g. "Promise.then"). */
  asyncDescription?: string
}

/**
 * The user interaction that (probably) triggered a request. Populated by the
 * interaction tracker in the main process; absent when nothing correlates.
 */
export interface DomContext {
  eventType: string
  selector: string
  tag: string
  text?: string
  /** ms between the interaction and the request being issued. */
  deltaMs: number
  /** Per-tab sequence number of the interaction; requests with the same id belong to one browser action. */
  interactionId?: number
}

export interface RequestInitiator {
  /** CDP initiator type: parser | script | preload | SignedExchange | preflight | other */
  type: string
  url?: string
  lineNumber?: number
  columnNumber?: number
  stack?: StackFrame[]
  /** Internal id of the request that caused this one (redirect / preflight). */
  requestId?: string
  dom?: DomContext
}

export interface ResourceTiming {
  /** Wall clock ms epoch at which the request started. */
  startTime: number
  dnsMs: number
  connectMs: number
  sslMs: number
  sendMs: number
  /** Time to first byte after the request was sent. */
  waitMs: number
  receiveMs: number
  totalMs: number
}

export interface NetworkResponse {
  status: number
  statusText: string
  protocol: string
  headers: Header[]
  mimeType: string
  remoteAddress?: string
  fromCache: boolean
  /** Bytes received on the wire (encoded); undefined until the load finishes. */
  size?: number
  /** Decoded body length in bytes, when known. */
  bodySize?: number
  timing?: ResourceTiming
}

export interface NetworkRequest {
  /** Stable internal id. Never reused, even across redirects. */
  id: string
  /** Chromium's request id (unique per tab, reused across redirect hops). */
  cdpId: string
  tabId: string
  sessionId: string
  method: string
  url: string
  scheme: string
  host: string
  path: string
  query: string
  headers: Header[]
  /** Request body (text) when small enough to be captured inline. */
  postData?: string
  /** Legacy/partial captures must not be replayed as complete requests. */
  postDataTruncated?: boolean
  hasPostData: boolean
  resourceType: ResourceType
  initiator: RequestInitiator
  /** ms epoch */
  timestamp: number
  /** Total duration in ms, set when finished. */
  duration?: number
  finished: boolean
  failed?: string
  response?: NetworkResponse
  /** Id of the previous hop when this request is the target of a redirect. */
  redirectedFrom?: string
  inScope: boolean
  /** Where this request originated (default: browser). */
  source?: 'browser' | 'proxy' | 'import'
  /** Optional user highlight color tag on Traffic rows. */
  tagColor?: RequestColorTag
  /** Optional inline analyst note attached to this request. */
  note?: string
}

export type RequestColorTag = 'red' | 'orange' | 'yellow' | 'green' | 'blue' | 'purple'

export interface LocalProxyConfig {
  enabled: boolean
  host: string
  port: number
  mitmTls: boolean
  /** Optional identity id to attribute proxy-captured traffic to (defaults to project's default session). */
  sessionId?: string
}

export interface LocalProxyState extends LocalProxyConfig {
  running: boolean
  caPath?: string
  error?: string | null
}

/** Explicit connection destination decoupled from the HTTP Host header. */
export interface RequestTarget {
  protocol: 'http:' | 'https:'
  host: string
  port?: number
}

/** Per-request transport behavior for Repeater / Automate / Replay As. */
export interface TransportOptions {
  followRedirects?: boolean
  maxRedirects?: number
  ignoreTlsErrors?: boolean
  http2?: boolean
  timeoutMs?: number
  /** Send over a raw TCP/TLS HTTP/1.1 socket preserving exact path, header casing/order, and hop-by-hop headers. */
  rawWire?: boolean
  /** Optional Automate sequence id to run before every send (e.g. to refresh CSRF tokens/nonces). */
  preRequestSequenceId?: string
  /** Optional Automate sequence id to run automatically if the response is HTTP 401, then retry once. */
  refreshSequenceId?: string
}

export interface RedirectHop {
  url: string
  status: number
  location?: string
  durationMs: number
}

/** Per-project network & proxy settings. */
export interface NetworkSettings {
  upstreamProxy: string
  proxyBypass: string
  ignoreTlsErrors: boolean
  defaultHttp2: boolean
  defaultFollowRedirects: boolean
  /** Disk-backed SQLite response body cache cap per project in MB (0 = memory-only). */
  bodyCacheMaxMb: number
  /** Optional custom User-Agent override applied to embedded browser sessions and default HTTP client requests. */
  userAgent?: string
  /** Optional mTLS client certificate PEM file path. */
  clientCertPath?: string
  /** Optional mTLS client private key PEM file path. */
  clientKeyPath?: string
  /** Optional mTLS PKCS#12 (.p12 / .pfx) bundle file path (alternative to PEM cert + key). */
  clientPfxPath?: string
  /** Optional passphrase for an encrypted mTLS private key or PKCS#12 bundle. */
  clientCertPassphrase?: string
}

export interface ReplayRequestSnapshot {
  method: string
  url: string
  /** Optional un-normalized request-target path+query (e.g. `/api/../admin`) preserved in Raw wire mode. */
  rawPath?: string
  headers: Header[]
  /** Text body (UTF-8). */
  body: string
  /** Optional raw binary request body (base64), used when exact non-UTF8 bytes must be preserved. */
  bodyBase64?: string
  /** Optional explicit TCP/TLS destination decoupled from the Host header (for Host-header / vhost testing). */
  target?: RequestTarget
  /** Optional per-request transport overrides (redirects, TLS, HTTP/2, raw wire, macros, timeout). */
  options?: TransportOptions
}

export interface ReplayResponseSnapshot {
  status: number
  statusText: string
  httpVersion: string
  headers: Header[]
  /** Body decoded as UTF-8 text (truncated to the response cap). */
  body: string
  /** Original decoded bytes for binary responses, up to the preview cap. */
  bodyBase64?: string
  /** SHA-256 of the complete decoded body, absent when reading was interrupted. */
  bodyHash?: string
  /** True if the body was cut at the storage limit. */
  truncated: boolean
  /** Decoded size of the full body in bytes. */
  size: number
  mimeType: string
  /** Redirect hops followed when followRedirects is enabled. */
  redirects?: RedirectHop[]
}

/** Set on attempts sent by Replay As: whose credentials were used. */
export interface AttemptIdentity {
  /** null = sent with every credential removed. */
  sessionId: string | null
  name: string
  color: string
  /** Groups the attempts of one Replay As run. */
  runId: string
  /** Credential names that were used (never values). */
  cookies: string[]
  headers: string[]
}

export interface ReplayAttempt {
  id: string
  replayId: string
  /** 1-based, per ReplayRequest. */
  number: number
  request: ReplayRequestSnapshot
  response?: ReplayResponseSnapshot
  error?: string
  sentAt: number
  durationMs: number
  identity?: AttemptIdentity
  /** Human-readable summary of match/modify rules applied when this attempt was sent. */
  appliedRules?: string[]
}

/** What Wirestoat would send for an identity on a URL (names only, for the Replay As picker). */
export interface IdentityAuthPreview {
  sessionId: string
  cookies: string[]
  headers: string[]
  /** When the auth headers were last seen in this identity's traffic. */
  headersSeenAt?: number
}

// ---- Intruder -------------------------------------------------------------

/** What the UI hands the main process to launch a run. Markers live in `rawTemplate`. */
export interface IntruderConfig {
  /** Raw request with one or more `§…§` marked spans (see shared/intruder). */
  rawTemplate: string
  /** Origin used to resolve the request path and to scope-check the run. */
  baseUrl: string
  /** How payloads map onto positions. */
  mode: import('./intruder').AttackMode
  /** Payload lists: index 0 for sniper, one per position for pitchfork / cluster bomb. */
  lists: string[][]
  /** URL-encode each payload before splicing it in. */
  encode: boolean
  /** Pause between requests, in ms (politeness / rate limiting). */
  delayMs: number
  /** Number of concurrent workers (1–20; default 1). */
  concurrency?: number
  /** When true, fire synchronized concurrent waves (`Promise.all`) for concurrency/race-condition checks. */
  parallelBurst?: boolean
  /** Optional per-position transform chains applied before insertion. */
  processors?: import('./intruder').PayloadProcessor[][]
  /** Optional response grep-match rules evaluated on every result. */
  grepMatch?: import('./intruder').GrepMatchRule[]
  /** Optional response grep-extract regex rules evaluated on every result. */
  grepExtract?: import('./intruder').GrepExtractRule[]
  /** Optional Automate sequence id run before each request to refresh CSRF/nonce variables. */
  preRequestSequenceId?: string
}

/** One sent request in a run. Results are streamed to the UI, then persisted with the run. */
export interface IntruderResult {
  id: string
  /** 0-based index into the job sequence. */
  index: number
  /** Display label of the payload(s) used. */
  payload: string
  /** The value spliced into each marked position. */
  payloads: string[]
  request: ReplayRequestSnapshot
  response?: ReplayResponseSnapshot
  error?: string
  sentAt: number
  durationMs: number
  /** Grep match results keyed by rule id. */
  grepMatches?: Record<string, boolean>
  /** Grep extracted values keyed by rule id. */
  grepExtracts?: Record<string, string>
}

/** A completed (or stopped) run, persisted per project so results survive a restart. */
export interface IntruderRun {
  id: string
  projectId: string
  replayId: string | null
  name: string
  config: IntruderConfig
  results: IntruderResult[]
  status: 'complete' | 'stopped'
  createdAt: number
}

/** Lightweight run metadata for the history list (no results payload). */
export interface IntruderRunSummary {
  id: string
  name: string
  mode: import('./intruder').AttackMode
  status: 'complete' | 'stopped'
  count: number
  createdAt: number
}

/** A streamed update for a run: a batch of new results, and/or the terminal frame. */
export interface IntruderProgress {
  runId: string
  total: number
  results?: IntruderResult[]
  done?: boolean
  /** True when the run ended because it was stopped rather than finishing. */
  stopped?: boolean
  error?: string
}

// ---- Sequences (request chains / login macros) ----------------------------

/** Capture a value from a step's response into a variable later steps can use via `{{name}}`. */
export interface Extraction {
  /** Variable name this sets. */
  name: string
  source: 'header' | 'cookie' | 'json' | 'regex' | 'status'
  /** Header name, cookie name, JSON dot path, or regex (first capture group). Unused for `status`. */
  expr: string
}

export interface SequenceStep {
  id: string
  name: string
  request: ReplayRequestSnapshot
  extractions: Extraction[]
}

export interface SequenceOptions {
  /** Maintain a per-run cookie jar across steps (default true). */
  cookieJar?: boolean
  /** Follow HTTP 3xx redirects during each step (default false). */
  followRedirects?: boolean
}

/** An ordered chain of requests, run in sequence, passing extracted values forward. */
export interface Sequence {
  id: string
  projectId: string
  name: string
  steps: SequenceStep[]
  options?: SequenceOptions
  createdAt: number
  updatedAt: number
}

/** A persisted execution record for a sequence. */
export interface SequenceRunRecord {
  id: string
  sequenceId: string
  projectId: string
  sequenceName: string
  status: 'complete' | 'stopped' | 'error'
  results: SequenceStepResult[]
  vars: Record<string, string>
  createdAt: number
}

/** A standalone WebSocket client session created from the WebSockets workspace. */
export interface WsClientConnection {
  id: string
  url: string
  status: 'connecting' | 'open' | 'closed' | 'error'
  error?: string
  createdAt: number
}

/** Streamed event from the standalone WebSocket client manager. */
export interface WsClientEvent {
  connectionId: string
  connection?: WsClientConnection
  frame?: WsFrame
}

export interface SequenceStepResult {
  stepId: string
  request: ReplayRequestSnapshot
  response?: ReplayResponseSnapshot
  error?: string
  /** Variables this step set (name → value). */
  extracted: Record<string, string>
  durationMs: number
}

/** A streamed update for a sequence run: one completed step, and/or the terminal frame. */
export interface SequenceRunProgress {
  runId: string
  total: number
  stepIndex: number
  result?: SequenceStepResult
  /** All variables accumulated so far. */
  vars?: Record<string, string>
  done?: boolean
  stopped?: boolean
  error?: string
}

export interface ReplayRequest {
  id: string
  projectId: string
  name: string
  /** NetworkRequest id this replay originated from, if any. */
  sourceRequestId?: string
  request: ReplayRequestSnapshot
  createdAt: number
  updatedAt: number
}

// ---- WebSocket ------------------------------------------------------------

export interface WsFrame {
  /** Internal id of the WebSocket NetworkRequest. */
  requestId: string
  /** Per-connection sequence number. */
  seq: number
  direction: 'sent' | 'received'
  /** 1 text, 2 binary (payload is base64), others are control frames. */
  opcode: number
  data: string
  /** Payload length in bytes before truncation. */
  size: number
  truncated: boolean
  /** ms epoch */
  timestamp: number
}

// ---- Notebook ---------------------------------------------------------------

export const FINDING_STATUSES = ['Investigating', 'Confirmed', 'False Positive', 'Informational', 'Resolved'] as const
export type FindingStatus = (typeof FINDING_STATUSES)[number]

export const FINDING_SEVERITIES = ['Critical', 'High', 'Medium', 'Low', 'Informational'] as const
export type FindingSeverity = (typeof FINDING_SEVERITIES)[number]

/**
 * A piece of evidence. `summary` is stored with it so the finding stays readable
 * after the underlying request or attempt is gone.
 */
export interface EvidenceSnapshot {
  savedAt: number
  request?: NetworkRequest
  requestBody?: string
  responseBody?: BodyResult
  attempts?: ReplayAttempt[]
  frame?: WsFrame
  details?: string
  /** Missing or partial data is explicitly retained as part of the evidence. */
  unavailable: string[]
}

export type Evidence = { id: string; addedAt: number; summary: string; snapshot?: EvidenceSnapshot } & (
  | { kind: 'request'; requestId: string; url: string }
  | { kind: 'attempt'; replayId: string; attemptId: string }
  | { kind: 'identityRun'; replayId: string; runId: string }
  | { kind: 'authz'; entryId: string }
  | { kind: 'endpoint'; endpointKey: string }
  | { kind: 'wsFrame'; requestId: string; seq: number }
  | { kind: 'screenshot'; dataUrl: string; url: string }
  | { kind: 'observation'; observationKey: string }
  | { kind: 'session'; sessionId: string }
)

/** Evidence as supplied by the UI; id and time are assigned when saved. */
export type EvidenceInput = Evidence extends infer E ? (E extends Evidence ? Omit<E, 'id' | 'addedAt'> : never) : never

/**
 * A note links the same investigation objects a Finding can, plus Findings themselves. Links carry a
 * stored summary so a note stays readable after the object it points to is gone.
 */
export type NoteLink = ({ id: string; addedAt: number; summary: string }) &
  (
    | { kind: 'request'; requestId: string; url: string }
    | { kind: 'attempt'; replayId: string; attemptId: string }
    | { kind: 'identityRun'; replayId: string; runId: string }
    | { kind: 'endpoint'; endpointKey: string }
    | { kind: 'wsFrame'; requestId: string; seq: number }
    | { kind: 'observation'; observationKey: string }
    | { kind: 'finding'; findingId: string }
    | { kind: 'site'; host: string }
    | { kind: 'session'; sessionId: string }
  )

/** A note link as supplied by the UI; id and time are assigned when saved. */
export type NoteLinkInput = NoteLink extends infer L ? (L extends NoteLink ? Omit<L, 'id' | 'addedAt'> : never) : never

export interface Note {
  id: string
  projectId: string
  title: string
  /** Free-form body text. */
  body: string
  links: NoteLink[]
  createdAt: number
  updatedAt: number
}

export interface Finding {
  id: string
  projectId: string
  title: string
  status: FindingStatus
  severity?: FindingSeverity
  cvssScore?: number
  cvssVector?: string
  cwe?: string
  asset?: string
  steps?: string
  impact?: string
  remediation?: string
  notes: string
  tags: string[]
  evidence: Evidence[]
  createdAt: number
  updatedAt: number
}

// ---- Storage inspector ----------------------------------------------------

export interface CookieInfo {
  name: string
  value: string
  domain: string
  path: string
  secure: boolean
  httpOnly: boolean
  sameSite: string
  /** ms epoch, undefined for session cookies. */
  expires?: number
}

export interface StorageItem {
  key: string
  value: string
}

export interface DomStorageSnapshot {
  origin: string
  local: StorageItem[]
  session: StorageItem[]
}

export interface IndexedDbSummary {
  name: string
  version: number
  stores: Array<{ name: string; count: number; sample: string[] }>
}

export interface CacheBucketSummary {
  name: string
  urls: string[]
}

export interface ServiceWorkerSummary {
  scope: string
  scriptURL: string
  state: string
}

export interface ExtendedStorageSnapshot {
  origin: string
  indexedDb: IndexedDbSummary[]
  caches: CacheBucketSummary[]
  serviceWorkers: ServiceWorkerSummary[]
}

export type DomEventKind = 'postMessage-listener' | 'postMessage-event' | 'dom-sink'

export interface DomMonitorEvent {
  id: string
  tabId: string
  kind: DomEventKind
  timestamp: number
  /** Listener location, message origin, or sink name (e.g. `Element.innerHTML`). */
  subject: string
  /** Detailed preview (message data, handler snippet, or matched source/value). */
  detail: string
  /** Origin check hint for postMessage listeners, or matched taint source (e.g. `location.search`). */
  flag?: string
  /** Optional stack trace excerpt. */
  stack?: string
}

export interface DomMonitorState {
  tabId: string
  enabled: boolean
  events: DomMonitorEvent[]
}

/** A request/response body or header match from deep traffic search. */
export interface BodyMatch {
  requestId: string
  snippet: string
  where?: 'request' | 'response' | 'header'
}

export interface BodyResult {
  body: string
  base64Encoded: boolean
  /** Decoded length in bytes. */
  size: number
  truncated: boolean
}

// ---- App state ------------------------------------------------------------

export interface AppSnapshot {
  browserDetached: boolean
  projects: Project[]
  project: Project
  sessions: BrowserSession[]
  scope: ScopeRule[]
  tabs: BrowserTab[]
  activeTabId: string | null
  requests: NetworkRequest[]
  replays: ReplayRequest[]
  findings: Finding[]
  notes: Note[]
  /** Persisted site triage (host → known/ignored). Hosts absent are `new`. */
  siteStatus: import('./sites').SiteStatusMap
}

export const MAX_STORED_BODY_BYTES = 256 * 1024
export const LARGE_BODY_BYTES = 1024 * 1024
