import {
  FINDING_SEVERITIES,
  FINDING_STATUSES,
  type BrowserSession,
  type Evidence,
  type Finding,
  type FindingSeverity,
  type FindingStatus,
  type Header,
  type IntruderRun,
  type NetworkRequest,
  type NetworkSettings,
  type Note,
  type NoteLink,
  type ReplayAttempt,
  type ReplayRequest,
  type ReplayRequestSnapshot,
  type RequestTarget,
  type ScopeRule,
  type Sequence,
  type SequenceRunRecord,
  type TransportOptions,
  type WsFrame
} from './types'
import { sanitizeEnv, type EnvVar } from './env'
import { sanitizeRules, type Rule } from './rules'
import { sanitizeSiteStatus, type SiteStatusMap } from './sites'
import { sanitizeIdentityConfig, type IdentityConfig } from './identity'
import { sanitizeAuthzConfig, type AuthzConfig, type AuthzEntry } from './authz'
import { sanitizeOastConfig, type OastCallback, type OastConfig, type OastPayloadRecord } from './oast'
import { sanitizeInterceptFilter, type InterceptFilter } from './intercept'
import { sanitizeNetworkSettings } from './importExport'
import { sanitizeSteps } from './sequence'

/** Bump when the on-disk shape changes incompatibly. */
export const EXPORT_VERSION = 2

/** A whole project serialized to a portable document. Captured auth headers and OAST auth secrets are deliberately excluded. */
export interface ProjectExport {
  version: number
  exportedAt: number
  name: string
  sessions: BrowserSession[]
  scope: ScopeRule[]
  requests: NetworkRequest[]
  replays: ReplayRequest[]
  attempts: ReplayAttempt[]
  findings: Finding[]
  notes: Note[]
  env: EnvVar[]
  rules: Rule[]
  siteStatus: SiteStatusMap
  intruderRuns: IntruderRun[]
  sequences: Sequence[]
  sequenceRuns?: SequenceRunRecord[]
  wsFrames?: WsFrame[]
  authzEntries?: AuthzEntry[]
  oastData?: { payloads: OastPayloadRecord[]; callbacks: OastCallback[] }
  networkSettings?: NetworkSettings
  identityConfig?: IdentityConfig
  authzConfig?: AuthzConfig
  oastConfig?: OastConfig
  interceptFilter?: InterceptFilter
}

function arr<T>(v: unknown): T[] {
  return Array.isArray(v) ? (v as T[]) : []
}

function finiteNum(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback
}

function sanitizeHeaders(raw: unknown): Header[] {
  if (!Array.isArray(raw)) return []
  const out: Header[] = []
  for (const h of raw) {
    if (Array.isArray(h) && h.length === 2 && typeof h[0] === 'string' && typeof h[1] === 'string') {
      out.push([h[0], h[1]])
    }
  }
  return out
}

function sanitizeReplayOptions(raw: unknown): TransportOptions | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const o = raw as Record<string, unknown>
  const out: TransportOptions = {}
  // Security: never import ignoreTlsErrors: true from an untrusted project export.
  if (typeof o.followRedirects === 'boolean') out.followRedirects = o.followRedirects
  if (typeof o.maxRedirects === 'number' && Number.isInteger(o.maxRedirects) && o.maxRedirects >= 0 && o.maxRedirects <= 20) {
    out.maxRedirects = o.maxRedirects
  }
  if (typeof o.http2 === 'boolean') out.http2 = o.http2
  if (typeof o.timeoutMs === 'number' && Number.isFinite(o.timeoutMs) && o.timeoutMs > 0) {
    out.timeoutMs = Math.min(300_000, Math.round(o.timeoutMs))
  }
  if (typeof o.rawWire === 'boolean') out.rawWire = o.rawWire
  if (typeof o.refreshSequenceId === 'string' && o.refreshSequenceId) out.refreshSequenceId = o.refreshSequenceId
  if (typeof o.preRequestSequenceId === 'string' && o.preRequestSequenceId) out.preRequestSequenceId = o.preRequestSequenceId
  return Object.keys(out).length ? out : undefined
}

