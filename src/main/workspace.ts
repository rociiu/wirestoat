import type { BrowserSession, Project, ScopeRule } from '@shared/types'
import { normalizeScopePattern } from '@shared/scope'
import { WirestoatDb } from './db/database'

/** The currently open project and its sessions / scope. Thin layer over the DB. */
export class Workspace {
  project!: Project
  sessions: BrowserSession[] = []
  scope: ScopeRule[] = []

  constructor(readonly db: WirestoatDb) {
    const lastId = db.getMeta('lastProjectId')
    const project = (lastId && db.getProject(lastId)) || db.listProjects()[0] || db.createProject('My First Project')
    this.load(project)
  }

  private load(project: Project): void {
    this.project = project
    this.sessions = this.db.listSessions(project.id)
    if (!this.sessions.length) this.sessions = [this.db.createSession(project.id, 'Default', false)]
    this.scope = this.db.listScope(project.id)
    this.db.setMeta('lastProjectId', project.id)
    this.db.touchProject(project.id)
  }

  listProjects(): Project[] {
    return this.db.listProjects()
  }

  open(id: string): void {
    const p = this.db.getProject(id)
    if (p) this.load(p)
  }

  create(name: string): void {
    this.load(this.db.createProject(name))
  }

  remove(id: string): void {
    this.db.removeProject(id)
    if (id === this.project.id) this.load(this.db.listProjects()[0] ?? this.db.createProject('My First Project'))
  }

  defaultSession(): BrowserSession {
    return this.sessions[0]
  }

  session(id: string): BrowserSession | undefined {
    return this.sessions.find((s) => s.id === id)
  }

  addSession(name: string, ephemeral: boolean): BrowserSession {
    const s = this.db.createSession(this.project.id, name, ephemeral)
    this.sessions = [...this.sessions, s]
    return s
  }

  renameSession(id: string, name: string): BrowserSession | undefined {
    const updated = this.db.renameSession(id, name, this.project.id)
    if (!updated) return undefined
    this.sessions = this.sessions.map((s) => (s.id === id ? updated : s))
    return updated
  }

  removeSession(id: string): void {
    if (this.sessions.length <= 1) return
    this.db.removeSession(id, this.project.id)
    this.sessions = this.sessions.filter((s) => s.id !== id)
  }

  addScope(pattern: string, kind: 'include' | 'exclude'): void {
    const p = normalizeScopePattern(pattern)
    if (!p || this.scope.some((r) => r.pattern === p && r.kind === kind)) return
    this.db.addScopeRule(this.project.id, p, kind)
    this.scope = this.db.listScope(this.project.id)
  }

  updateScope(rule: ScopeRule): void {
    const pattern = normalizeScopePattern(rule.pattern)
    if (!pattern) return
    this.db.updateScopeRule({ ...rule, projectId: this.project.id, pattern }, this.project.id)
    this.scope = this.db.listScope(this.project.id)
  }

  removeScope(id: string): void {
    this.db.removeScopeRule(id, this.project.id)
    this.scope = this.db.listScope(this.project.id)
  }
}
