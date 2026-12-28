import { expect, it, vi } from 'vitest'
import { Controller } from '../src/main/controller'
import { WirestoatDb } from '../src/main/db/database'
import { makeRequest } from './helpers'
import { findingToMarkdown } from '@shared/notebook'

vi.mock('electron', () => ({ session: {}, dialog: {}, BaseWindow: class {}, BrowserWindow: class {}, WebContentsView: class {}, Menu: {}, clipboard: {} }))

it('freezes evidence and preserves it after clearing and export/import', async () => {
  const db = new WirestoatDb(':memory:')
  try {
    const project = db.createProject('audit')
    const request = makeRequest({ status: 200, postData: 'submitted' })
    const c: any = Object.assign(Object.create(Controller.prototype), {
      db, workspace: { project }, traffic: { get: () => request },
      getPostData: async () => 'submitted',
      getBody: async () => ({ body: 'original response', size: 17, truncated: false, base64Encoded: false })
    })
    const finding = await c.createFinding('proof', [{ kind: 'request', requestId: request.id, url: request.url, summary: 'request' }])
    request.headers.push(['X-Changed', 'later'])
    db.clearRequests(project.id)
    const imported = db.importProject(db.exportProject(project.id))
    const restored = db.listFindings(imported.id)[0]
    expect(restored.evidence[0].snapshot?.responseBody?.body).toBe('original response')
    expect(restored.evidence[0].snapshot?.request?.headers).toEqual([])
    expect(findingToMarkdown(restored)).toContain('original response')
    expect(finding.id).not.toBe(restored.id)
  } finally { db.close() }
})

it('pins a full Replay response even when its editor preview was capped', async () => {
  const db = new WirestoatDb(':memory:')
  try {
    const project = db.createProject('audit')
    const request = { method: 'GET', url: 'https://example.com/', headers: [], body: '' }
    const replay = db.createReplay(project.id, 'replay', request)
    const body = 'x'.repeat(300000)
    const attempt = db.addAttempt(replay.id, { request, response: { status: 200, statusText: 'OK', httpVersion: 'HTTP/1.1', headers: [], body, size: body.length, truncated: false, mimeType: 'text/plain' }, sentAt: 0, durationMs: 1 })
    const c: any = Object.assign(Object.create(Controller.prototype), { db, workspace: { project } })
    const finding = await c.createFinding('proof', [{ kind: 'attempt', replayId: replay.id, attemptId: attempt.id, summary: 'replay' }])
    const imported = db.importProject(db.exportProject(project.id))
    const importedAttempt = db.listAttempts(db.listReplays(imported.id)[0].id)[0]
    expect(db.fullAttemptResponse(importedAttempt.id)?.body).toBe(body)
    db.removeReplay(replay.id)
    const pinned = finding.evidence[0].snapshot?.attempts?.[0].response
    expect(pinned?.body).toBe(body)
    expect(pinned?.truncated).toBe(false)
  } finally { db.close() }
})