function sanitizeRequestSnapshot(raw: unknown): ReplayRequestSnapshot | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (typeof r.method !== 'string' || typeof r.url !== 'string') return null
  const targetRaw = r.target && typeof r.target === 'object' ? (r.target as Record<string, unknown>) : null
  const target: RequestTarget | undefined =
    targetRaw &&
    (targetRaw.protocol === 'http:' || targetRaw.protocol === 'https:') &&
    typeof targetRaw.host === 'string' &&
    targetRaw.host.trim()
      ? {
          protocol: targetRaw.protocol,
          host: targetRaw.host.trim(),
          ...(typeof targetRaw.port === 'number' && Number.isInteger(targetRaw.port) && targetRaw.port >= 1 && targetRaw.port <= 65535
            ? { port: targetRaw.port }
            : {})
        }
      : undefined
  const options = sanitizeReplayOptions(r.options)
  return {
    method: r.method,
    url: r.url,
    headers: sanitizeHeaders(r.headers),
    body: typeof r.body === 'string' ? r.body : '',
    ...(typeof r.bodyBase64 === 'string' ? { bodyBase64: r.bodyBase64 } : {}),
    ...(typeof r.rawPath === 'string' ? { rawPath: r.rawPath } : {}),
    ...(target ? { target } : {}),
    ...(options ? { options } : {})
  }
}

const MAX_IMPORT_SCREENSHOT_CHARS = 4 * 1024 * 1024
const SAFE_SCREENSHOT_URL = /^data:image\/(jpeg|png);base64,[A-Za-z0-9+/=\s]+$/
const VALID_EVIDENCE_KINDS = new Set<Evidence['kind']>([
  'request',
  'attempt',
  'identityRun',
  'authz',
  'endpoint',
  'wsFrame',
  'screenshot',
  'observation',
  'session'
])
const VALID_NOTE_LINK_KINDS = new Set<NoteLink['kind']>([
  'request',
  'attempt',
  'identityRun',
  'endpoint',
  'wsFrame',
  'observation',
  'finding',
  'site',
  'session'
])
const VALID_FINDING_SEVERITIES = new Set<string>(FINDING_SEVERITIES)
const VALID_FINDING_STATUSES = new Set<string>(FINDING_STATUSES)
const VALID_RUN_STATUSES = new Set(['complete', 'stopped', 'error'])

function sanitizeSessions(raw: unknown): BrowserSession[] {
  const out: BrowserSession[] = []
  for (const item of arr<unknown>(raw)) {
    if (!item || typeof item !== 'object') continue
    const s = item as Record<string, unknown>
    out.push({
      id: typeof s.id === 'string' && s.id ? s.id : `session-${out.length}`,
      projectId: typeof s.projectId === 'string' ? s.projectId : '',
      name: typeof s.name === 'string' && s.name.trim() ? s.name.trim().slice(0, 80) : `Session ${out.length + 1}`,
      color: typeof s.color === 'string' && s.color.trim() ? s.color.trim().slice(0, 32) : '#5b9bd5',
      ephemeral: Boolean(s.ephemeral),
      createdAt: finiteNum(s.createdAt, Date.now())
    })
  }
  return out
}

function sanitizeScope(raw: unknown): ScopeRule[] {
  const out: ScopeRule[] = []
  for (const item of arr<unknown>(raw)) {
    if (!item || typeof item !== 'object') continue
    const r = item as Record<string, unknown>
    if (typeof r.pattern !== 'string' || !r.pattern.trim()) continue
    out.push({
      id: typeof r.id === 'string' && r.id ? r.id : `scope-${out.length}`,
      projectId: typeof r.projectId === 'string' ? r.projectId : '',
      pattern: r.pattern.trim().slice(0, 512),
      kind: r.kind === 'exclude' ? 'exclude' : 'include',
      enabled: r.enabled !== false
    })
  }
  return out
}

function sanitizeRequests(raw: unknown): NetworkRequest[] {
  const out: NetworkRequest[] = []
  for (const item of arr<unknown>(raw)) {
    if (!item || typeof item !== 'object') continue
    const r = item as Record<string, unknown>
    if (typeof r.url !== 'string' || typeof r.method !== 'string') continue
    out.push({
      ...(r as unknown as NetworkRequest),
      id: typeof r.id === 'string' && r.id ? r.id : `req-${out.length}`,
      cdpId: typeof r.cdpId === 'string' ? r.cdpId : `imp-${out.length}`,
      tabId: typeof r.tabId === 'string' ? r.tabId : 'import',
      sessionId: typeof r.sessionId === 'string' ? r.sessionId : '',
      method: r.method,
      url: r.url,
      scheme: typeof r.scheme === 'string' ? r.scheme : 'https',
      host: typeof r.host === 'string' ? r.host : '',
      path: typeof r.path === 'string' ? r.path : '/',
      query: typeof r.query === 'string' ? r.query : '',
      headers: sanitizeHeaders(r.headers),
      hasPostData: Boolean(r.hasPostData),
      resourceType: (typeof r.resourceType === 'string' ? r.resourceType : 'Other') as NetworkRequest['resourceType'],
      initiator: r.initiator && typeof r.initiator === 'object' ? (r.initiator as NetworkRequest['initiator']) : { type: 'other' },
      timestamp: finiteNum(r.timestamp, Date.now()),
      finished: r.finished !== false,
      inScope: Boolean(r.inScope)
    })
  }
  return out
}

