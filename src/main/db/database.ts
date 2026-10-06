import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { randomUUID, createHash } from 'node:crypto'
import type { SeenAuth } from '@shared/identity'
import type {
  AttemptIdentity,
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
import { remapExport, sanitizeExport, EXPORT_VERSION, type ProjectExport } from '@shared/transfer'
import { sanitizeSteps } from '@shared/sequence'
import type { Sequence, SequenceStep } from '@shared/types'
import { FINDING_STATUSES, MAX_STORED_BODY_BYTES } from '@shared/types'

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
`

/** Keep at most this many captured requests per project; oldest are pruned. */
export const MAX_REQUESTS_PER_PROJECT = 20_000
/** Keep at most this many Intruder runs per project; oldest are pruned. */
export const MAX_INTRUDER_RUNS = 50

export const SESSION_COLORS = ['#5b8def', '#e5a04b', '#4fb286', '#c678dd', '#e06c75', '#56b6c2']

type Row = Record<string, SQLInputValue | unknown>

export class TracebitDb {
  private db: DatabaseSync

  constructor(path: string) {
    this.db = new DatabaseSync(path)
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA synchronous = NORMAL;')
    this.db.exec(SCHEMA)
    this.migrate()
    // Older releases persisted credentials for in-memory browser partitions.
    this.db.exec('DELETE FROM identity_auth WHERE session_id IN (SELECT id FROM sessions WHERE ephemeral = 1)')
  }

  /** Additive column migrations for databases created by older versions. */
  private migrate(): void {
    const cols = new Set(this.all('PRAGMA table_info(replay_attempts)').map((r) => r.name as string))
    if (!cols.has('identity')) this.db.exec('ALTER TABLE replay_attempts ADD COLUMN identity TEXT')
    if (!cols.has('full_response')) this.db.exec('ALTER TABLE replay_attempts ADD COLUMN full_response TEXT')
    if (!this.getMeta('complete-request-bodies')) {
      // Old bodies at the old limit may have been silently shortened. Fail closed.
      for (const row of this.all('SELECT id, data FROM requests')) {
        const r = JSON.parse(row.data as string) as NetworkRequest
        if (r.postData?.length === 32 * 1024) {
          r.postDataTruncated = true
          this.run('UPDATE requests SET data = ? WHERE id = ?', JSON.stringify(r), row.id as string)
        }
      }
      this.setMeta('complete-request-bodies', '1')
    }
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
    this.run('DELETE FROM projects WHERE id = ?', id)
    this.run('DELETE FROM meta WHERE key = ?', `env:${id}`)
    this.run('DELETE FROM meta WHERE key = ?', `rules:${id}`)
    this.run('DELETE FROM meta WHERE key = ?', `sites:${id}`)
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
    const seq: Sequence = { id: randomUUID(), projectId, name: name.trim() || 'New sequence', steps: [], createdAt: now, updatedAt: now }
    this.run('INSERT INTO sequences (id, project_id, name, steps, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)', seq.id, projectId, seq.name, '[]', now, now)
    return seq
  }

  updateSequence(id: string, patch: { name?: string; steps?: SequenceStep[] }): Sequence | undefined {
    const seq = this.getSequence(id)
    if (!seq) return undefined
    const next: Sequence = {
      ...seq,
      name: patch.name !== undefined ? patch.name.trim() || seq.name : seq.name,
      steps: patch.steps !== undefined ? sanitizeSteps(patch.steps) : seq.steps,
      updatedAt: Date.now()
    }
    this.run('UPDATE sequences SET name = ?, steps = ?, updated_at = ? WHERE id = ?', next.name, JSON.stringify(next.steps), next.updatedAt, id)
    return next
  }

  removeSequence(id: string): void {
    this.run('DELETE FROM sequences WHERE id = ?', id)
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
      sequences: this.listSequences(projectId)
    }
  }

  /** Create a new project from an export document, regenerating every id. Returns the new project. */
  importProject(raw: unknown): Project {
    const doc = sanitizeExport(raw)
    if (!doc) throw new Error('This file is not a Tracebit project export (or is from a newer version).')
    const id = randomUUID()
    const d = remapExport(doc, id, () => randomUUID())
    const now = Date.now()
    const project: Project = { id, name: `${d.name} (imported)`.slice(0, 200), createdAt: now, updatedAt: now }
    this.tx(() => {
      this.run('INSERT INTO projects (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)', project.id, project.name, now, now)
      const sessions = d.sessions.length
        ? d.sessions
        : [{ id: randomUUID(), projectId: id, name: 'Default', color: SESSION_COLORS[0], ephemeral: false, createdAt: now }]
      for (const s of sessions)
        this.run('INSERT INTO sessions (id, project_id, name, color, ephemeral, created_at) VALUES (?, ?, ?, ?, ?, ?)', s.id, id, s.name, s.color, s.ephemeral ? 1 : 0, s.createdAt)
      for (const r of d.scope)
        this.run('INSERT INTO scope_rules (id, project_id, pattern, kind, enabled) VALUES (?, ?, ?, ?, ?)', r.id, id, r.pattern, r.kind, r.enabled ? 1 : 0)
      const reqStmt = this.db.prepare(
        'INSERT OR REPLACE INTO requests (id, project_id, session_id, tab_id, method, url, host, status, resource_type, timestamp, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      for (const r of d.requests)
        reqStmt.run(r.id, id, r.sessionId, r.tabId, r.method, r.url, r.host, r.response?.status ?? null, r.resourceType, r.timestamp, JSON.stringify(r))
      for (const r of d.replays)
        this.run('INSERT INTO replay_requests (id, project_id, name, source_request_id, request, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)', r.id, id, r.name, r.sourceRequestId ?? null, JSON.stringify(r.request), r.createdAt, r.updatedAt)
      for (const a of d.attempts)
        this.run('INSERT INTO replay_attempts (id, replay_id, number, request, response, error, sent_at, duration_ms, identity, full_response) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', a.id, a.replayId, a.number, JSON.stringify(a.request), a.response ? JSON.stringify(capResponse(a.response)) : null, a.error ?? null, a.sentAt, a.durationMs, a.identity ? JSON.stringify(a.identity) : null, a.response ? JSON.stringify(a.response) : null)
      for (const f of d.findings)
        this.run('INSERT INTO findings (id, project_id, title, status, notes, tags, evidence, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', f.id, id, f.title, f.status, f.notes, JSON.stringify(f.tags), JSON.stringify(f.evidence), f.createdAt, f.updatedAt)
      for (const n of d.notes)
        this.run('INSERT INTO notes (id, project_id, title, body, links, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)', n.id, id, n.title, n.body, JSON.stringify(n.links), n.createdAt, n.updatedAt)
      for (const run of d.intruderRuns)
        this.run('INSERT INTO intruder_runs (id, project_id, replay_id, name, status, config, results, count, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', run.id, id, run.replayId, run.name, run.status, JSON.stringify(run.config), JSON.stringify(run.results), run.results.length, run.createdAt)
      for (const seq of d.sequences)
        this.run('INSERT INTO sequences (id, project_id, name, steps, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)', seq.id, id, seq.name, JSON.stringify(seq.steps), seq.createdAt, seq.updatedAt)
      if (d.env.length) this.setMeta(`env:${id}`, JSON.stringify(d.env))
      if (d.rules.length) this.setMeta(`rules:${id}`, JSON.stringify(d.rules))
      if (Object.keys(d.siteStatus).length) this.setMeta(`sites:${id}`, JSON.stringify(d.siteStatus))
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
        mode: (JSON.parse(r.config as string) as IntruderConfig).mode,
        count: Number(r.count),
        createdAt: Number(r.created_at)
      })
    )
  }

  getIntruderRun(id: string): IntruderRun | undefined {
    const row = this.all('SELECT * FROM intruder_runs WHERE id = ?', id)[0]
    if (!row) return undefined
    return {
      id: row.id as string,
      projectId: row.project_id as string,
      replayId: (row.replay_id as string) || null,
      name: row.name as string,
      status: row.status as IntruderRun['status'],
      config: JSON.parse(row.config as string) as IntruderConfig,
      results: JSON.parse(row.results as string) as IntruderResult[],
      createdAt: Number(row.created_at)
    }
  }

  /** Persist a finished run, then prune to the most recent {@link MAX_INTRUDER_RUNS} per project. */
  saveIntruderRun(run: Omit<IntruderRun, 'createdAt'> & { createdAt?: number }): IntruderRun {
    const createdAt = run.createdAt ?? Date.now()
    this.run(
      'INSERT INTO intruder_runs (id, project_id, replay_id, name, status, config, results, count, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      run.id, run.projectId, run.replayId, run.name, run.status, JSON.stringify(run.config), JSON.stringify(run.results), run.results.length, createdAt
    )
    this.run(
      `DELETE FROM intruder_runs WHERE project_id = ? AND id NOT IN (
         SELECT id FROM intruder_runs WHERE project_id = ? ORDER BY created_at DESC LIMIT ?
       )`,
      run.projectId, run.projectId, MAX_INTRUDER_RUNS
    )
    return { ...run, createdAt }
  }

  removeIntruderRun(id: string): void {
    this.run('DELETE FROM intruder_runs WHERE id = ?', id)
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

  removeSession(id: string): void {
    this.run('DELETE FROM sessions WHERE id = ?', id)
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

  updateScopeRule(rule: ScopeRule): void {
    this.run('UPDATE scope_rules SET pattern = ?, kind = ?, enabled = ? WHERE id = ?', rule.pattern, rule.kind, rule.enabled ? 1 : 0, rule.id)
  }

  removeScopeRule(id: string): void {
    this.run('DELETE FROM scope_rules WHERE id = ?', id)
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
      this.run(
        `DELETE FROM requests WHERE project_id = ? AND id IN (
           SELECT id FROM requests WHERE project_id = ? ORDER BY timestamp DESC LIMIT -1 OFFSET ?)`,
        projectId, projectId, MAX_REQUESTS_PER_PROJECT
      )
    })
  }

  /** Most recent requests first-loaded, returned in chronological order. */
  listRequests(projectId: string, limit = 5000): NetworkRequest[] {
    const rows = this.all('SELECT data FROM requests WHERE project_id = ? ORDER BY timestamp DESC LIMIT ?', projectId, limit)
    return rows.reverse().map((r) => JSON.parse(r.data as string) as NetworkRequest)
  }

  countRequests(projectId: string): number {
    return this.all('SELECT COUNT(*) AS n FROM requests WHERE project_id = ?', projectId)[0].n as number
  }

  clearRequests(projectId: string, tabId?: string): void {
    if (tabId) this.run('DELETE FROM requests WHERE project_id = ? AND tab_id = ?', projectId, tabId)
    else this.run('DELETE FROM requests WHERE project_id = ?', projectId)
  }

  // ---- replay -------------------------------------------------------------

  listReplays(projectId: string): ReplayRequest[] {
    return this.all('SELECT * FROM replay_requests WHERE project_id = ? ORDER BY created_at, rowid', projectId).map((r) => ({
      id: r.id as string,
      projectId: r.project_id as string,
      name: r.name as string,
      sourceRequestId: (r.source_request_id as string | null) ?? undefined,
      request: JSON.parse(r.request as string) as ReplayRequestSnapshot,
      createdAt: r.created_at as number,
      updatedAt: r.updated_at as number
    }))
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

  updateReplay(id: string, patch: { name?: string; request?: ReplayRequestSnapshot }): void {
    if (patch.name !== undefined) this.run('UPDATE replay_requests SET name = ?, updated_at = ? WHERE id = ?', patch.name, Date.now(), id)
    if (patch.request !== undefined) this.run('UPDATE replay_requests SET request = ?, updated_at = ? WHERE id = ?', JSON.stringify(patch.request), Date.now(), id)
  }

  removeReplay(id: string): void {
    this.run('DELETE FROM replay_requests WHERE id = ?', id)
  }

  /** Appends an attempt, assigning the next per-replay sequence number. Bodies are capped. */
  addAttempt(
    replayId: string,
    data: { request: ReplayRequestSnapshot; response?: ReplayResponseSnapshot; error?: string; sentAt: number; durationMs: number; identity?: AttemptIdentity }
  ): ReplayAttempt {
    return this.tx(() => {
      const next = (this.all('SELECT MAX(number) AS n FROM replay_attempts WHERE replay_id = ?', replayId)[0].n as number | null) ?? 0
      const response = data.response ? capResponse(data.response) : undefined
      const attempt: ReplayAttempt = {
        id: randomUUID(),
        replayId,
        number: next + 1,
        request: data.request,
        response,
        error: data.error,
        sentAt: data.sentAt,
        durationMs: data.durationMs,
        ...(data.identity ? { identity: data.identity } : {})
      }
      this.run(
        'INSERT INTO replay_attempts (id, replay_id, number, request, response, error, sent_at, duration_ms, identity) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        attempt.id, replayId, attempt.number, JSON.stringify(attempt.request),
        response ? JSON.stringify(response) : null, data.error ?? null, data.sentAt, data.durationMs,
        data.identity ? JSON.stringify(data.identity) : null
      )
      if (data.response) this.run('UPDATE replay_attempts SET full_response = ? WHERE id = ?', JSON.stringify(data.response), attempt.id)
      return attempt
    })
  }

  fullAttemptResponse(id: string): ReplayResponseSnapshot | undefined {
    const row = this.all('SELECT full_response, response FROM replay_attempts WHERE id = ?', id)[0]
    const raw = row?.full_response ?? row?.response
    return raw ? JSON.parse(raw as string) as ReplayResponseSnapshot : undefined
  }

  listAttempts(replayId: string): ReplayAttempt[] {
    return this.all('SELECT * FROM replay_attempts WHERE replay_id = ? ORDER BY number', replayId).map((r) => ({
      id: r.id as string,
      replayId: r.replay_id as string,
      number: r.number as number,
      request: JSON.parse(r.request as string) as ReplayRequestSnapshot,
      response: r.response ? (JSON.parse(r.response as string) as ReplayResponseSnapshot) : undefined,
      error: (r.error as string | null) ?? undefined,
      sentAt: r.sent_at as number,
      durationMs: r.duration_ms as number,
      ...(r.identity ? { identity: JSON.parse(r.identity as string) as AttemptIdentity } : {})
    }))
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

  updateFinding(id: string, patch: Partial<Pick<Finding, 'title' | 'status' | 'notes' | 'tags'>>): Finding | undefined {
    const f = this.getFinding(id)
    if (!f) return undefined
    const next: Finding = {
      ...f,
      title: patch.title !== undefined ? patch.title.trim() || f.title : f.title,
      status: patch.status && (FINDING_STATUSES as readonly string[]).includes(patch.status) ? patch.status : f.status,
      notes: patch.notes ?? f.notes,
      tags: patch.tags ? [...new Set(patch.tags.map((t) => t.trim()).filter(Boolean))] : f.tags,
      updatedAt: Date.now()
    }
    this.run('UPDATE findings SET title = ?, status = ?, notes = ?, tags = ?, updated_at = ? WHERE id = ?', next.title, next.status, next.notes, JSON.stringify(next.tags), next.updatedAt, id)
    return next
  }

  addEvidence(id: string, input: EvidenceInput): Finding | undefined {
    const f = this.getFinding(id)
    if (!f) return undefined
    const now = Date.now()
    const evidence = [...f.evidence, withEvidenceId(input, now)]
    this.run('UPDATE findings SET evidence = ?, updated_at = ? WHERE id = ?', JSON.stringify(evidence), now, id)
    return { ...f, evidence, updatedAt: now }
  }

  removeEvidence(id: string, evidenceId: string): Finding | undefined {
    const f = this.getFinding(id)
    if (!f) return undefined
    const now = Date.now()
    const evidence = f.evidence.filter((e) => e.id !== evidenceId)
    this.run('UPDATE findings SET evidence = ?, updated_at = ? WHERE id = ?', JSON.stringify(evidence), now, id)
    return { ...f, evidence, updatedAt: now }
  }

  removeFinding(id: string): void {
    this.run('DELETE FROM findings WHERE id = ?', id)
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

  updateNote(id: string, patch: Partial<Pick<Note, 'title' | 'body'>>): Note | undefined {
    const n = this.getNote(id)
    if (!n) return undefined
    const now = Date.now()
    const next: Note = { ...n, title: patch.title ?? n.title, body: patch.body ?? n.body, updatedAt: now }
    this.run('UPDATE notes SET title = ?, body = ?, updated_at = ? WHERE id = ?', next.title, next.body, now, id)
    return next
  }

  addNoteLink(id: string, input: NoteLinkInput): Note | undefined {
    const n = this.getNote(id)
    if (!n) return undefined
    const now = Date.now()
    const links = [...n.links, withLinkId(input, now)]
    this.run('UPDATE notes SET links = ?, updated_at = ? WHERE id = ?', JSON.stringify(links), now, id)
    return { ...n, links, updatedAt: now }
  }

  removeNoteLink(id: string, linkId: string): Note | undefined {
    const n = this.getNote(id)
    if (!n) return undefined
    const now = Date.now()
    const links = n.links.filter((l) => l.id !== linkId)
    this.run('UPDATE notes SET links = ?, updated_at = ? WHERE id = ?', JSON.stringify(links), now, id)
    return { ...n, links, updatedAt: now }
  }

  removeNote(id: string): void {
    this.run('DELETE FROM notes WHERE id = ?', id)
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
    links: JSON.parse(r.links as string) as NoteLink[],
    createdAt: r.created_at as number,
    updatedAt: r.updated_at as number
  }
}

function toSequence(r: Row): Sequence {
  return {
    id: r.id as string,
    projectId: r.project_id as string,
    name: r.name as string,
    steps: sanitizeSteps(JSON.parse(r.steps as string)),
    createdAt: r.created_at as number,
    updatedAt: r.updated_at as number
  }
}

function withEvidenceId(e: EvidenceInput, at: number): Evidence {
  return { ...e, id: randomUUID(), addedAt: at } as Evidence
}

function toFinding(r: Row): Finding {
  return {
    id: r.id as string,
    projectId: r.project_id as string,
    title: r.title as string,
    status: r.status as FindingStatus,
    notes: r.notes as string,
    tags: JSON.parse(r.tags as string) as string[],
    evidence: JSON.parse(r.evidence as string) as Evidence[],
    createdAt: r.created_at as number,
    updatedAt: r.updated_at as number
  }
}

function capResponse(r: ReplayResponseSnapshot): ReplayResponseSnapshot {
  const binary = r.bodyBase64 !== undefined ? Buffer.from(r.bodyBase64, 'base64') : undefined
  const bytes = binary ?? Buffer.from(r.body)
  const bodyHash = r.bodyHash ?? (!r.truncated && !r.body.startsWith('[binary content,') ? createHash('sha256').update(bytes).digest('hex') : undefined)
  if (bytes.length <= MAX_STORED_BODY_BYTES) return { ...r, bodyHash }
  return { ...r, bodyHash, ...(binary ? { bodyBase64: bytes.subarray(0, MAX_STORED_BODY_BYTES).toString('base64') } : { body: bytes.subarray(0, MAX_STORED_BODY_BYTES).toString('utf8') }), truncated: true }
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
