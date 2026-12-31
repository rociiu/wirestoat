import { describe, expect, it } from 'vitest'
import { WirestoatDb } from '../src/main/db/database'
import { Workspace } from '../src/main/workspace'

const make = () => new Workspace(new WirestoatDb(':memory:'))

describe('Workspace', () => {
  it('bootstraps a first project with a Default session', () => {
    const w = make()
    expect(w.project.name).toBe('My First Project')
    expect(w.sessions.map((s) => s.name)).toEqual(['Default'])
    expect(w.defaultSession().ephemeral).toBe(false)
  })

  it('reopens the last project and keeps projects isolated', () => {
    const db = new WirestoatDb(':memory:')
    const w = new Workspace(db)
    const first = w.project.id
    w.addScope('*.example.com', 'include')
    w.addSession('User A', false)
    w.create('API Research')
    expect(w.project.name).toBe('API Research')
    expect(w.scope).toEqual([])
    expect(w.sessions).toHaveLength(1)
    w.open(first)
    expect(w.scope.map((r) => r.pattern)).toEqual(['*.example.com'])
    expect(w.sessions.map((s) => s.name)).toEqual(['Default', 'User A'])
    expect(new Workspace(db).project.id).toBe(first) // last opened project is restored
  })

  it('normalises and de-duplicates scope rules', () => {
    const w = make()
    w.addScope('  API.Example.com  ', 'include')
    w.addScope('api.example.com', 'include')
    w.addScope('HTTPS://API.Example.com/path', 'include')
    w.addScope('   ', 'include')
    w.addScope('api.example.com', 'exclude')
    expect(w.scope.map((r) => `${r.kind}:${r.pattern}`)).toEqual([
      'include:api.example.com',
      'include:https://api.example.com/path',
      'exclude:api.example.com'
    ])
    w.updateScope({ ...w.scope[0], enabled: false })
    expect(w.scope[0].enabled).toBe(false)
    w.removeScope(w.scope[0].id)
    expect(w.scope).toHaveLength(2)
  })

  it('never removes the last session and can delete a project', () => {
    const w = make()
    const only = w.sessions[0].id
    w.removeSession(only)
    expect(w.sessions).toHaveLength(1)
    const extra = w.addSession('Anonymous', true)
    w.removeSession(extra.id)
    expect(w.sessions).toHaveLength(1)
    const removedId = w.project.id
    w.create('Second')
    w.remove(w.project.id)
    expect(w.project.id).toBe(removedId)
  })

  it('scopes updates and deletes by projectId so one project cannot modify or delete another project’s records', () => {
    const db = new WirestoatDb(':memory:')
    try {
      const pA = db.createProject('Project A')
      const pB = db.createProject('Project B')
      const scopeA = db.addScopeRule(pA.id, 'a.test', 'include')
      const repA = db.createReplay(pA.id, 'Req A', { method: 'GET', url: 'https://a.test/', headers: [], body: '' })
      db.addAttempt(repA.id, { request: repA.request, sentAt: 1, durationMs: 1 })
      const findingA = db.createFinding(pA.id, 'Finding A')
      const noteA = db.createNote(pA.id, 'Note A')
      const seqA = db.createSequence(pA.id, 'Seq A')

      // Attempting mutations scoped to pB must be no-ops / undefined
      db.updateScopeRule({ ...scopeA, pattern: 'evil.test' }, pB.id)
      db.removeScopeRule(scopeA.id, pB.id)
      expect(db.listScope(pA.id)[0].pattern).toBe('a.test')

      db.updateReplay(repA.id, { name: 'Hacked' }, pB.id)
      db.removeReplay(repA.id, pB.id)
      expect(db.listReplays(pA.id)[0].name).toBe('Req A')
      expect(db.listAttempts(repA.id, pB.id)).toEqual([])
      expect(db.listAttempts(repA.id, pA.id)).toHaveLength(1)

      expect(db.updateFinding(findingA.id, { title: 'Hacked' }, pB.id)).toBeUndefined()
      db.removeFinding(findingA.id, pB.id)
      expect(db.getFinding(findingA.id)?.title).toBe('Finding A')

      expect(db.updateNote(noteA.id, { title: 'Hacked' }, pB.id)).toBeUndefined()
      db.removeNote(noteA.id, pB.id)
      expect(db.getNote(noteA.id)?.title).toBe('Note A')

      expect(db.updateSequence(seqA.id, { name: 'Hacked' }, pB.id)).toBeUndefined()
      db.removeSequence(seqA.id, pB.id)
      expect(db.getSequence(seqA.id)?.name).toBe('Seq A')
    } finally {
      db.close()
    }
  })
})