function sanitizeReplays(raw: unknown): ReplayRequest[] {
  const out: ReplayRequest[] = []
  for (const item of arr<unknown>(raw)) {
    if (!item || typeof item !== 'object') continue
    const r = item as Record<string, unknown>
    const req = sanitizeRequestSnapshot(r.request)
    if (!req) continue
    out.push({
      id: typeof r.id === 'string' && r.id ? r.id : `replay-${out.length}`,
      projectId: typeof r.projectId === 'string' ? r.projectId : '',
      name: typeof r.name === 'string' && r.name.trim() ? r.name.trim().slice(0, 160) : 'Untitled request',
      ...(typeof r.sourceRequestId === 'string' && r.sourceRequestId ? { sourceRequestId: r.sourceRequestId } : {}),
      request: req,
      createdAt: finiteNum(r.createdAt, Date.now()),
      updatedAt: finiteNum(r.updatedAt, Date.now())
    })
  }
  return out
}

function sanitizeAttempts(raw: unknown): ReplayAttempt[] {
  const out: ReplayAttempt[] = []
  for (const item of arr<unknown>(raw)) {
    if (!item || typeof item !== 'object') continue
    const a = item as Record<string, unknown>
    if (typeof a.replayId !== 'string' || !a.replayId) continue
    const req = sanitizeRequestSnapshot(a.request)
    if (!req) continue
    out.push({
      ...(a as unknown as ReplayAttempt),
      id: typeof a.id === 'string' && a.id ? a.id : `attempt-${out.length}`,
      replayId: a.replayId,
      number: finiteNum(a.number, out.length + 1),
      request: req,
      sentAt: finiteNum(a.sentAt, Date.now()),
      durationMs: finiteNum(a.durationMs, 0)
    })
  }
  return out
}

function sanitizeNotes(raw: unknown): Note[] {
  const out: Note[] = []
  for (const item of arr<unknown>(raw)) {
    if (!item || typeof item !== 'object') continue
    const n = item as Record<string, unknown>
    const links = Array.isArray(n.links)
      ? n.links.filter((l): l is NoteLink => {
          if (!l || typeof l !== 'object') return false
          const lk = l as Partial<NoteLink>
          return typeof lk.kind === 'string' && VALID_NOTE_LINK_KINDS.has(lk.kind as NoteLink['kind']) && typeof lk.summary === 'string'
        })
      : []
    out.push({
      id: typeof n.id === 'string' && n.id ? n.id : `note-${out.length}`,
      projectId: typeof n.projectId === 'string' ? n.projectId : '',
      title: typeof n.title === 'string' && n.title.trim() ? n.title : 'Untitled note',
      body: typeof n.body === 'string' ? n.body : '',
      links,
      createdAt: finiteNum(n.createdAt, Date.now()),
      updatedAt: finiteNum(n.updatedAt, Date.now())
    })
  }
  return out
}

function sanitizeIntruderRuns(raw: unknown): IntruderRun[] {
  const out: IntruderRun[] = []
  for (const item of arr<unknown>(raw)) {
    if (!item || typeof item !== 'object') continue
    const r = item as Record<string, unknown>
    if (!r.config || typeof r.config !== 'object') continue
    const cfg = r.config as Record<string, unknown>
    out.push({
      id: typeof r.id === 'string' && r.id ? r.id : `irun-${out.length}`,
      projectId: typeof r.projectId === 'string' ? r.projectId : '',
      replayId: typeof r.replayId === 'string' && r.replayId ? r.replayId : null,
      name: typeof r.name === 'string' && r.name.trim() ? r.name : 'Intruder run',
      status: (typeof r.status === 'string' && VALID_RUN_STATUSES.has(r.status) ? r.status : 'complete') as IntruderRun['status'],
      config: {
        ...(cfg as unknown as IntruderRun['config']),
        rawTemplate: typeof cfg.rawTemplate === 'string' ? cfg.rawTemplate : '',
        baseUrl: typeof cfg.baseUrl === 'string' ? cfg.baseUrl : '',
        lists: Array.isArray(cfg.lists) ? (cfg.lists as string[][]) : [[]],
        encode: cfg.encode !== false,
        delayMs: Math.max(0, finiteNum(cfg.delayMs, 0))
      },
      results: Array.isArray(r.results) ? r.results.filter((x): x is IntruderRun['results'][number] => !!x && typeof x === 'object') : [],
      createdAt: finiteNum(r.createdAt, Date.now())
    })
  }
  return out
}

