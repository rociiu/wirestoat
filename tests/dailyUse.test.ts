/// <reference lib="dom" />
/// <reference path="../src/renderer/src/global.d.ts" />
import { afterEach, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Finding, Note } from '@shared/types'
import { publishBundle } from '../src/main/reportBundle'
import { discardFailedDrafts, draftQueue, flushDrafts, protectDrafts, useSaveStatus } from '../src/renderer/src/lib/drafts'
import { changeProject } from '../src/renderer/src/lib/snapshot'
import { isCurrentProject, projectGeneration } from '../src/renderer/src/lib/projectGeneration'
import { useReplay } from '../src/renderer/src/replayStore'
import { useUi } from '../src/renderer/src/store'
import { useNotes } from '../src/renderer/src/notesStore'
import { useNotebook } from '../src/renderer/src/notebookStore'

const base = { projectId: 'a', title: 'Review A', createdAt: 1, updatedAt: 1 }
const note: Note = { ...base, id: 'n', links: [], body: '' }
const finding: Finding = { ...base, id: 'f', status: 'Investigating', notes: '', tags: [], evidence: [] }

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('persists both editors before a snapshot replaces them, preserving edits across older replies', async () => {
  vi.useFakeTimers()
  const notes = { update: vi.fn(async () => note) }
  const notebook = { update: vi.fn(async () => finding) }
  vi.stubGlobal('window', { wirestoat: { notes, notebook } })
  useUi.setState({ project: { id: 'a', name: 'A', createdAt: 1, updatedAt: 1 } })
  const n = useNotes.getState()
  const f = useNotebook.getState()
  n.init([note])
  f.init([finding])
  n.update('n', { body: 'latest' })
  f.update('f', { title: 'updated' })
  n.put(note)
  f.put(finding)
  expect(useNotes.getState().notes[0].body).toBe('latest')
  expect(useNotebook.getState().findings[0].title).toBe('updated')
  await vi.advanceTimersByTimeAsync(100)
  expect(notes.update).not.toHaveBeenCalled()
  await flushDrafts()
  n.init([])
  f.init([])
  await vi.runAllTimersAsync()
  expect(notes.update).toHaveBeenCalledExactlyOnceWith('n', { body: 'latest' })
  expect(notebook.update).toHaveBeenCalledExactlyOnceWith('f', { title: 'updated' })
})

it('coalesces typing and serializes edits that arrive while a write is pending', async () => {
  vi.useFakeTimers()
  let finish!: (value: boolean) => void
  const persist = vi.fn(async () => true).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  const edit = draftQueue(persist)
  edit('a', 'one', { title: 'first' })
  edit('a', 'one', { title: 'second' })
  await vi.advanceTimersByTimeAsync(400)
  edit('a', 'one', { body: 'last' })
  const flushed = flushDrafts()
  expect(persist).toHaveBeenCalledExactlyOnceWith('one', { title: 'second' })
  finish(true)
  await flushed
  expect(persist).toHaveBeenLastCalledWith('one', { title: 'second', body: 'last' })
  expect(useSaveStatus.getState().status).toBe('saved')
})

it('keeps a failed draft until retry is acknowledged', async () => {
  const persist = vi.fn(async () => true).mockRejectedValueOnce(new Error('disk full'))
  draftQueue(persist)('a', 'one', { title: 'keep' })
  await expect(flushDrafts()).rejects.toThrow('disk full')
  expect(useSaveStatus.getState().status).toBe('failed')
  await flushDrafts()
  expect(persist).toHaveBeenCalledTimes(2)
  expect(persist).toHaveBeenLastCalledWith('one', { title: 'keep' })
  expect(useSaveStatus.getState().status).toBe('saved')
})

