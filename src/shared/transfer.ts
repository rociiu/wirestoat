import type {
  BrowserSession,
  Evidence,
  Finding,
  IntruderRun,
  NetworkRequest,
  NetworkSettings,
  Note,
  NoteLink,
  ReplayAttempt,
  ReplayRequest,
  ScopeRule,
  Sequence
} from './types'
import type { EnvVar } from './env'
import type { Rule } from './rules'
import type { SiteStatusMap } from './sites'
import { sanitizeIdentityConfig, type IdentityConfig } from './identity'
import { sanitizeAuthzConfig, type AuthzConfig } from './authz'
import { sanitizeOastConfig, type OastConfig } from './oast'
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
  networkSettings?: NetworkSettings
  identityConfig?: IdentityConfig
  authzConfig?: AuthzConfig
  oastConfig?: OastConfig
}

function arr<T>(v: unknown): T[] {
  return Array.isArray(v) ? (v as T[]) : []
}

/**
 * Validate a parsed file into a ProjectExport, or return null if it is not one we can import.
 * Unknown fields are ignored; arrays default to empty, so a partial export still imports.
 */
export function sanitizeExport(v: unknown): ProjectExport | null {
  if (!v || typeof v !== 'object') return null
  const d = v as Record<string, unknown>
  if (typeof d.version !== 'number' || d.version > EXPORT_VERSION) return null
  return {
    version: d.version,
    exportedAt: typeof d.exportedAt === 'number' ? d.exportedAt : Date.now(),
    name: typeof d.name === 'string' && d.name.trim() ? d.name : 'Imported project',
    sessions: arr<BrowserSession>(d.sessions),
    scope: arr<ScopeRule>(d.scope),
    requests: arr<NetworkRequest>(d.requests),
    replays: arr<ReplayRequest>(d.replays),
    attempts: arr<ReplayAttempt>(d.attempts),
    findings: arr<Finding>(d.findings),
    notes: arr<Note>(d.notes),
    env: arr<EnvVar>(d.env),
    rules: arr<Rule>(d.rules),
    siteStatus: d.siteStatus && typeof d.siteStatus === 'object' ? (d.siteStatus as SiteStatusMap) : {},
    intruderRuns: arr<IntruderRun>(d.intruderRuns),
    sequences: arr<Sequence>(d.sequences),
    ...(d.networkSettings && typeof d.networkSettings === 'object' ? { networkSettings: sanitizeNetworkSettings(d.networkSettings) } : {}),
    ...(d.identityConfig && typeof d.identityConfig === 'object' ? { identityConfig: sanitizeIdentityConfig(d.identityConfig) } : {}),
    ...(d.authzConfig && typeof d.authzConfig === 'object' ? { authzConfig: sanitizeAuthzConfig(d.authzConfig) } : {}),
    ...(d.oastConfig && typeof d.oastConfig === 'object' ? { oastConfig: { ...sanitizeOastConfig(d.oastConfig), authHeader: '' } } : {})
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
      return { ...base, replayId: mapId(maps.replays, base.replayId)! }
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
      return { ...base, replayId: mapId(maps.replays, base.replayId)! }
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
}

/**
 * Regenerate every id in an export and rewrite all cross-references to match, so the document can be
 * imported as a brand-new project without colliding with existing rows (even the same export twice).
 * `newProjectId` is applied to `projectId` fields; `newId` mints all other ids.
 */
export function remapExport(doc: ProjectExport, newProjectId: string, newId: () => string): ProjectExport {
  const maps: Maps = {
    project: newProjectId,
    sessions: new Map(doc.sessions.map((s) => [s.id, newId()])),
    requests: new Map(doc.requests.map((r) => [r.id, newId()])),
    replays: new Map(doc.replays.map((r) => [r.id, newId()])),
    attempts: new Map(doc.attempts.map((a) => [a.id, newId()])),
    findings: new Map(doc.findings.map((f) => [f.id, newId()]))
  }
  const pid = newProjectId
  return {
    ...doc,
    sessions: doc.sessions.map((s) => ({ ...s, id: maps.sessions.get(s.id)!, projectId: pid })),
    scope: doc.scope.map((r) => ({ ...r, id: newId(), projectId: pid })),
    requests: doc.requests.map((r) => ({ ...r, id: maps.requests.get(r.id)!, sessionId: mapId(maps.sessions, r.sessionId)! })),
    replays: doc.replays.map((r) => ({
      ...r,
      id: maps.replays.get(r.id)!,
      projectId: pid,
      sourceRequestId: r.sourceRequestId ? mapId(maps.requests, r.sourceRequestId) : undefined
    })),
    attempts: doc.attempts.map((a) => ({ ...a, id: maps.attempts.get(a.id)!, replayId: mapId(maps.replays, a.replayId)! })),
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
      id: newId(),
      projectId: pid,
      steps: seq.steps.map((st) => ({ ...st, id: newId() }))
    })),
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
