import {
  FINDING_SEVERITIES,
  FINDING_STATUSES,
  type BrowserSession,
  type Evidence,
  type Finding,
  type FindingSeverity,
  type FindingStatus,
  type IntruderRun,
  type NetworkRequest,
  type NetworkSettings,
  type Note,
  type NoteLink,
  type ReplayAttempt,
  type ReplayRequest,
  type ScopeRule,
  type Sequence,
  type SequenceRunRecord,
  type WsFrame
} from './types'
import { sanitizeEnv, type EnvVar } from './env'
import { sanitizeRules, type Rule } from './rules'
import { sanitizeSiteStatus, type SiteStatusMap } from './sites'
import { sanitizeIdentityConfig, type IdentityConfig } from './identity'
import { sanitizeAuthzConfig, type AuthzConfig, type AuthzEntry } from './authz'
import { sanitizeOastConfig, type OastCallback, type OastConfig, type OastPayloadRecord } from './oast'
import { sanitizeNetworkSettings } from './importExport'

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
}

function arr<T>(v: unknown): T[] {
  return Array.isArray(v) ? (v as T[]) : []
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
const VALID_FINDING_SEVERITIES = new Set<string>(FINDING_SEVERITIES)
const VALID_FINDING_STATUSES = new Set<string>(FINDING_STATUSES)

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
      createdAt: typeof f.createdAt === 'number' && Number.isFinite(f.createdAt) ? f.createdAt : Date.now(),
      updatedAt: typeof f.updatedAt === 'number' && Number.isFinite(f.updatedAt) ? f.updatedAt : Date.now()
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
  if (typeof d.version !== 'number' || d.version > EXPORT_VERSION) return null
  const oastRaw = d.oastData && typeof d.oastData === 'object' ? (d.oastData as Record<string, unknown>) : null
  return {
    version: d.version,
    exportedAt: typeof d.exportedAt === 'number' ? d.exportedAt : Date.now(),
    name: typeof d.name === 'string' && d.name.trim() ? d.name : 'Imported project',
    sessions: arr<BrowserSession>(d.sessions),
    scope: arr<ScopeRule>(d.scope),
    requests: arr<NetworkRequest>(d.requests),
    replays: arr<ReplayRequest>(d.replays),
    attempts: arr<ReplayAttempt>(d.attempts),
    findings: sanitizeFindings(d.findings),
    notes: arr<Note>(d.notes),
    env: sanitizeEnv(d.env),
    rules: sanitizeRules(d.rules).map((r) => ({ ...r, enabled: false, live: false })),
    siteStatus: sanitizeSiteStatus(d.siteStatus),
    intruderRuns: arr<IntruderRun>(d.intruderRuns),
    sequences: arr<Sequence>(d.sequences),
    ...(Array.isArray(d.sequenceRuns) ? { sequenceRuns: d.sequenceRuns as SequenceRunRecord[] } : {}),
    ...(Array.isArray(d.wsFrames) ? { wsFrames: d.wsFrames as WsFrame[] } : {}),
    ...(Array.isArray(d.authzEntries) ? { authzEntries: d.authzEntries as AuthzEntry[] } : {}),
    ...(oastRaw
      ? {
          oastData: {
            payloads: arr<OastPayloadRecord>(oastRaw.payloads).slice(0, 200),
            callbacks: arr<OastCallback>(oastRaw.callbacks).slice(0, 500)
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
    ...(d.oastConfig && typeof d.oastConfig === 'object' ? { oastConfig: { ...sanitizeOastConfig(d.oastConfig), enabled: false, authHeader: '' } } : {})
  }
}

/** Look up `id` in `map`, falling back to the original so a dangling reference stays stable. */
function mapId(map: Map<string, string>, id: string | undefined | null): string | undefined {
  if (id == null) return undefined
  return map.get(id) ?? id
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
  authzEntries: Map<string, string>
  identityRuns: Map<string, string>
}

/**
 * Regenerate every id in an export and rewrite all cross-references to match, so the document can be
 * imported as a brand-new project without colliding with existing rows (even the same export twice).
 * `newProjectId` is applied to `projectId` fields; `newId` mints all other ids.
 */
export function remapExport(doc: ProjectExport, newProjectId: string, newId: () => string): ProjectExport {
  const identityRuns = new Map<string, string>()
  for (const a of doc.attempts) {
    if (a.identity?.runId && !identityRuns.has(a.identity.runId)) identityRuns.set(a.identity.runId, newId())
  }
  const maps: Maps = {
    project: newProjectId,
    sessions: new Map(doc.sessions.map((s) => [s.id, newId()])),
    requests: new Map(doc.requests.map((r) => [r.id, newId()])),
    replays: new Map(doc.replays.map((r) => [r.id, newId()])),
    attempts: new Map(doc.attempts.map((a) => [a.id, newId()])),
    findings: new Map(doc.findings.map((f) => [f.id, newId()])),
    sequences: new Map(doc.sequences.map((s) => [s.id, newId()])),
    authzEntries: new Map((doc.authzEntries ?? []).map((e) => [e.id, newId()])),
    identityRuns
  }
  const pid = newProjectId
  const fallbackSessionId = doc.sessions[0] ? maps.sessions.get(doc.sessions[0].id) : undefined
  const mapSession = (sid: string | undefined): string => {
    if (!sid) return fallbackSessionId ?? ''
    return maps.sessions.get(sid) ?? fallbackSessionId ?? sid
  }

  return {
    ...doc,
    sessions: doc.sessions.map((s) => ({ ...s, id: maps.sessions.get(s.id)!, projectId: pid })),
    scope: doc.scope.map((r) => ({ ...r, id: newId(), projectId: pid })),
    requests: doc.requests.map((r) => ({
      ...r,
      id: maps.requests.get(r.id)!,
      sessionId: mapSession(r.sessionId),
      ...(r.redirectedFrom ? { redirectedFrom: mapId(maps.requests, r.redirectedFrom) } : {}),
      ...(r.initiator?.requestId ? { initiator: { ...r.initiator, requestId: mapId(maps.requests, r.initiator.requestId) } } : {})
    })),
    replays: doc.replays.map((r) => ({
      ...r,
      id: maps.replays.get(r.id)!,
      projectId: pid,
      sourceRequestId: r.sourceRequestId ? mapId(maps.requests, r.sourceRequestId) : undefined,
      request: r.request.options?.refreshSequenceId
        ? {
            ...r.request,
            options: {
              ...r.request.options,
              refreshSequenceId: mapId(maps.sequences, r.request.options.refreshSequenceId)
            }
          }
        : r.request
    })),
    attempts: doc.attempts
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
    findings: doc.findings.map((f) => ({
      ...f,
      id: maps.findings.get(f.id)!,
      projectId: pid,
      evidence: f.evidence.map((e) => remapEvidence(e, maps, newId))
    })),
    notes: doc.notes.map((n) => ({ ...n, id: newId(), projectId: pid, links: n.links.map((l) => remapNoteLink(l, maps, newId)) })),
    intruderRuns: doc.intruderRuns.map((run) => ({
      ...run,
      id: newId(),
      projectId: pid,
      replayId: run.replayId ? mapId(maps.replays, run.replayId) ?? null : null
    })),
    sequences: doc.sequences.map((seq) => ({
      ...seq,
      id: maps.sequences.get(seq.id)!,
      projectId: pid,
      steps: seq.steps.map((st) => ({ ...st, id: newId() }))
    })),
    ...(doc.sequenceRuns
      ? {
          sequenceRuns: doc.sequenceRuns.map((run) => ({
            ...run,
            id: newId(),
            projectId: pid,
            sequenceId: mapId(maps.sequences, run.sequenceId)!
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
    ...(doc.authzEntries
      ? {
          authzEntries: doc.authzEntries.map((entry) => ({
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
            const payloadMap = new Map(doc.oastData.payloads.map((p) => [p.id, newId()]))
            return {
              payloads: doc.oastData.payloads.map((p) => ({ ...p, id: payloadMap.get(p.id)! })),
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