it('isolates simultaneous colliding reports and cleans up after a partial write', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'wirestoat-bundles-'))
  try {
    const shot = { id: '1', kind: 'screenshot' as const, summary: 'sample', url: '', dataUrl: 'data:image/png;base64,YQ==', addedAt: 1 }
    const [first, second] = await Promise.all([
      publishBundle(parent, { ...finding, evidence: [shot] }),
      publishBundle(parent, { ...finding, title: 'Review-A' })
    ])
    expect(first.dir).not.toBe(second.dir)
    expect(await readFile(join(first.dir, 'screenshot-1.png'), 'utf8')).toBe('a')
    expect(await readFile(join(first.dir, 'report.md'), 'utf8')).toContain('Review A')
    expect(await readdir(second.dir)).toEqual(['report.md'])
    const broken = { ...shot, get dataUrl(): string { throw new Error('read failed') } }
    await expect(publishBundle(parent, { ...finding, evidence: [shot, broken] })).rejects.toThrow('read failed')
    expect(await readdir(parent)).toHaveLength(2)
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})

it('protectDrafts flushes pending Repeater edits on beforeunload, cancel awaits in-flight saves, and canceled changeProject keeps projectGeneration intact', async () => {
  vi.useFakeTimers()
  const closeSpy = vi.fn()
  const updateReplay = vi.fn(async () => ({}))
  const removeFinding = vi.fn(async () => {})
  vi.stubGlobal('window', {
    close: closeSpy,
    wirestoat: {
      replay: { update: updateReplay, attempts: vi.fn(async () => []) },
      notebook: { remove: removeFinding, update: vi.fn(async () => { throw new Error('unrelated fail') }) }
    }
  })
  useUi.setState({ project: { id: 'a', name: 'A', createdAt: 1, updatedAt: 1 } })

  // 1. Pending Repeater draft triggers protectDrafts beforeunload flush
  useReplay.getState().init([
    { id: 'rp1', projectId: 'a', name: 'Req', request: { method: 'GET', url: 'https://ex.test/', headers: [], body: '' }, createdAt: 1, updatedAt: 1 }
  ])
  useReplay.getState().setDraft('rp1', { method: 'POST', url: 'https://ex.test/edited', headers: [], body: 'hi' })
  expect(useSaveStatus.getState().status).toBe('saving')
  const preventDefault = vi.fn()
  protectDrafts({ preventDefault, returnValue: undefined } as unknown as BeforeUnloadEvent)
  expect(preventDefault).toHaveBeenCalledTimes(1)
  await vi.waitFor(() => expect(updateReplay).toHaveBeenCalledWith('rp1', { request: { method: 'POST', url: 'https://ex.test/edited', headers: [], body: 'hi' } }))
  await vi.waitFor(() => expect(closeSpy).toHaveBeenCalledTimes(1))

  // 2. Deleting a healthy finding succeeds even when another unrelated draft failed, and cancel awaits in-flight save
  let releaseInFlight!: () => void
  const order: string[] = []
  const slowPersist = vi.fn(() => new Promise<boolean>((r) => {
    releaseInFlight = () => { order.push('save-done'); r(true) }
  }))
  const q = draftQueue(slowPersist)
  q('a', 'f-inflight', { title: 'x' })
  await vi.advanceTimersByTimeAsync(400)
  const cancelP = q.cancel('a', 'f-inflight').then(() => order.push('cancel-done'))
  releaseInFlight()
  await cancelP
  expect(order).toEqual(['save-done', 'cancel-done'])

  const brokenQ = draftQueue(vi.fn(async () => { throw new Error('broken') }))
  brokenQ('a', 'other', { title: 'bad' })
  await expect(flushDrafts()).rejects.toThrow('broken')
  useNotebook.getState().init([finding])
  await useNotebook.getState().remove(finding.id)
  expect(removeFinding).toHaveBeenCalledWith(finding.id)
  discardFailedDrafts()

  // 3. Canceled changeProject (returning null) must NOT bump projectGeneration
  vi.useRealTimers()
  const genBefore = projectGeneration()
  await changeProject('Importing…', async () => null)
  expect(isCurrentProject(genBefore)).toBe(true)
})
