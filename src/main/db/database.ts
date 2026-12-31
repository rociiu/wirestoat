import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { randomUUID, createHash } from 'node:crypto'
import { chmodSync, closeSync, existsSync, openSync } from 'node:fs'
import { sanitizeIdentityConfig, type IdentityConfig, type SeenAuth } from '@shared/identity'
import { sanitizeAuthzConfig, type AuthzConfig, type AuthzEntry } from '@shared/authz'
import { sanitizeOastConfig, type OastCallback, type OastConfig, type OastPayloadRecord } from '@shared/oast'
import { sanitizeInterceptFilter, type InterceptFilter } from '@shared/intercept'
import type {
  AttemptIdentity,
  BodyResult,
  BrowserSession,
  Evidence,
  EvidenceInput,
  Finding,
  Note,
  NoteLink,
  NoteLinkInput,
  FindingStatus,
  Header,
  IntruderConfig,
  IntruderResult,
  IntruderRun,
  IntruderRunSummary,
  NetworkRequest,
  NetworkSettings,
  Project,
  ProjectStats,
  ReplayAttempt,
  ReplayRequest,
  ReplayRequestSnapshot,
  ReplayResponseSnapshot,
  ScopeRule
} from '@shared/types'
import { sanitizeEnv, type EnvVar } from '@shared/env'
import { sanitizeRules, type Rule } from '@shared/rules'
import { sanitizeSiteStatus, type SiteStatusMap } from '@shared/sites'
import { sanitizeNetworkSettings } from '@shared/importExport'
import { remapExport, sanitizeExport, EXPORT_VERSION, type ProjectExport } from '@shared/transfer'
import { sanitizeSteps } from '@shared/sequence'
import type { Sequence, SequenceOptions, SequenceRunRecord, SequenceStep, WsFrame } from '@shared/types'
import { FINDING_SEVERITIES, FINDING_STATUSES, MAX_STORED_BODY_BYTES, type FindingSeverity } from '@shared/types'

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL, color TEXT NOT NULL, ephemeral INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS scope_rules (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  pattern TEXT NOT NULL, kind TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS requests (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL, tab_id TEXT NOT NULL,
  method TEXT NOT NULL, url TEXT NOT NULL, host TEXT NOT NULL, status INTEGER,
  resource_type TEXT NOT NULL, timestamp INTEGER NOT NULL, data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_requests_project_ts ON requests(project_id, timestamp);
CREATE TABLE IF NOT EXISTS replay_requests (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL, source_request_id TEXT, request TEXT NOT NULL,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS replay_attempts (
  id TEXT PRIMARY KEY, replay_id TEXT NOT NULL REFERENCES replay_requests(id) ON DELETE CASCADE,
  number INTEGER NOT NULL, request TEXT NOT NULL, response TEXT, error TEXT,
  sent_at INTEGER NOT NULL, duration_ms REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_attempts_replay ON replay_attempts(replay_id, number);
CREATE TABLE IF NOT EXISTS findings (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title TEXT NOT NULL, status TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '', tags TEXT NOT NULL DEFAULT '[]',
  evidence TEXT NOT NULL DEFAULT '[]', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS notes (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '', links TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS intruder_runs (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  replay_id TEXT, name TEXT NOT NULL, status TEXT NOT NULL,
  config TEXT NOT NULL, results TEXT NOT NULL, count INTEGER NOT NULL, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_intruder_runs_project ON intruder_runs(project_id, created_at);
CREATE TABLE IF NOT EXISTS sequences (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL, steps TEXT NOT NULL DEFAULT '[]', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS identity_auth (
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  host TEXT NOT NULL, name TEXT NOT NULL, value TEXT NOT NULL, updated_at INTEGER NOT NULL,
  PRIMARY KEY (session_id, host, name)
);
CREATE TABLE IF NOT EXISTS authz_entries (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  timestamp INTEGER NOT NULL, data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_authz_project_ts ON authz_entries(project_id, timestamp);
CREATE TABLE IF NOT EXISTS ws_frames (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  request_id TEXT NOT NULL, seq INTEGER NOT NULL, timestamp INTEGER NOT NULL, data TEXT NOT NULL,
  PRIMARY KEY (project_id, request_id, seq)
);
CREATE INDEX IF NOT EXISTS idx_ws_project_ts ON ws_frames(project_id, timestamp);
CREATE TABLE IF NOT EXISTS sequence_runs (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  sequence_id TEXT NOT NULL, sequence_name TEXT NOT NULL, status TEXT NOT NULL,
  results TEXT NOT NULL, vars TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_seq_runs_project ON sequence_runs(project_id, created_at);
CREATE TABLE IF NOT EXISTS response_bodies (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  request_id TEXT NOT NULL,
  body TEXT NOT NULL,
  base64 INTEGER NOT NULL DEFAULT 0,
  size_bytes INTEGER NOT NULL,
  truncated INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (project_id, request_id)
);
CREATE INDEX IF NOT EXISTS idx_response_bodies_project_ts ON response_bodies(project_id, created_at);
`

/** Keep at most this many captured requests per project; oldest are pruned. */
export const MAX_REQUESTS_PER_PROJECT = 20_000
/** Keep at most this many Intruder runs per project; oldest are pruned. */
export const MAX_INTRUDER_RUNS = 50
/** Keep at most this many Auto-Authz entries per project; oldest are pruned. */
export const MAX_AUTHZ_ENTRIES = 500
/** Keep at most this many WebSocket frames per project; oldest are pruned. */
export const MAX_WS_FRAMES_PER_PROJECT = 5000
/** Keep at most this many Sequence runs per project; oldest are pruned. */
export const MAX_SEQUENCE_RUNS = 50
/** Cap full_response column storage per replay attempt so untrusted imports cannot bloat SQLite. */
export const MAX_FULL_RESPONSE_BYTES = 10 * 1024 * 1024

export const SESSION_COLORS = ['#5b8def', '#e5a04b', '#4fb286', '#c678dd', '#e06c75', '#56b6c2']

type Row = Record<string, SQLInputValue | unknown>

function safeJsonParse<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || !raw) return fallback
  try {
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

function tightenDbPermissions(dbPath: string): void {
  if (dbPath === ':memory:' || process.platform === 'win32') return
  for (const suffix of ['', '-wal', '-shm']) {
    const file = `${dbPath}${suffix}`
    try {
      if (existsSync(file)) chmodSync(file, 0o600)
    } catch {
      /* best-effort on filesystems without POSIX mode bits */
    }
  }
}

export class WirestoatDb {
  private db: DatabaseSync
  private requestCountEstimate = new Map<string, number>()
  private wsFrameCountEstimate = new Map<string, number>()

  constructor(path: string) {
    if (path !== ':memory:' && process.platform !== 'win32') {
      try {
        if (!existsSync(path)) {
          const fd = openSync(path, 'a', 0o600)
          closeSync(fd)
        }
      } catch {
        /* ignore; DatabaseSync will report real open errors */
      }
    }
    this.db = new DatabaseSync(path)
    this.db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA synchronous = NORMAL;')
    this.db.exec(SCHEMA)
    this.migrate()
    // Older releases persisted credentials for in-memory browser partitions.
    this.db.exec('DELETE FROM identity_auth WHERE session_id IN (SELECT id FROM sessions WHERE ephemeral = 1)')
    tightenDbPermissions(path)
  }

  /** Additive column migrations for databases created by older versions. */
  private migrate(): void {
    this.tx(() => {
      const cols = new Set(this.all('PRAGMA table_info(replay_attempts)').map((r) => r.name as string))
      if (!cols.has('identity')) this.db.exec('ALTER TABLE replay_attempts ADD COLUMN identity TEXT')
      if (!cols.has('full_response')) this.db.exec('ALTER TABLE replay_attempts ADD COLUMN full_response TEXT')
      if (!cols.has('applied_rules')) this.db.exec('ALTER TABLE replay_attempts ADD COLUMN applied_rules TEXT')
      const seqCols = new Set(this.all('PRAGMA table_info(sequences)').map((r) => r.name as string))
      if (!seqCols.has('options')) this.db.exec('ALTER TABLE sequences ADD COLUMN options TEXT')
      const findCols = new Set(this.all('PRAGMA table_info(findings)').map((r) => r.name as string))
      if (!findCols.has('report_meta')) this.db.exec('ALTER TABLE findings ADD COLUMN report_meta TEXT')
      if (!this.getMeta('complete-request-bodies')) {
        // Old bodies at the old limit may have been silently shortened. Fail closed.
        for (const row of this.all('SELECT id, data FROM requests')) {
          const r = safeJsonParse<NetworkRequest | null>(row.data, null)
          if (r && r.postData?.length === 32 * 1024) {
            r.postDataTruncated = true
            this.run('UPDATE requests SET data = ? WHERE id = ?', JSON.stringify(r), row.id as string)
          }
        }
        this.setMeta('complete-request-bodies', '1')
      }
    })
  }

  close(): void {
    this.db.close()
  }

  private tx<T>(fn: () => T): T {
    this.db.exec('BEGIN')
    try {
      const out = fn()
      this.db.exec('COMMIT')
      return out
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }

  private all(sql: string, ...params: SQLInputValue[]): Row[] {
    return this.db.prepare(sql).all(...params) as Row[]
  }

  private run(sql: string, ...params: SQLInputValue[]): void {
    this.db.prepare(sql).run(...params)
  }

  // ---- meta ---------------------------------------------------------------

  getMeta(key: string): string | undefined {
    return this.all('SELECT value FROM meta WHERE key = ?', key)[0]?.value as string | undefined
  }

  setMeta(key: string, value: string): void {
    this.run('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, value)
  }

  // ---- projects -----------------------------------------------------------

  listProjects(): Project[] {
    return this.all('SELECT * FROM projects ORDER BY updated_at DESC').map(toProject)
  }

  /** Request, site (distinct host) and finding counts for every project, for the project switcher. */
  projectStats(): Record<string, ProjectStats> {
    const out: Record<string, ProjectStats> = {}
    for (const p of this.listProjects()) out[p.id] = { requests: 0, sites: 0, findings: 0 }
    for (const r of this.all('SELECT project_id, COUNT(*) AS n, COUNT(DISTINCT host) AS h FROM requests GROUP BY project_id')) {
      const s = out[r.project_id as string]
      if (s) Object.assign(s, { requests: Number(r.n), sites: Number(r.h) })
    }
    for (const r of this.all('SELECT project_id, COUNT(*) AS n FROM findings GROUP BY project_id')) {
      const s = out[r.project_id as string]
      if (s) s.findings = Number(r.n)
    }
    return out
  }

  getProject(id: string): Project | undefined {
    const row = this.all('SELECT * FROM projects WHERE id = ?', id)[0]
    return row ? toProject(row) : undefined
  }

  /** Creates the project together with its Default session. */
  createProject(name: string): Project {
    const now = Date.now()
    const project: Project = { id: randomUUID(), name: name.trim() || 'Untitled project', createdAt: now, updatedAt: now }
    this.tx(() => {
      this.run('INSERT INTO projects (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)', project.id, project.name, now, now)
      this.createSession(project.id, 'Default', false)
    })
    return project
  }

  renameProject(id: string, name: string): void {
    this.run('UPDATE projects SET name = ?, updated_at = ? WHERE id = ?', name.trim() || 'Untitled project', Date.now(), id)
  }

  touchProject(id: string): void {
    this.run('UPDATE projects SET updated_at = ? WHERE id = ?', Date.now(), id)
  }

  removeProject(id: string): void {
    this.tx(() => {
      this.run('DELETE FROM projects WHERE id = ?', id)
      this.run('DELETE FROM meta WHERE key = ?', `env:${id}`)
      this.run('DELETE FROM meta WHERE key = ?', `rules:${id}`)
      this.run('DELETE FROM meta WHERE key = ?', `sites:${id}`)
      this.run('DELETE FROM meta WHERE key = ?', `net:${id}`)
      this.run('DELETE FROM meta WHERE key = ?', `idcfg:${id}`)
      this.run('DELETE FROM meta WHERE key = ?', `authzcfg:${id}`)
      this.run('DELETE FROM meta WHERE key = ?', `oastcfg:${id}`)
      this.run('DELETE FROM meta WHERE key = ?', `oastdata:${id}`)
      this.run('DELETE FROM meta WHERE key = ?', `interceptfilter:${id}`)
    })
    this.requestCountEstimate.delete(id)
    this.wsFrameCountEstimate.delete(id)
  }

  // ---- sequences ------------------------------------------------------------

  listSequences(projectId: string): Sequence[] {
    return this.all('SELECT * FROM sequences WHERE project_id = ? ORDER BY created_at, rowid', projectId).map(toSequence)
  }

  getSequence(id: string): Sequence | undefined {
    const row = this.all('SELECT * FROM sequences WHERE id = ?', id)[0]
    return row ? toSequence(row) : undefined
  }

  createSequence(projectId: string, name: string): Sequence {
    const now = Date.now()
    const options: SequenceOptions = { cookieJar: true, followRedirects: false }
    const seq: Sequence = { id: randomUUID(), projectId, name: name.trim() || 'New sequence', steps: [], options, createdAt: now, updatedAt: now }
    this.run('INSERT INTO sequences (id, project_id, name, steps, options, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)', seq.id, projectId, seq.name, '[]', JSON.stringify(options), now, now)
    return seq
  }

  updateSequence(
    id: string,
    patch: { name?: string; steps?: SequenceStep[]; options?: SequenceOptions },
    projectId?: string
  ): Sequence | undefined {
    const seq = this.getSequence(id)
    if (!seq || (projectId && seq.projectId !== projectId)) return undefined
    const nextOpts: SequenceOptions | undefined =
      patch.options !== undefined
        ? { cookieJar: patch.options.cookieJar !== false, followRedirects: patch.options.followRedirects === true }
        : seq.options
    const next: Sequence = {
      ...seq,
      name: typeof patch.name === 'string' ? patch.name.trim() || seq.name : seq.name,
      steps: patch.steps !== undefined ? sanitizeSteps(patch.steps) : seq.steps,
      options: nextOpts,
      updatedAt: Date.now()
    }
    this.run('UPDATE sequences SET name = ?, steps = ?, options = ?, updated_at = ? WHERE id = ? AND project_id = ?', next.name, JSON.stringify(next.steps), nextOpts ? JSON.stringify(nextOpts) : null, next.updatedAt, id, seq.projectId)
    return next
  }

  removeSequence(id: string, projectId?: string): void {
    this.tx(() => {
      if (projectId) {
        this.run('DELETE FROM sequences WHERE id = ? AND project_id = ?', id, projectId)
        this.run('DELETE FROM sequence_runs WHERE sequence_id = ? AND project_id = ?', id, projectId)
      } else {
        this.run('DELETE FROM sequences WHERE id = ?', id)
        this.run('DELETE FROM sequence_runs WHERE sequence_id = ?', id)
      }
    })
  }

  listSequenceRuns(projectId: string, sequenceId?: string): SequenceRunRecord[] {
    const rows = sequenceId
      ? this.all('SELECT * FROM sequence_runs WHERE project_id = ? AND sequence_id = ? ORDER BY created_at DESC', projectId, sequenceId)
      : this.all('SELECT * FROM sequence_runs WHERE project_id = ? ORDER BY created_at DESC', projectId)
    return rows.map((r) => ({
      id: r.id as string,
      sequenceId: r.sequence_id as string,
      projectId: r.project_id as string,
      sequenceName: r.sequence_name as string,
      status: r.status as SequenceRunRecord['status'],
      results: safeJsonParse(r.results, []),
      vars: safeJsonParse(r.vars, {}),
      createdAt: Number(r.created_at)
    }))
  }

  saveSequenceRun(rec: Omit<SequenceRunRecord, 'createdAt'> & { createdAt?: number }): SequenceRunRecord {
    const createdAt = rec.createdAt ?? Date.now()
    const cappedResults = rec.results.map((r) => ({ ...r, response: r.response ? capResponse(r.response) : undefined }))
    this.tx(() => {
      this.run(
        'INSERT INTO sequence_runs (id, project_id, sequence_id, sequence_name, status, results, vars, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        rec.id, rec.projectId, rec.sequenceId, rec.sequenceName, rec.status, JSON.stringify(cappedResults), JSON.stringify(rec.vars), createdAt
      )
      this.run(
        `DELETE FROM sequence_runs WHERE project_id = ? AND id NOT IN (
           SELECT id FROM sequence_runs WHERE project_id = ? ORDER BY created_at DESC LIMIT ?
         )`,
        rec.projectId, rec.projectId, MAX_SEQUENCE_RUNS
      )
    })
    return { ...rec, results: cappedResults, createdAt }
  }

  removeSequenceRun(id: string, projectId?: string): void {
    if (projectId) this.run('DELETE FROM sequence_runs WHERE id = ? AND project_id = ?', id, projectId)
    else this.run('DELETE FROM sequence_runs WHERE id = ?', id)
  }

  // ---- persisted WebSocket frames -------------------------------------------

  saveWsFrames(projectId: string, frames: WsFrame[]): void {
    if (!frames.length) return
    this.tx(() => {
      const stmt = this.db.prepare('INSERT OR REPLACE INTO ws_frames (project_id, request_id, seq, timestamp, data) VALUES (?, ?, ?, ?, ?)')
      for (const f of frames) stmt.run(projectId, f.requestId, f.seq, f.timestamp, JSON.stringify(f))
      let est = this.wsFrameCountEstimate.get(projectId)
      if (est === undefined) {
        est = Number(this.all('SELECT COUNT(*) AS n FROM ws_frames WHERE project_id = ?', projectId)[0]?.n ?? 0)
      } else {
        est += frames.length
      }
      if (est > MAX_WS_FRAMES_PER_PROJECT) {
        const exact = Number(this.all('SELECT COUNT(*) AS n FROM ws_frames WHERE project_id = ?', projectId)[0]?.n ?? 0)
        if (exact > MAX_WS_FRAMES_PER_PROJECT) {
          this.run(
            `DELETE FROM ws_frames WHERE project_id = ? AND rowid IN (
               SELECT rowid FROM ws_frames WHERE project_id = ? ORDER BY timestamp DESC LIMIT -1 OFFSET ?
             )`,
            projectId, projectId, MAX_WS_FRAMES_PER_PROJECT
          )
          est = MAX_WS_FRAMES_PER_PROJECT
        } else {
          est = exact
        }
      }
      this.wsFrameCountEstimate.set(projectId, est)
    })
  }

  listWsFrames(projectId: string, requestId?: string): WsFrame[] {
    const rows = requestId
      ? this.all('SELECT data FROM ws_frames WHERE project_id = ? AND request_id = ? ORDER BY seq', projectId, requestId)
      : this.all('SELECT data FROM ws_frames WHERE project_id = ? ORDER BY timestamp, seq', projectId)
    const out: WsFrame[] = []
    for (const r of rows) {
      const parsed = safeJsonParse<WsFrame | null>(r.data, null)
      if (parsed) out.push(parsed)
    }
    return out
  }

  clearWsFrames(projectId: string, keepRequestIds?: Set<string>): void {
    this.wsFrameCountEstimate.delete(projectId)
    if (!keepRequestIds) {
      this.run('DELETE FROM ws_frames WHERE project_id = ?', projectId)
      return
    }
    this.tx(() => {
      const existing = this.all('SELECT DISTINCT request_id FROM ws_frames WHERE project_id = ?', projectId)
      for (const row of existing) {
        const rid = row.request_id as string
        if (!keepRequestIds.has(rid)) this.run('DELETE FROM ws_frames WHERE project_id = ? AND request_id = ?', projectId, rid)
      }
    })
  }

  getInterceptFilter(projectId: string): InterceptFilter {
    return sanitizeInterceptFilter(safeJsonParse(this.getMeta(`interceptfilter:${projectId}`), {}))
  }

  setInterceptFilter(projectId: string, filter: InterceptFilter): InterceptFilter {
    const clean = sanitizeInterceptFilter(filter)
    this.setMeta(`interceptfilter:${projectId}`, JSON.stringify(clean))
    return clean
  }

  // ---- import / export ------------------------------------------------------

  /** Serialize a whole project to a portable document (captured auth headers are excluded). */
  exportProject(projectId: string): ProjectExport {
    const replays = this.listReplays(projectId)
    return {
      version: EXPORT_VERSION,
      exportedAt: Date.now(),
      name: this.getProject(projectId)?.name ?? 'Project',
      sessions: this.listSessions(projectId),
      scope: this.listScope(projectId),
      requests: this.listRequests(projectId, MAX_REQUESTS_PER_PROJECT),
      replays,
      attempts: replays.flatMap((r) => this.listAttempts(r.id).map((a) => ({ ...a, response: this.fullAttemptResponse(a.id) ?? a.response }))),
      findings: this.listFindings(projectId),
      notes: this.listNotes(projectId),
      env: this.getEnv(projectId),
      rules: this.getRules(projectId),
      siteStatus: this.getSiteStatus(projectId),
      intruderRuns: this.listIntruderRuns(projectId).map((s) => this.getIntruderRun(s.id)).filter((r): r is NonNullable<typeof r> => !!r),
      sequences: this.listSequences(projectId),
      sequenceRuns: this.listSequenceRuns(projectId).map((sr) => ({ ...sr, vars: {} })),
      wsFrames: this.listWsFrames(projectId),
      authzEntries: this.listAuthzEntries(projectId),
      oastData: this.getOastData(projectId),
      networkSettings: {
        ...this.getNetworkSettings(projectId),
        upstreamProxy: '',
        clientCertPath: '',
        clientKeyPath: '',
        clientPfxPath: '',
        clientCertPassphrase: ''
      },
      identityConfig: (() => {
        const cfg = this.getIdentityConfig(projectId)
        return { ...cfg, bodyQueryRules: cfg.bodyQueryRules.map((r) => ({ ...r, values: {} })) }
      })(),
      authzConfig: { ...this.getAuthzConfig(projectId), enabled: false },
      oastConfig: { ...this.getOastConfig(projectId), enabled: false, authHeader: '' },
      interceptFilter: this.getInterceptFilter(projectId)
    }
  }

  /** Create a new project from an export document, regenerating every id. Returns the new project. */
  importProject(raw: unknown): Project {
    const doc = sanitizeExport(raw)
    if (!doc) throw new Error('This file is not a Wirestoat project export (or is from a newer version).')
    const id = randomUUID()
    const now = Date.now()
    const normalizedDoc: ProjectExport = doc.sessions.length
      ? doc
      : {
          ...doc,
          sessions: [{ id: randomUUID(), projectId: id, name: 'Default', color: SESSION_COLORS[0], ephemeral: false, createdAt: now }]
        }
    const d = remapExport(normalizedDoc, id, () => randomUUID())
    const project: Project = { id, name: `${d.name} (imported)`.slice(0, 200), createdAt: now, updatedAt: now }
    this.tx(() => {
      this.run('INSERT INTO projects (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)', project.id, project.name, now, now)
      for (const s of d.sessions)
        this.run('INSERT INTO sessions (id, project_id, name, color, ephemeral, created_at) VALUES (?, ?, ?, ?, ?, ?)', s.id, id, s.name, s.color, s.ephemeral ? 1 : 0, s.createdAt)
      for (const r of d.scope)
        this.run('INSERT INTO scope_rules (id, project_id, pattern, kind, enabled) VALUES (?, ?, ?, ?, ?)', r.id, id, r.pattern, r.kind, r.enabled ? 1 : 0)
      const reqStmt = this.db.prepare(
        'INSERT OR REPLACE INTO requests (id, project_id, session_id, tab_id, method, url, host, status, resource_type, timestamp, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      const boundedRequests = d.requests.slice(-MAX_REQUESTS_PER_PROJECT)
      for (const r of boundedRequests)
        reqStmt.run(r.id, id, r.sessionId, r.tabId, r.method, r.url, r.host, r.response?.status ?? null, r.resourceType, r.timestamp, JSON.stringify(r))
      this.requestCountEstimate.set(id, boundedRequests.length)
      for (const r of d.replays)
        this.run('INSERT INTO replay_requests (id, project_id, name, source_request_id, request, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)', r.id, id, r.name, r.sourceRequestId ?? null, JSON.stringify(r.request), r.createdAt, r.updatedAt)
      for (const a of d.attempts) {
        const cappedFull = a.response ? capResponse(a.response, MAX_FULL_RESPONSE_BYTES) : null
        this.run(
          'INSERT INTO replay_attempts (id, replay_id, number, request, response, error, sent_at, duration_ms, identity, applied_rules, full_response) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          a.id, a.replayId, a.number, JSON.stringify(a.request), a.response ? JSON.stringify(capResponse(a.response)) : null, a.error ?? null, a.sentAt, a.durationMs,
          a.identity ? JSON.stringify(a.identity) : null,
          a.appliedRules?.length ? JSON.stringify(a.appliedRules) : null,
          cappedFull ? JSON.stringify(cappedFull) : null
        )
      }
      for (const f of d.findings) {
        const meta = {
          severity: f.severity,
          cvssScore: f.cvssScore,
          cvssVector: f.cvssVector,
          cwe: f.cwe,
          asset: f.asset,
          steps: f.steps,
          impact: f.impact,
          remediation: f.remediation
        }
        this.run(
          'INSERT INTO findings (id, project_id, title, status, notes, tags, evidence, report_meta, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          f.id, id, f.title, f.status, f.notes, JSON.stringify(f.tags), JSON.stringify(f.evidence), JSON.stringify(meta), f.createdAt, f.updatedAt
        )
      }
      for (const n of d.notes)
        this.run('INSERT INTO notes (id, project_id, title, body, links, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)', n.id, id, n.title, n.body, JSON.stringify(n.links), n.createdAt, n.updatedAt)
      for (const run of d.intruderRuns.slice(0, MAX_INTRUDER_RUNS)) {
        const cappedResults = run.results.map((res) => ({ ...res, response: res.response ? capResponse(res.response) : undefined }))
        this.run('INSERT INTO intruder_runs (id, project_id, replay_id, name, status, config, results, count, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', run.id, id, run.replayId, run.name, run.status, JSON.stringify(run.config), JSON.stringify(cappedResults), cappedResults.length, run.createdAt)
      }
      for (const seq of d.sequences)
        this.run('INSERT INTO sequences (id, project_id, name, steps, options, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)', seq.id, id, seq.name, JSON.stringify(seq.steps), seq.options ? JSON.stringify(seq.options) : null, seq.createdAt, seq.updatedAt)
      if (d.sequenceRuns?.length) {
        for (const sr of d.sequenceRuns.slice(0, MAX_SEQUENCE_RUNS)) {
          const capped = sr.results.map((r) => ({ ...r, response: r.response ? capResponse(r.response) : undefined }))
          this.run(
            'INSERT INTO sequence_runs (id, project_id, sequence_id, sequence_name, status, results, vars, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
            sr.id, id, sr.sequenceId, sr.sequenceName, sr.status, JSON.stringify(capped), JSON.stringify(sr.vars), sr.createdAt
          )
        }
      }
      if (d.wsFrames?.length) {
        const wsStmt = this.db.prepare('INSERT OR REPLACE INTO ws_frames (project_id, request_id, seq, timestamp, data) VALUES (?, ?, ?, ?, ?)')
        for (const f of d.wsFrames.slice(-MAX_WS_FRAMES_PER_PROJECT)) wsStmt.run(id, f.requestId, f.seq, f.timestamp, JSON.stringify(f))
      }
      if (d.authzEntries?.length) {
        for (const entry of d.authzEntries.slice(0, MAX_AUTHZ_ENTRIES)) {
          const capped = {
            ...entry,
            baselineResponse: entry.baselineResponse ? capResponse(entry.baselineResponse) : undefined,
            cells: entry.cells.map((c) => ({ ...c, response: c.response ? capResponse(c.response) : undefined }))
          }
          this.run('INSERT OR REPLACE INTO authz_entries (id, project_id, timestamp, data) VALUES (?, ?, ?, ?)', capped.id, id, capped.timestamp, JSON.stringify(capped))
        }
      }
      if (d.oastData && (d.oastData.payloads.length || d.oastData.callbacks.length)) {
        this.setMeta(`oastdata:${id}`, JSON.stringify({ payloads: d.oastData.payloads.slice(0, 200), callbacks: d.oastData.callbacks.slice(0, 500) }))
      }
      if (d.env.length) this.setMeta(`env:${id}`, JSON.stringify(d.env))
      if (d.rules.length) this.setMeta(`rules:${id}`, JSON.stringify(d.rules))
      if (Object.keys(d.siteStatus).length) this.setMeta(`sites:${id}`, JSON.stringify(d.siteStatus))
      if (d.networkSettings) this.setMeta(`net:${id}`, JSON.stringify(d.networkSettings))
      if (d.identityConfig) this.setMeta(`idcfg:${id}`, JSON.stringify(d.identityConfig))
      if (d.authzConfig) this.setMeta(`authzcfg:${id}`, JSON.stringify(d.authzConfig))
      if (d.oastConfig) this.setMeta(`oastcfg:${id}`, JSON.stringify(d.oastConfig))
      if (d.interceptFilter) this.setInterceptFilter(id, d.interceptFilter)
    })
    return project
  }

  // ---- intruder runs --------------------------------------------------------

  /** Newest first; results are omitted to keep the list light. */
  listIntruderRuns(projectId: string): IntruderRunSummary[] {
    return this.all('SELECT id, name, status, config, count, created_at FROM intruder_runs WHERE project_id = ? ORDER BY created_at DESC', projectId).map(
      (r) => ({
        id: r.id as string,
        name: r.name as string,
        status: r.status as IntruderRunSummary['status'],
        mode: safeJsonParse<Partial<IntruderConfig>>(r.config, {}).mode ?? 'sniper',
        count: Number(r.count),
        createdAt: Number(r.created_at)
      })
    )
  }

  getIntruderRun(id: string, projectId?: string): IntruderRun | undefined {
    const row = projectId
      ? this.all('SELECT * FROM intruder_runs WHERE id = ? AND project_id = ?', id, projectId)[0]
      : this.all('SELECT * FROM intruder_runs WHERE id = ?', id)[0]
    if (!row) return undefined
    const config = safeJsonParse<IntruderConfig | null>(row.config, null)
    if (!config) return undefined
    return {
      id: row.id as string,
      projectId: row.project_id as string,
      replayId: (row.replay_id as string) || null,
      name: row.name as string,
      status: row.status as IntruderRun['status'],
      config,
      results: safeJsonParse<IntruderResult[]>(row.results, []),
      createdAt: Number(row.created_at)
    }
  }

  /** Persist a finished run, then prune to the most recent {@link MAX_INTRUDER_RUNS} per project. */
  saveIntruderRun(run: Omit<IntruderRun, 'createdAt'> & { createdAt?: number }): IntruderRun {
    const createdAt = run.createdAt ?? Date.now()
    const cappedResults = run.results.map((r) => ({ ...r, response: r.response ? capResponse(r.response) : undefined }))
    this.tx(() => {
      this.run(
        'INSERT INTO intruder_runs (id, project_id, replay_id, name, status, config, results, count, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        run.id, run.projectId, run.replayId, run.name, run.status, JSON.stringify(run.config), JSON.stringify(cappedResults), cappedResults.length, createdAt
      )
      this.run(
        `DELETE FROM intruder_runs WHERE project_id = ? AND id NOT IN (
           SELECT id FROM intruder_runs WHERE project_id = ? ORDER BY created_at DESC LIMIT ?
         )`,
        run.projectId, run.projectId, MAX_INTRUDER_RUNS
      )
    })
    return { ...run, results: cappedResults, createdAt }
  }

  removeIntruderRun(id: string, projectId?: string): void {
    if (projectId) this.run('DELETE FROM intruder_runs WHERE id = ? AND project_id = ?', id, projectId)
    else this.run('DELETE FROM intruder_runs WHERE id = ?', id)
  }

  // ---- site triage (stored in meta; no schema change) -----------------------

  getSiteStatus(projectId: string): SiteStatusMap {
    try {
      return sanitizeSiteStatus(JSON.parse(this.getMeta(`sites:${projectId}`) ?? '{}'))
    } catch {
      return {}
    }
  }

  setSiteStatus(projectId: string, statuses: SiteStatusMap): SiteStatusMap {
    const clean = sanitizeSiteStatus(statuses)
    this.setMeta(`sites:${projectId}`, JSON.stringify(clean))
    return clean
  }

  // ---- rules (stored in meta; no schema change) -----------------------------

  getRules(projectId: string): Rule[] {
    try {
      return sanitizeRules(JSON.parse(this.getMeta(`rules:${projectId}`) ?? '[]'))
    } catch {
      return []
    }
  }

  setRules(projectId: string, rules: Rule[]): Rule[] {
    const clean = sanitizeRules(rules)
    this.setMeta(`rules:${projectId}`, JSON.stringify(clean))
    return clean
  }

  // ---- environment variables (stored in meta; no schema change) -------------

  getEnv(projectId: string): EnvVar[] {
    try {
      return sanitizeEnv(JSON.parse(this.getMeta(`env:${projectId}`) ?? '[]'))
    } catch {
      return []
    }
  }

  setEnv(projectId: string, vars: EnvVar[]): EnvVar[] {
    const clean = sanitizeEnv(vars)
    this.setMeta(`env:${projectId}`, JSON.stringify(clean))
    return clean
  }

  // ---- network settings (stored in meta; no schema change) ------------------

  getNetworkSettings(projectId: string): NetworkSettings {
    try {
      return sanitizeNetworkSettings(JSON.parse(this.getMeta(`net:${projectId}`) ?? '{}'))
    } catch {
      return sanitizeNetworkSettings({})
    }
  }

  setNetworkSettings(projectId: string, settings: NetworkSettings): NetworkSettings {
    const clean = sanitizeNetworkSettings(settings)
    this.setMeta(`net:${projectId}`, JSON.stringify(clean))
    return clean
  }

  // ---- identity config & Auto-Authz -----------------------------------------

  getIdentityConfig(projectId: string): IdentityConfig {
    try {
      return sanitizeIdentityConfig(JSON.parse(this.getMeta(`idcfg:${projectId}`) ?? '{}'))
    } catch {
      return sanitizeIdentityConfig({})
    }
  }

  setIdentityConfig(projectId: string, config: IdentityConfig): IdentityConfig {
    const clean = sanitizeIdentityConfig(config)
    this.setMeta(`idcfg:${projectId}`, JSON.stringify(clean))
    return clean
  }

  getAuthzConfig(projectId: string): AuthzConfig {
    try {
      return sanitizeAuthzConfig(JSON.parse(this.getMeta(`authzcfg:${projectId}`) ?? '{}'))
    } catch {
      return sanitizeAuthzConfig({})
    }
  }

  setAuthzConfig(projectId: string, config: AuthzConfig): AuthzConfig {
    const clean = sanitizeAuthzConfig(config)
    this.setMeta(`authzcfg:${projectId}`, JSON.stringify(clean))
    return clean
  }

  listAuthzEntries(projectId: string, limit = MAX_AUTHZ_ENTRIES): AuthzEntry[] {
    const rows = this.all('SELECT data FROM authz_entries WHERE project_id = ? ORDER BY timestamp DESC LIMIT ?', projectId, limit)
    const out: AuthzEntry[] = []
    for (const r of rows) {
      const parsed = safeJsonParse<AuthzEntry | null>(r.data, null)
      if (parsed) out.push(parsed)
    }
    return out
  }

  saveAuthzEntry(projectId: string, entry: AuthzEntry): void {
    const capped: AuthzEntry = {
      ...entry,
      baselineResponse: entry.baselineResponse ? capResponse(entry.baselineResponse) : undefined,
      cells: entry.cells.map((c) => ({ ...c, response: c.response ? capResponse(c.response) : undefined }))
    }
    this.tx(() => {
      this.run(
        'INSERT OR REPLACE INTO authz_entries (id, project_id, timestamp, data) VALUES (?, ?, ?, ?)',
        capped.id, projectId, capped.timestamp, JSON.stringify(capped)
      )
      this.run(
        `DELETE FROM authz_entries WHERE project_id = ? AND id NOT IN (
           SELECT id FROM authz_entries WHERE project_id = ? ORDER BY timestamp DESC LIMIT ?
         )`,
        projectId, projectId, MAX_AUTHZ_ENTRIES
      )
    })
  }

  clearAuthzEntries(projectId: string): void {
    this.run('DELETE FROM authz_entries WHERE project_id = ?', projectId)
  }

  // ---- BYO OAST / Callback monitor (stored in meta) ------------------------

  getOastConfig(projectId: string): OastConfig {
    try {
      return sanitizeOastConfig(JSON.parse(this.getMeta(`oastcfg:${projectId}`) ?? '{}'))
    } catch {
      return sanitizeOastConfig({})
    }
  }

  setOastConfig(projectId: string, config: OastConfig): OastConfig {
    const clean = sanitizeOastConfig(config)
    this.setMeta(`oastcfg:${projectId}`, JSON.stringify(clean))
    return clean
  }

  getOastData(projectId: string): { payloads: OastPayloadRecord[]; callbacks: OastCallback[] } {
    try {
      const parsed = JSON.parse(this.getMeta(`oastdata:${projectId}`) ?? '{}') as {
        payloads?: OastPayloadRecord[]
        callbacks?: OastCallback[]
      }
      return {
        payloads: Array.isArray(parsed.payloads) ? parsed.payloads.slice(0, 200) : [],
        callbacks: Array.isArray(parsed.callbacks) ? parsed.callbacks.slice(0, 500) : []
      }
    } catch {
      return { payloads: [], callbacks: [] }
    }
  }

  setOastData(projectId: string, data: { payloads: OastPayloadRecord[]; callbacks: OastCallback[] }): void {
    this.setMeta(
      `oastdata:${projectId}`,
      JSON.stringify({ payloads: data.payloads.slice(0, 200), callbacks: data.callbacks.slice(0, 500) })
    )
  }

  // ---- sessions -----------------------------------------------------------

  listSessions(projectId: string): BrowserSession[] {
    return this.all('SELECT * FROM sessions WHERE project_id = ? ORDER BY created_at, rowid', projectId).map(toSession)
  }

  createSession(projectId: string, name: string, ephemeral: boolean): BrowserSession {
    const count = this.all('SELECT COUNT(*) AS n FROM sessions WHERE project_id = ?', projectId)[0].n as number
    const session: BrowserSession = {
      id: randomUUID(),
      projectId,
      name: name.trim() || 'Session',
      color: SESSION_COLORS[count % SESSION_COLORS.length],
      ephemeral,
      createdAt: Date.now()
    }
    this.run(
      'INSERT INTO sessions (id, project_id, name, color, ephemeral, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      session.id, projectId, session.name, session.color, ephemeral ? 1 : 0, session.createdAt
    )
    return session
  }

  renameSession(id: string, name: string, projectId?: string): BrowserSession | undefined {
    const clean = name.trim()
    if (!clean) return undefined
    if (projectId) this.run('UPDATE sessions SET name = ? WHERE id = ? AND project_id = ?', clean.slice(0, 80), id, projectId)
    else this.run('UPDATE sessions SET name = ? WHERE id = ?', clean.slice(0, 80), id)
    const row = projectId
      ? this.all('SELECT * FROM sessions WHERE id = ? AND project_id = ?', id, projectId)[0]
      : this.all('SELECT * FROM sessions WHERE id = ?', id)[0]
    return row ? toSession(row) : undefined
  }

  removeSession(id: string, projectId?: string): void {
    if (projectId) this.run('DELETE FROM sessions WHERE id = ? AND project_id = ?', id, projectId)
    else this.run('DELETE FROM sessions WHERE id = ?', id)
  }

  // ---- scope --------------------------------------------------------------

  listScope(projectId: string): ScopeRule[] {
    return this.all('SELECT * FROM scope_rules WHERE project_id = ? ORDER BY rowid', projectId).map((r) => ({
      id: r.id as string,
      projectId: r.project_id as string,
      pattern: r.pattern as string,
      kind: r.kind as 'include' | 'exclude',
      enabled: !!r.enabled
    }))
  }

  addScopeRule(projectId: string, pattern: string, kind: 'include' | 'exclude'): ScopeRule {
    const rule: ScopeRule = { id: randomUUID(), projectId, pattern, kind, enabled: true }
    this.run('INSERT INTO scope_rules (id, project_id, pattern, kind, enabled) VALUES (?, ?, ?, ?, 1)', rule.id, projectId, pattern, kind)
    return rule
  }

  updateScopeRule(rule: ScopeRule, projectId?: string): void {
    if (projectId) {
      this.run('UPDATE scope_rules SET pattern = ?, kind = ?, enabled = ? WHERE id = ? AND project_id = ?', rule.pattern, rule.kind, rule.enabled ? 1 : 0, rule.id, projectId)
    } else {
      this.run('UPDATE scope_rules SET pattern = ?, kind = ?, enabled = ? WHERE id = ?', rule.pattern, rule.kind, rule.enabled ? 1 : 0, rule.id)
    }
  }

  removeScopeRule(id: string, projectId?: string): void {
    if (projectId) this.run('DELETE FROM scope_rules WHERE id = ? AND project_id = ?', id, projectId)
    else this.run('DELETE FROM scope_rules WHERE id = ?', id)
  }

  // ---- captured requests (metadata only, never response bodies) ----------

  saveRequests(projectId: string, reqs: NetworkRequest[]): void {
    if (!reqs.length) return
    this.tx(() => {
      const stmt = this.db.prepare(
        `INSERT OR REPLACE INTO requests
         (id, project_id, session_id, tab_id, method, url, host, status, resource_type, timestamp, data)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      for (const r of reqs) {
        const slim: NetworkRequest = {
          ...r,
          postData: r.postData
        }
        stmt.run(
          r.id, projectId, r.sessionId, r.tabId, r.method, r.url, r.host,
          r.response?.status ?? null, r.resourceType, r.timestamp, JSON.stringify(slim)
        )
      }
      let est = this.requestCountEstimate.get(projectId)
      if (est === undefined) {
        est = this.countRequests(projectId)
      } else {
        est += reqs.length
      }
      if (est > MAX_REQUESTS_PER_PROJECT) {
        const exact = this.countRequests(projectId)
        if (exact > MAX_REQUESTS_PER_PROJECT) {
          this.run(
            `DELETE FROM requests WHERE project_id = ? AND id IN (
               SELECT id FROM requests WHERE project_id = ? ORDER BY timestamp DESC LIMIT -1 OFFSET ?)`,
            projectId, projectId, MAX_REQUESTS_PER_PROJECT
          )
          est = MAX_REQUESTS_PER_PROJECT
        } else {
          est = exact
        }
      }
      this.requestCountEstimate.set(projectId, est)
    })
  }

  /** Most recent requests first-loaded, returned in chronological order. */
  listRequests(projectId: string, limit = 5000): NetworkRequest[] {
    const rows = this.all('SELECT data FROM requests WHERE project_id = ? ORDER BY timestamp DESC LIMIT ?', projectId, limit)
    const out: NetworkRequest[] = []
    for (let i = rows.length - 1; i >= 0; i--) {
      const parsed = safeJsonParse<NetworkRequest | null>(rows[i].data, null)
      if (parsed) out.push(parsed)
    }
    return out
  }

  countRequests(projectId: string): number {
    return this.all('SELECT COUNT(*) AS n FROM requests WHERE project_id = ?', projectId)[0].n as number
  }

  clearRequests(projectId: string, tabId?: string): void {
    this.tx(() => {
      this.clearResponseBodies(projectId, tabId)
      if (tabId) this.run('DELETE FROM requests WHERE project_id = ? AND tab_id = ?', projectId, tabId)
      else this.run('DELETE FROM requests WHERE project_id = ?', projectId)
    })
    if (tabId) this.requestCountEstimate.delete(projectId)
    else this.requestCountEstimate.set(projectId, 0)
  }

  // ---- disk-backed response bodies (optional per-project MB cap) ------------

  saveResponseBody(projectId: string, requestId: string, result: BodyResult, maxMb: number): void {
    if (maxMb <= 0) return
    const maxBytes = Math.max(0, Math.floor(maxMb * 1024 * 1024))
    const storedBytes = Buffer.byteLength(result.body, 'utf8')
    const maxSingle = Math.min(2 * 1024 * 1024, maxBytes)
    if (storedBytes === 0 || storedBytes > maxSingle) return
    this.tx(() => {
      this.run(
        `INSERT OR REPLACE INTO response_bodies (project_id, request_id, body, base64, size_bytes, truncated, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        projectId,
        requestId,
        result.body,
        result.base64Encoded ? 1 : 0,
        storedBytes,
        result.truncated ? 1 : 0,
        Date.now()
      )
      this.pruneResponseBodiesTx(projectId, maxBytes)
    })
  }

  getResponseBody(projectId: string, requestId: string): BodyResult | undefined {
    const row = this.all(
      'SELECT body, base64, size_bytes, truncated FROM response_bodies WHERE project_id = ? AND request_id = ?',
      projectId,
      requestId
    )[0]
    if (!row) return undefined
    const body = row.body as string
    const base64Encoded = !!row.base64
    const pad = base64Encoded ? (body.endsWith('==') ? 2 : body.endsWith('=') ? 1 : 0) : 0
    const size = base64Encoded ? Math.floor((body.length * 3) / 4) - pad : Number(row.size_bytes)
    return { body, base64Encoded, size, truncated: !!row.truncated }
  }

  listTextResponseBodies(
    projectId: string,
    limit = MAX_REQUESTS_PER_PROJECT,
    offset = 0
  ): Array<{ requestId: string; body: string }> {
    return this.all(
      'SELECT request_id, body FROM response_bodies WHERE project_id = ? AND base64 = 0 ORDER BY created_at DESC, rowid DESC LIMIT ? OFFSET ?',
      projectId,
      limit,
      offset
    ).map((r) => ({ requestId: r.request_id as string, body: r.body as string }))
  }

  responseBodyStats(projectId: string): { count: number; bytes: number } {
    const row = this.all('SELECT COUNT(*) AS n, COALESCE(SUM(size_bytes), 0) AS b FROM response_bodies WHERE project_id = ?', projectId)[0]
    return { count: Number(row?.n ?? 0), bytes: Number(row?.b ?? 0) }
  }

  clearResponseBodies(projectId: string, tabId?: string): void {
    if (tabId) {
      this.run(
        'DELETE FROM response_bodies WHERE project_id = ? AND request_id IN (SELECT id FROM requests WHERE project_id = ? AND tab_id = ?)',
        projectId,
        projectId,
        tabId
      )
    } else {
      this.run('DELETE FROM response_bodies WHERE project_id = ?', projectId)
    }
  }

  pruneResponseBodies(projectId: string, maxMb: number): void {
    const maxBytes = Math.max(0, Math.floor(maxMb * 1024 * 1024))
    if (maxBytes <= 0) {
      this.clearResponseBodies(projectId)
      return
    }
    this.tx(() => this.pruneResponseBodiesTx(projectId, maxBytes))
  }

  private pruneResponseBodiesTx(projectId: string, maxBytes: number): void {
    const row = this.all('SELECT COALESCE(SUM(size_bytes), 0) AS total FROM response_bodies WHERE project_id = ?', projectId)[0]
    let total = Number(row?.total ?? 0)
    if (total <= maxBytes) return
    const oldest = this.all(
      'SELECT request_id, size_bytes FROM response_bodies WHERE project_id = ? ORDER BY created_at ASC, rowid ASC',
      projectId
    )
    const del = this.db.prepare('DELETE FROM response_bodies WHERE project_id = ? AND request_id = ?')
    for (const r of oldest) {
      if (total <= maxBytes) break
      del.run(projectId, r.request_id as string)
      total -= Number(r.size_bytes)
    }
  }

  // ---- replay -------------------------------------------------------------

  listReplays(projectId: string): ReplayRequest[] {
    const out: ReplayRequest[] = []
    for (const r of this.all('SELECT * FROM replay_requests WHERE project_id = ? ORDER BY created_at, rowid', projectId)) {
      const request = safeJsonParse<ReplayRequestSnapshot | null>(r.request, null)
      if (!request) continue
      out.push({
        id: r.id as string,
        projectId: r.project_id as string,
        name: r.name as string,
        sourceRequestId: (r.source_request_id as string | null) ?? undefined,
        request,
        createdAt: r.created_at as number,
        updatedAt: r.updated_at as number
      })
    }
    return out
  }

  createReplay(projectId: string, name: string, request: ReplayRequestSnapshot, sourceRequestId?: string): ReplayRequest {
    const now = Date.now()
    const replay: ReplayRequest = { id: randomUUID(), projectId, name, sourceRequestId, request, createdAt: now, updatedAt: now }
    this.run(
      'INSERT INTO replay_requests (id, project_id, name, source_request_id, request, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      replay.id, projectId, name, sourceRequestId ?? null, JSON.stringify(request), now, now
    )
    return replay
  }

  updateReplay(id: string, patch: { name?: string; request?: ReplayRequestSnapshot }, projectId?: string): void {
    if (typeof patch.name !== 'string' && patch.request === undefined) return
    this.tx(() => {
      const now = Date.now()
      if (typeof patch.name === 'string') {
        if (projectId) this.run('UPDATE replay_requests SET name = ?, updated_at = ? WHERE id = ? AND project_id = ?', patch.name, now, id, projectId)
        else this.run('UPDATE replay_requests SET name = ?, updated_at = ? WHERE id = ?', patch.name, now, id)
      }
      if (patch.request !== undefined) {
        if (projectId) this.run('UPDATE replay_requests SET request = ?, updated_at = ? WHERE id = ? AND project_id = ?', JSON.stringify(patch.request), now, id, projectId)
        else this.run('UPDATE replay_requests SET request = ?, updated_at = ? WHERE id = ?', JSON.stringify(patch.request), now, id)
      }
    })
  }

  removeReplay(id: string, projectId?: string): void {
    if (projectId) this.run('DELETE FROM replay_requests WHERE id = ? AND project_id = ?', id, projectId)
    else this.run('DELETE FROM replay_requests WHERE id = ?', id)
  }

  /** Appends an attempt, assigning the next per-replay sequence number. Bodies are capped. */
  addAttempt(
    replayId: string,
    data: {
      request: ReplayRequestSnapshot
      response?: ReplayResponseSnapshot
      error?: string
      sentAt: number
      durationMs: number
      identity?: AttemptIdentity
      appliedRules?: string[]
    }
  ): ReplayAttempt {
    return this.tx(() => {
      const next = (this.all('SELECT MAX(number) AS n FROM replay_attempts WHERE replay_id = ?', replayId)[0].n as number | null) ?? 0
      const response = data.response ? capResponse(data.response) : undefined
      const appliedRules = data.appliedRules?.length ? data.appliedRules : undefined
      const attempt: ReplayAttempt = {
        id: randomUUID(),
        replayId,
        number: next + 1,
        request: data.request,
        response,
        error: data.error,
        sentAt: data.sentAt,
        durationMs: data.durationMs,
        ...(data.identity ? { identity: data.identity } : {}),
        ...(appliedRules ? { appliedRules } : {})
      }
      this.run(
        'INSERT INTO replay_attempts (id, replay_id, number, request, response, error, sent_at, duration_ms, identity, applied_rules) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        attempt.id, replayId, attempt.number, JSON.stringify(attempt.request),
        response ? JSON.stringify(response) : null, data.error ?? null, data.sentAt, data.durationMs,
        data.identity ? JSON.stringify(data.identity) : null,
        appliedRules ? JSON.stringify(appliedRules) : null
      )
      if (data.response) {
        this.run('UPDATE replay_attempts SET full_response = ? WHERE id = ?', JSON.stringify(capResponse(data.response, MAX_FULL_RESPONSE_BYTES)), attempt.id)
      }
      return attempt
    })
  }

  fullAttemptResponse(id: string): ReplayResponseSnapshot | undefined {
    const row = this.all('SELECT full_response, response FROM replay_attempts WHERE id = ?', id)[0]
    const raw = row?.full_response ?? row?.response
    return safeJsonParse<ReplayResponseSnapshot | undefined>(raw, undefined)
  }

  listAttempts(replayId: string, projectId?: string): ReplayAttempt[] {
    const rows = projectId
      ? this.all(
          'SELECT a.* FROM replay_attempts a JOIN replay_requests r ON r.id = a.replay_id WHERE a.replay_id = ? AND r.project_id = ? ORDER BY a.number',
          replayId,
          projectId
        )
      : this.all('SELECT * FROM replay_attempts WHERE replay_id = ? ORDER BY number', replayId)
    const out: ReplayAttempt[] = []
    for (const r of rows) {
      const request = safeJsonParse<ReplayRequestSnapshot | null>(r.request, null)
      if (!request) continue
      const response = safeJsonParse<ReplayResponseSnapshot | undefined>(r.response, undefined)
      const identity = safeJsonParse<AttemptIdentity | undefined>(r.identity, undefined)
      const appliedRules = safeJsonParse<string[] | undefined>(r.applied_rules, undefined)
      out.push({
        id: r.id as string,
        replayId: r.replay_id as string,
        number: r.number as number,
        request,
        response,
        error: (r.error as string | null) ?? undefined,
        sentAt: r.sent_at as number,
        durationMs: r.duration_ms as number,
        ...(identity ? { identity } : {}),
        ...(appliedRules ? { appliedRules } : {})
      })
    }
    return out
  }

  // ---- identity auth (last auth headers seen per identity + host) -----------

  saveSeenAuth(sessionId: string, host: string, headers: Header[], at: number): void {
    if (this.all('SELECT ephemeral FROM sessions WHERE id = ?', sessionId)[0]?.ephemeral) return
    this.tx(() => {
      for (const [name, value] of headers)
        this.run(
          'INSERT INTO identity_auth (session_id, host, name, value, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(session_id, host, name) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
          sessionId, host, name.toLowerCase(), value, at
        )
    })
  }

  /** All remembered auth headers of a project's identities, grouped by identity. */
  listSeenAuth(projectId: string): Map<string, SeenAuth[]> {
    const rows = this.all(
      'SELECT a.* FROM identity_auth a JOIN sessions s ON s.id = a.session_id WHERE s.project_id = ? ORDER BY a.updated_at',
      projectId
    )
    const out = new Map<string, Map<string, SeenAuth>>()
    for (const r of rows) {
      const bySession = out.get(r.session_id as string) ?? new Map<string, SeenAuth>()
      out.set(r.session_id as string, bySession)
      const host = r.host as string
      const rec = bySession.get(host) ?? { host, headers: [], updatedAt: 0 }
      rec.headers.push([r.name as string, r.value as string])
      rec.updatedAt = Math.max(rec.updatedAt, r.updated_at as number)
      bySession.set(host, rec)
    }
    return new Map([...out].map(([k, v]) => [k, [...v.values()]]))
  }

  removeSeenAuth(sessionId: string, host: string, name?: string): void {
    if (name) this.run('DELETE FROM identity_auth WHERE session_id = ? AND host = ? AND name = ?', sessionId, host, name.toLowerCase())
    else this.run('DELETE FROM identity_auth WHERE session_id = ? AND host = ?', sessionId, host)
  }

  clearSeenAuth(sessionId: string): void {
    this.run('DELETE FROM identity_auth WHERE session_id = ?', sessionId)
  }

  // ---- notebook ---------------------------------------------------------------

  listFindings(projectId: string): Finding[] {
    return this.all('SELECT * FROM findings WHERE project_id = ? ORDER BY updated_at DESC', projectId).map(toFinding)
  }

  getFinding(id: string): Finding | undefined {
    const row = this.all('SELECT * FROM findings WHERE id = ?', id)[0]
    return row ? toFinding(row) : undefined
  }

  createFinding(projectId: string, title: string, evidence: EvidenceInput[] = []): Finding {
    const now = Date.now()
    const f: Finding = {
      id: randomUUID(),
      projectId,
      title: title.trim() || 'Untitled finding',
      status: 'Investigating',
      notes: '',
      tags: [],
      evidence: evidence.map((e) => withEvidenceId(e, now)),
      createdAt: now,
      updatedAt: now
    }
    this.run(
      'INSERT INTO findings (id, project_id, title, status, notes, tags, evidence, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      f.id, projectId, f.title, f.status, f.notes, JSON.stringify(f.tags), JSON.stringify(f.evidence), now, now
    )
    return f
  }

  updateFinding(
    id: string,
    patch: Partial<
      Omit<Pick<Finding, 'title' | 'status' | 'severity' | 'cvssScore' | 'cvssVector' | 'cwe' | 'asset' | 'steps' | 'impact' | 'remediation' | 'notes' | 'tags'>, 'severity'> & {
        severity?: FindingSeverity | null
      }
    >,
    projectId?: string
  ): Finding | undefined {
    const f = this.getFinding(id)
    if (!f || (projectId && f.projectId !== projectId)) return undefined
    const severity: FindingSeverity | undefined =
      'severity' in patch
        ? patch.severity && (FINDING_SEVERITIES as readonly string[]).includes(patch.severity)
          ? patch.severity
          : undefined
        : f.severity
    const next: Finding = {
      ...f,
      title: typeof patch.title === 'string' ? patch.title.trim() || f.title : f.title,
      status: patch.status && (FINDING_STATUSES as readonly string[]).includes(patch.status) ? patch.status : f.status,
      severity,
      cvssScore:
        patch.cvssScore !== undefined
          ? typeof patch.cvssScore === 'number' && Number.isFinite(patch.cvssScore) && patch.cvssScore >= 0 && patch.cvssScore <= 10
            ? patch.cvssScore
            : undefined
          : f.cvssScore,
      cvssVector: typeof patch.cvssVector === 'string' ? patch.cvssVector : patch.cvssVector === undefined ? f.cvssVector : undefined,
      cwe: typeof patch.cwe === 'string' ? patch.cwe : patch.cwe === undefined ? f.cwe : undefined,
      asset: typeof patch.asset === 'string' ? patch.asset : patch.asset === undefined ? f.asset : undefined,
      steps: typeof patch.steps === 'string' ? patch.steps : patch.steps === undefined ? f.steps : undefined,
      impact: typeof patch.impact === 'string' ? patch.impact : patch.impact === undefined ? f.impact : undefined,
      remediation: typeof patch.remediation === 'string' ? patch.remediation : patch.remediation === undefined ? f.remediation : undefined,
      notes: typeof patch.notes === 'string' ? patch.notes : f.notes,
      tags: Array.isArray(patch.tags) ? [...new Set(patch.tags.filter((t): t is string => typeof t === 'string').map((t) => t.trim()).filter(Boolean))] : f.tags,
      updatedAt: Date.now()
    }
    const meta = {
      severity: next.severity,
      cvssScore: next.cvssScore,
      cvssVector: next.cvssVector,
      cwe: next.cwe,
      asset: next.asset,
      steps: next.steps,
      impact: next.impact,
      remediation: next.remediation
    }
    this.run(
      'UPDATE findings SET title = ?, status = ?, notes = ?, tags = ?, report_meta = ?, updated_at = ? WHERE id = ? AND project_id = ?',
      next.title,
      next.status,
      next.notes,
      JSON.stringify(next.tags),
      JSON.stringify(meta),
      next.updatedAt,
      id,
      f.projectId
    )
    return next
  }

  addEvidence(id: string, input: EvidenceInput, projectId?: string): Finding | undefined {
    const f = this.getFinding(id)
    if (!f || (projectId && f.projectId !== projectId)) return undefined
    const now = Date.now()
    const evidence = [...f.evidence, withEvidenceId(input, now)]
    this.run('UPDATE findings SET evidence = ?, updated_at = ? WHERE id = ? AND project_id = ?', JSON.stringify(evidence), now, id, f.projectId)
    return { ...f, evidence, updatedAt: now }
  }

  removeEvidence(id: string, evidenceId: string, projectId?: string): Finding | undefined {
    const f = this.getFinding(id)
    if (!f || (projectId && f.projectId !== projectId)) return undefined
    const now = Date.now()
    const evidence = f.evidence.filter((e) => e.id !== evidenceId)
    this.run('UPDATE findings SET evidence = ?, updated_at = ? WHERE id = ? AND project_id = ?', JSON.stringify(evidence), now, id, f.projectId)
    return { ...f, evidence, updatedAt: now }
  }

  removeFinding(id: string, projectId?: string): void {
    if (projectId) this.run('DELETE FROM findings WHERE id = ? AND project_id = ?', id, projectId)
    else this.run('DELETE FROM findings WHERE id = ?', id)
  }

  // ---- notes --------------------------------------------------------------

  listNotes(projectId: string): Note[] {
    return this.all('SELECT * FROM notes WHERE project_id = ? ORDER BY updated_at DESC', projectId).map(toNote)
  }

  getNote(id: string): Note | undefined {
    const row = this.all('SELECT * FROM notes WHERE id = ?', id)[0]
    return row ? toNote(row) : undefined
  }

  createNote(projectId: string, title: string, links: NoteLinkInput[] = []): Note {
    const now = Date.now()
    const note: Note = {
      id: randomUUID(),
      projectId,
      title: title.trim() || 'Untitled note',
      body: '',
      links: links.map((l) => withLinkId(l, now)),
      createdAt: now,
      updatedAt: now
    }
    this.run(
      'INSERT INTO notes (id, project_id, title, body, links, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      note.id, projectId, note.title, note.body, JSON.stringify(note.links), now, now
    )
    return note
  }

  updateNote(id: string, patch: Partial<Pick<Note, 'title' | 'body'>>, projectId?: string): Note | undefined {
    const n = this.getNote(id)
    if (!n || (projectId && n.projectId !== projectId)) return undefined
    const now = Date.now()
    const next: Note = {
      ...n,
      title: typeof patch.title === 'string' ? patch.title : n.title,
      body: typeof patch.body === 'string' ? patch.body : n.body,
      updatedAt: now
    }
    this.run('UPDATE notes SET title = ?, body = ?, updated_at = ? WHERE id = ? AND project_id = ?', next.title, next.body, now, id, n.projectId)
    return next
  }

  addNoteLink(id: string, input: NoteLinkInput, projectId?: string): Note | undefined {
    const n = this.getNote(id)
    if (!n || (projectId && n.projectId !== projectId)) return undefined
    const now = Date.now()
    const links = [...n.links, withLinkId(input, now)]
    this.run('UPDATE notes SET links = ?, updated_at = ? WHERE id = ? AND project_id = ?', JSON.stringify(links), now, id, n.projectId)
    return { ...n, links, updatedAt: now }
  }

  removeNoteLink(id: string, linkId: string, projectId?: string): Note | undefined {
    const n = this.getNote(id)
    if (!n || (projectId && n.projectId !== projectId)) return undefined
    const now = Date.now()
    const links = n.links.filter((l) => l.id !== linkId)
    this.run('UPDATE notes SET links = ?, updated_at = ? WHERE id = ? AND project_id = ?', JSON.stringify(links), now, id, n.projectId)
    return { ...n, links, updatedAt: now }
  }

  removeNote(id: string, projectId?: string): void {
    if (projectId) this.run('DELETE FROM notes WHERE id = ? AND project_id = ?', id, projectId)
    else this.run('DELETE FROM notes WHERE id = ?', id)
  }
}

function withLinkId(l: NoteLinkInput, at: number): NoteLink {
  return { ...l, id: randomUUID(), addedAt: at } as NoteLink
}

function toNote(r: Row): Note {
  return {
    id: r.id as string,
    projectId: r.project_id as string,
    title: r.title as string,
    body: r.body as string,
    links: safeJsonParse<NoteLink[]>(r.links, []),
    createdAt: r.created_at as number,
    updatedAt: r.updated_at as number
  }
}

function toSequence(r: Row): Sequence {
  const options = safeJsonParse<SequenceOptions>(r.options, { cookieJar: true, followRedirects: false })
  return {
    id: r.id as string,
    projectId: r.project_id as string,
    name: r.name as string,
    steps: sanitizeSteps(safeJsonParse(r.steps, [])),
    options,
    createdAt: r.created_at as number,
    updatedAt: r.updated_at as number
  }
}

function withEvidenceId(e: EvidenceInput, at: number): Evidence {
  return { ...e, id: randomUUID(), addedAt: at } as Evidence
}

function toFinding(r: Row): Finding {
  const meta = safeJsonParse<Record<string, unknown>>(r.report_meta, {})
  return {
    id: r.id as string,
    projectId: r.project_id as string,
    title: r.title as string,
    status: r.status as FindingStatus,
    ...(typeof meta.severity === 'string' ? { severity: meta.severity as FindingSeverity } : {}),
    ...(typeof meta.cvssScore === 'number' ? { cvssScore: meta.cvssScore } : {}),
    ...(typeof meta.cvssVector === 'string' ? { cvssVector: meta.cvssVector } : {}),
    ...(typeof meta.cwe === 'string' ? { cwe: meta.cwe } : {}),
    ...(typeof meta.asset === 'string' ? { asset: meta.asset } : {}),
    ...(typeof meta.steps === 'string' ? { steps: meta.steps } : {}),
    ...(typeof meta.impact === 'string' ? { impact: meta.impact } : {}),
    ...(typeof meta.remediation === 'string' ? { remediation: meta.remediation } : {}),
    notes: r.notes as string,
    tags: safeJsonParse<string[]>(r.tags, []),
    evidence: safeJsonParse<Evidence[]>(r.evidence, []),
    createdAt: r.created_at as number,
    updatedAt: r.updated_at as number
  }
}

function capResponse(r: ReplayResponseSnapshot, maxBytes = MAX_STORED_BODY_BYTES): ReplayResponseSnapshot {
  const binary = r.bodyBase64 !== undefined ? Buffer.from(r.bodyBase64, 'base64') : undefined
  const bytes = binary ?? Buffer.from(r.body)
  const bodyHash = r.bodyHash ?? (!r.truncated && !r.body.startsWith('[binary content,') ? createHash('sha256').update(bytes).digest('hex') : undefined)
  if (bytes.length <= maxBytes) return { ...r, bodyHash }
  return { ...r, bodyHash, ...(binary ? { bodyBase64: bytes.subarray(0, maxBytes).toString('base64') } : { body: bytes.subarray(0, maxBytes).toString('utf8') }), truncated: true }
}

function toProject(r: Row): Project {
  return { id: r.id as string, name: r.name as string, createdAt: r.created_at as number, updatedAt: r.updated_at as number }
}

function toSession(r: Row): BrowserSession {
  return {
    id: r.id as string,
    projectId: r.project_id as string,
    name: r.name as string,
    color: r.color as string,
    ephemeral: !!r.ephemeral,
    createdAt: r.created_at as number
  }
}