function sanitizeSequences(raw: unknown): Sequence[] {
  const out: Sequence[] = []
  for (const item of arr<unknown>(raw)) {
    if (!item || typeof item !== 'object') continue
    const s = item as Record<string, unknown>
    const steps = sanitizeSteps(s.steps).map((st) => ({
      ...st,
      request: {
        ...st.request,
        ...(st.request.options ? { options: sanitizeReplayOptions(st.request.options) } : {})
      }
    }))
    const optsRaw = s.options && typeof s.options === 'object' ? (s.options as Record<string, unknown>) : null
    out.push({
      id: typeof s.id === 'string' && s.id ? s.id : `seq-${out.length}`,
      projectId: typeof s.projectId === 'string' ? s.projectId : '',
      name: typeof s.name === 'string' && s.name.trim() ? s.name.trim().slice(0, 120) : 'Untitled sequence',
      steps,
      ...(optsRaw
        ? {
            options: {
              ...(typeof optsRaw.cookieJar === 'boolean' ? { cookieJar: optsRaw.cookieJar } : {}),
              ...(typeof optsRaw.followRedirects === 'boolean' ? { followRedirects: optsRaw.followRedirects } : {})
            }
          }
        : {}),
      createdAt: finiteNum(s.createdAt, Date.now()),
      updatedAt: finiteNum(s.updatedAt, Date.now())
    })
  }
  return out
}

function sanitizeSequenceRuns(raw: unknown): SequenceRunRecord[] {
  const out: SequenceRunRecord[] = []
  for (const item of arr<unknown>(raw)) {
    if (!item || typeof item !== 'object') continue
    const r = item as Record<string, unknown>
    if (typeof r.sequenceId !== 'string' || !r.sequenceId) continue
    const vars: Record<string, string> = {}
    if (r.vars && typeof r.vars === 'object' && !Array.isArray(r.vars)) {
      for (const [k, v] of Object.entries(r.vars as Record<string, unknown>)) {
        if (k !== '__proto__' && k !== 'constructor' && k !== 'prototype' && typeof v === 'string') vars[k] = v
      }
    }
    out.push({
      id: typeof r.id === 'string' && r.id ? r.id : `seqrun-${out.length}`,
      sequenceId: r.sequenceId,
      projectId: typeof r.projectId === 'string' ? r.projectId : '',
      sequenceName: typeof r.sequenceName === 'string' ? r.sequenceName : 'Sequence',
      status: (typeof r.status === 'string' && VALID_RUN_STATUSES.has(r.status) ? r.status : 'complete') as SequenceRunRecord['status'],
      results: Array.isArray(r.results) ? r.results.filter((x): x is SequenceRunRecord['results'][number] => !!x && typeof x === 'object') : [],
      vars,
      createdAt: finiteNum(r.createdAt, Date.now())
    })
  }
  return out
}

function sanitizeWsFrames(raw: unknown): WsFrame[] {
  const out: WsFrame[] = []
  for (const item of arr<unknown>(raw)) {
    if (!item || typeof item !== 'object') continue
    const f = item as Record<string, unknown>
    if (typeof f.requestId !== 'string' || !f.requestId) continue
    out.push({
      requestId: f.requestId,
      seq: finiteNum(f.seq, out.length + 1),
      direction: f.direction === 'sent' ? 'sent' : 'received',
      opcode: finiteNum(f.opcode, 1),
      data: typeof f.data === 'string' ? f.data : '',
      size: finiteNum(f.size, 0),
      truncated: Boolean(f.truncated),
      timestamp: finiteNum(f.timestamp, Date.now())
    })
  }
  return out
}

