import { expect, it } from 'vitest'
import { TracebitDb } from '../src/main/db/database'

it('never persists credentials from ephemeral identities', () => {
  const db = new TracebitDb(':memory:')
  try {
    const p = db.createProject('test')
    const s = db.createSession(p.id, 'private', true)
    db.saveSeenAuth(s.id, 'https://example.com', [['Authorization', 'secret']], 1)
    expect(db.listSeenAuth(p.id).has(s.id)).toBe(false)
  } finally { db.close() }
})
