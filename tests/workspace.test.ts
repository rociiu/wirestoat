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
})