function sanitizeAuthzEntries(raw: unknown): AuthzEntry[] {
  const out: AuthzEntry[] = []
  for (const item of arr<unknown>(raw)) {
    if (!item || typeof item !== 'object') continue
    const e = item as Record<string, unknown>
    const baselineReq = sanitizeRequestSnapshot(e.baselineRequest)
    if (!baselineReq || typeof e.method !== 'string' || typeof e.url !== 'string') continue
    out.push({
      ...(e as unknown as AuthzEntry),
      id: typeof e.id === 'string' && e.id ? e.id : `authz-${out.length}`,
      timestamp: finiteNum(e.timestamp, Date.now()),
      sourceRequestId: typeof e.sourceRequestId === 'string' ? e.sourceRequestId : '',
      method: e.method,
      url: e.url,
      host: typeof e.host === 'string' ? e.host : '',
      path: typeof e.path === 'string' ? e.path : '/',
      baselineSessionId: typeof e.baselineSessionId === 'string' ? e.baselineSessionId : '',
      baselineSessionName: typeof e.baselineSessionName === 'string' ? e.baselineSessionName : '',
      baselineStatus: finiteNum(e.baselineStatus, 0),
      baselineSize: finiteNum(e.baselineSize, 0),
      baselineRequest: baselineReq,
      cells: Array.isArray(e.cells) ? e.cells.filter((c): c is AuthzEntry['cells'][number] => !!c && typeof c === 'object') : []
    })
  }
  return out
}

function sanitizeFindings(raw: unknown): Finding[] {
  const out: Finding[] = []
  for (const item of arr<unknown>(raw)) {
    if (!item || typeof item !== 'object') continue
    const f = item as Partial<Finding> & Record<string, unknown>
    const severity = typeof f.severity === 'string' && VALID_FINDING_SEVERITIES.has(f.severity) ? (f.severity as FindingSeverity) : undefined
    const status = typeof f.status === 'string' && VALID_FINDING_STATUSES.has(f.status) ? (f.status as FindingStatus) : 'Investigating'
    const cvssScore = typeof f.cvssScore === 'number' && Number.isFinite(f.cvssScore) && f.cvssScore >= 0 && f.cvssScore <= 10 ? f.cvssScore : undefined
    const evidence = Array.isArray(f.evidence)
      ? f.evidence.filter((e): e is Evidence => {
          if (!e || typeof e !== 'object') return false
          const ev = e as Partial<Evidence> & Record<string, unknown>
          if (typeof ev.kind !== 'string' || !VALID_EVIDENCE_KINDS.has(ev.kind as Evidence['kind'])) return false
          if (ev.kind === 'screenshot') {
            return (
              typeof ev.dataUrl === 'string' &&
              ev.dataUrl.length <= MAX_IMPORT_SCREENSHOT_CHARS &&
              SAFE_SCREENSHOT_URL.test(ev.dataUrl)
            )
          }
          return true
        })
      : []
    out.push({
      id: typeof f.id === 'string' && f.id ? f.id : `finding-${out.length}`,
      projectId: typeof f.projectId === 'string' ? f.projectId : '',
      title: typeof f.title === 'string' && f.title.trim() ? f.title : 'Untitled finding',
      status,
      ...(severity ? { severity } : {}),
      ...(cvssScore !== undefined ? { cvssScore } : {}),
      ...(typeof f.cvssVector === 'string' ? { cvssVector: f.cvssVector } : {}),
      ...(typeof f.cwe === 'string' ? { cwe: f.cwe } : {}),
      ...(typeof f.asset === 'string' ? { asset: f.asset } : {}),
      ...(typeof f.steps === 'string' ? { steps: f.steps } : {}),
      ...(typeof f.impact === 'string' ? { impact: f.impact } : {}),
      ...(typeof f.remediation === 'string' ? { remediation: f.remediation } : {}),
      notes: typeof f.notes === 'string' ? f.notes : '',
      tags: Array.isArray(f.tags) ? f.tags.filter((t): t is string => typeof t === 'string') : [],
      evidence,
      createdAt: finiteNum(f.createdAt, Date.now()),
      updatedAt: finiteNum(f.updatedAt, Date.now())
    })
  }
  return out
}

/**
 * Validate a parsed file into a ProjectExport, or return null if it is not one we can import.
 * Unknown fields are ignored; arrays default to empty, so a partial export still imports.
 * Security-sensitive transport & active-polling settings are always cleared/disabled on import.
 */
