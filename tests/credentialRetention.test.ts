import { expect, it } from 'vitest'
import { WirestoatDb } from '../src/main/db/database'

it('never persists credentials from ephemeral identities', () => {
  const db = new WirestoatDb(':memory:')
  try {
    const p = db.createProject('test')
    const s = db.createSession(p.id, 'private', true)
    db.saveSeenAuth(s.id, 'https://example.com', [['Authorization', 'secret']], 1)
    expect(db.listSeenAuth(p.id).has(s.id)).toBe(false)
  } finally { db.close() }
})