export function sanitizeExport(v: unknown): ProjectExport | null {
  if (!v || typeof v !== 'object') return null
  const d = v as Record<string, unknown>
  if (typeof d.version !== 'number' || !Number.isInteger(d.version) || d.version < 1 || d.version > EXPORT_VERSION) return null
  const oastRaw = d.oastData && typeof d.oastData === 'object' ? (d.oastData as Record<string, unknown>) : null
  return {
    version: d.version,
    exportedAt: finiteNum(d.exportedAt, Date.now()),
    name: typeof d.name === 'string' && d.name.trim() ? d.name : 'Imported project',
    sessions: sanitizeSessions(d.sessions),
    scope: sanitizeScope(d.scope),
    requests: sanitizeRequests(d.requests),
    replays: sanitizeReplays(d.replays),
    attempts: sanitizeAttempts(d.attempts),
    findings: sanitizeFindings(d.findings),
    notes: sanitizeNotes(d.notes),
    env: sanitizeEnv(d.env),
    rules: sanitizeRules(d.rules).map((r) => ({ ...r, enabled: false, live: false })),
    siteStatus: sanitizeSiteStatus(d.siteStatus),
    intruderRuns: sanitizeIntruderRuns(d.intruderRuns),
    sequences: sanitizeSequences(d.sequences),
    ...(Array.isArray(d.sequenceRuns) ? { sequenceRuns: sanitizeSequenceRuns(d.sequenceRuns) } : {}),
    ...(Array.isArray(d.wsFrames) ? { wsFrames: sanitizeWsFrames(d.wsFrames) } : {}),
    ...(Array.isArray(d.authzEntries) ? { authzEntries: sanitizeAuthzEntries(d.authzEntries) } : {}),
    ...(oastRaw
      ? {
          oastData: {
            payloads: arr<unknown>(oastRaw.payloads)
              .filter((p): p is OastPayloadRecord => !!p && typeof p === 'object' && typeof (p as OastPayloadRecord).id === 'string' && typeof (p as OastPayloadRecord).payload === 'string')
              .slice(0, 200),
            callbacks: arr<unknown>(oastRaw.callbacks)
              .filter((c): c is OastCallback => !!c && typeof c === 'object' && typeof (c as OastCallback).id === 'string')
              .slice(0, 500)
          }
        }
      : {}),
    ...(d.networkSettings && typeof d.networkSettings === 'object'
      ? {
          networkSettings: {
            ...sanitizeNetworkSettings(d.networkSettings),
            upstreamProxy: '',
            ignoreTlsErrors: false,
            clientCertPath: '',
            clientKeyPath: '',
            clientPfxPath: '',
            clientCertPassphrase: ''
          }
        }
      : {}),
    ...(d.identityConfig && typeof d.identityConfig === 'object' ? { identityConfig: sanitizeIdentityConfig(d.identityConfig) } : {}),
    ...(d.authzConfig && typeof d.authzConfig === 'object' ? { authzConfig: { ...sanitizeAuthzConfig(d.authzConfig), enabled: false } } : {}),
    ...(d.oastConfig && typeof d.oastConfig === 'object' ? { oastConfig: { ...sanitizeOastConfig(d.oastConfig), enabled: false, authHeader: '' } } : {}),
    ...(d.interceptFilter && typeof d.interceptFilter === 'object' ? { interceptFilter: sanitizeInterceptFilter(d.interceptFilter) } : {})
  }
}

/** Look up `id` in `map`, falling back to the original so a dangling reference stays stable. */
function mapId(map: Map<string, string>, id: string | undefined | null): string | undefined {
  if (id == null) return undefined
  return map.get(id) ?? id
}

function dedupById<T extends { id: string }>(items: T[]): T[] {
  const seen = new Set<string>()
  const out: T[] = []
  for (const item of items) {
    if (seen.has(item.id)) continue
    seen.add(item.id)
    out.push(item)
  }
  return out
}

function remapEvidence(e: Evidence, maps: Maps, newId: () => string): Evidence {
  const base = { ...e, id: newId() }
  switch (base.kind) {
    case 'request':
      return { ...base, requestId: mapId(maps.requests, base.requestId)! }
    case 'attempt':
      return { ...base, replayId: mapId(maps.replays, base.replayId)!, attemptId: mapId(maps.attempts, base.attemptId)! }
    case 'identityRun':
      return { ...base, replayId: mapId(maps.replays, base.replayId)!, runId: mapId(maps.identityRuns, base.runId)! }
    case 'authz':
      return { ...base, entryId: mapId(maps.authzEntries, base.entryId)! }
    case 'wsFrame':
      return { ...base, requestId: mapId(maps.requests, base.requestId)! }
    case 'session':
      return { ...base, sessionId: mapId(maps.sessions, base.sessionId)! }
    default:
      return base
  }
}

function remapNoteLink(l: NoteLink, maps: Maps, newId: () => string): NoteLink {
  const base = { ...l, id: newId() }
  switch (base.kind) {
    case 'request':
      return { ...base, requestId: mapId(maps.requests, base.requestId)! }
    case 'attempt':
      return { ...base, replayId: mapId(maps.replays, base.replayId)!, attemptId: mapId(maps.attempts, base.attemptId)! }
    case 'identityRun':
      return { ...base, replayId: mapId(maps.replays, base.replayId)!, runId: mapId(maps.identityRuns, base.runId)! }
    case 'wsFrame':
      return { ...base, requestId: mapId(maps.requests, base.requestId)! }
    case 'session':
      return { ...base, sessionId: mapId(maps.sessions, base.sessionId)! }
    case 'finding':
      return { ...base, findingId: mapId(maps.findings, base.findingId)! }
    default:
      return base
  }
}

interface Maps {
  project: string
  sessions: Map<string, string>
  requests: Map<string, string>
  replays: Map<string, string>
  attempts: Map<string, string>
  findings: Map<string, string>
  sequences: Map<string, string>
  sequenceSteps: Map<string, string>
  authzEntries: Map<string, string>
  identityRuns: Map<string, string>
}

/**
 * Regenerate every id in an export and rewrite all cross-references to match, so the document can be
 * imported as a brand-new project without colliding with existing rows (even the same export twice).
 * `newProjectId` is applied to `projectId` fields; `newId` mints all other ids.
 */
export function remapExport(doc: ProjectExport, newProjectId: string, newId: () => string): ProjectExport {
  // Deduplicate source IDs before building maps so duplicate IDs in untrusted exports never cause SQLite PK collisions.
  const sessions = dedupById(doc.sessions)
  const requests = dedupById(doc.requests)
  const replays = dedupById(doc.replays)
  const attempts = dedupById(doc.attempts)
  const findings = dedupById(doc.findings)
  const sequences = dedupById(doc.sequences)
  const authzEntries = doc.authzEntries ? dedupById(doc.authzEntries) : undefined

  const identityRuns = new Map<string, string>()
  for (const a of attempts) {
    if (a.identity?.runId && !identityRuns.has(a.identity.runId)) identityRuns.set(a.identity.runId, newId())
  }
  const sequenceSteps = new Map<string, string>()
  for (const seq of sequences) {
    for (const st of seq.steps) {
      if (st.id && !sequenceSteps.has(st.id)) sequenceSteps.set(st.id, newId())
    }
  }
  const maps: Maps = {
    project: newProjectId,
    sessions: new Map(sessions.map((s) => [s.id, newId()])),
    requests: new Map(requests.map((r) => [r.id, newId()])),
    replays: new Map(replays.map((r) => [r.id, newId()])),
    attempts: new Map(attempts.map((a) => [a.id, newId()])),
    findings: new Map(findings.map((f) => [f.id, newId()])),
    sequences: new Map(sequences.map((s) => [s.id, newId()])),
    sequenceSteps,
    authzEntries: new Map((authzEntries ?? []).map((e) => [e.id, newId()])),
    identityRuns
  }
  const pid = newProjectId
  const fallbackSessionId = sessions[0] ? maps.sessions.get(sessions[0].id) : undefined
  const mapSession = (sid: string | undefined): string => {
    if (!sid) return fallbackSessionId ?? ''
    return maps.sessions.get(sid) ?? fallbackSessionId ?? sid
  }

  return {
    ...doc,
    sessions: sessions.map((s) => ({ ...s, id: maps.sessions.get(s.id)!, projectId: pid })),
    scope: doc.scope.map((r) => ({ ...r, id: newId(), projectId: pid })),
    requests: requests.map((r) => ({
      ...r,
      id: maps.requests.get(r.id)!,
      sessionId: mapSession(r.sessionId),
      ...(r.redirectedFrom ? { redirectedFrom: mapId(maps.requests, r.redirectedFrom) } : {}),
      ...(r.initiator?.requestId ? { initiator: { ...r.initiator, requestId: mapId(maps.requests, r.initiator.requestId) } } : {})
    })),
    replays: replays.map((r) => {
      const opts = r.request.options
      const remappedOpts = opts
        ? (() => {
            const next: TransportOptions = { ...opts }
            delete next.ignoreTlsErrors
            if (next.refreshSequenceId) {
              const mapped = maps.sequences.get(next.refreshSequenceId)
              if (mapped) next.refreshSequenceId = mapped
              else delete next.refreshSequenceId
            }
            if (next.preRequestSequenceId) {
              const mapped = maps.sequences.get(next.preRequestSequenceId)
              if (mapped) next.preRequestSequenceId = mapped
              else delete next.preRequestSequenceId
            }
            return Object.keys(next).length ? next : undefined
          })()
        : undefined
      return {
        ...r,
        id: maps.replays.get(r.id)!,
        projectId: pid,
        sourceRequestId: r.sourceRequestId ? mapId(maps.requests, r.sourceRequestId) : undefined,
        request: opts ? { ...r.request, ...(remappedOpts ? { options: remappedOpts } : { options: undefined }) } : r.request
      }
    }),
    attempts: attempts
      .filter((a) => maps.replays.has(a.replayId))
      .map((a) => ({
        ...a,
        id: maps.attempts.get(a.id)!,
        replayId: maps.replays.get(a.replayId)!,
        ...(a.identity
          ? {
              identity: {
                ...a.identity,
                sessionId: a.identity.sessionId ? mapSession(a.identity.sessionId) : null,
                runId: mapId(maps.identityRuns, a.identity.runId) ?? a.identity.runId
              }
            }
          : {})
      })),
    findings: findings.map((f) => ({
      ...f,
      id: maps.findings.get(f.id)!,
      projectId: pid,
      evidence: f.evidence.map((e) => remapEvidence(e, maps, newId))
    })),
    notes: doc.notes.map((n) => ({ ...n, id: newId(), projectId: pid, links: n.links.map((l) => remapNoteLink(l, maps, newId)) })),
    intruderRuns: doc.intruderRuns.map((run) => {
      const preId = run.config.preRequestSequenceId
      const mappedPreId = preId ? maps.sequences.get(preId) : undefined
      const nextConfig = preId
        ? (() => {
            const c = { ...run.config }
            if (mappedPreId) c.preRequestSequenceId = mappedPreId
            else delete c.preRequestSequenceId
            return c
          })()
        : run.config
      return {
        ...run,
        id: newId(),
        projectId: pid,
        replayId: run.replayId ? mapId(maps.replays, run.replayId) ?? null : null,
        config: nextConfig
      }
    }),
    sequences: sequences.map((seq) => ({
      ...seq,
      id: maps.sequences.get(seq.id)!,
      projectId: pid,
      steps: seq.steps.map((st) => ({ ...st, id: (st.id && maps.sequenceSteps.get(st.id)) || newId() }))
    })),
    ...(doc.sequenceRuns
      ? {
          sequenceRuns: doc.sequenceRuns.map((run) => ({
            ...run,
            id: newId(),
            projectId: pid,
            sequenceId: mapId(maps.sequences, run.sequenceId)!,
            results: run.results.map((res) => ({
              ...res,
              stepId: mapId(maps.sequenceSteps, res.stepId) ?? res.stepId
            }))
          }))
        }
      : {}),
    ...(doc.wsFrames
      ? {
          wsFrames: doc.wsFrames.map((f) => ({
            ...f,
            requestId: mapId(maps.requests, f.requestId)!
          }))
        }
      : {}),
    ...(authzEntries
      ? {
          authzEntries: authzEntries.map((entry) => ({
            ...entry,
            id: maps.authzEntries.get(entry.id)!,
            sourceRequestId: mapId(maps.requests, entry.sourceRequestId)!,
            baselineSessionId: mapSession(entry.baselineSessionId),
            cells: entry.cells.map((c) => ({
              ...c,
              targetId: c.targetId ? mapSession(c.targetId) : null
            }))
          }))
        }
      : {}),
    ...(doc.oastData
      ? {
          oastData: (() => {
            const payloads = dedupById(doc.oastData.payloads)
            const payloadMap = new Map(payloads.map((p) => [p.id, newId()]))
            return {
              payloads: payloads.map((p) => ({ ...p, id: payloadMap.get(p.id)! })),
              callbacks: doc.oastData.callbacks.map((c) => ({
                ...c,
                id: newId(),
                ...(c.matchedPayloadId ? { matchedPayloadId: payloadMap.get(c.matchedPayloadId) ?? c.matchedPayloadId } : {})
              }))
            }
          })()
        }
      : {}),
    ...(doc.identityConfig
      ? {
          identityConfig: {
            ...doc.identityConfig,
            crossOriginMaps: doc.identityConfig.crossOriginMaps.map((m) => ({ ...m, id: newId() })),
            bodyQueryRules: doc.identityConfig.bodyQueryRules.map((r) => ({
              ...r,
              id: newId(),
              values: Object.fromEntries(Object.entries(r.values).map(([sid, val]) => [mapId(maps.sessions, sid) ?? sid, val]))
            }))
          }
        }
      : {}),
    ...(doc.authzConfig
      ? {
          authzConfig: {
            ...doc.authzConfig,
            enabled: false,
            baselineSessionId: doc.authzConfig.baselineSessionId ? (mapId(maps.sessions, doc.authzConfig.baselineSessionId) ?? null) : null,
            testTargets: (doc.authzConfig.testTargets ?? []).map((sid) => (sid ? (mapId(maps.sessions, sid) ?? null) : null))
          }
        }
      : {})
  }
}
