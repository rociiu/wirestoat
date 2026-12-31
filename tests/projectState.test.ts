/// <reference lib="dom" />
/// <reference path="../src/renderer/src/global.d.ts" />
import { afterEach, expect, it, vi } from 'vitest'
import { useSequences } from '../src/renderer/src/sequenceStore'
import { useIntruder } from '../src/renderer/src/intruderStore'
import { useEnv } from '../src/renderer/src/envStore'
import { useReplay } from '../src/renderer/src/replayStore'
import { useTraffic } from '../src/renderer/src/traffic'
import { makeRequest } from './helpers'
import { nextProjectGeneration } from '../src/renderer/src/lib/projectGeneration'

afterEach(() => { vi.unstubAllGlobals(); useSequences.getState().reset(); useIntruder.getState().reset(); useReplay.getState().init([]) })

it('resets attack results, identity variables and history between projects', () => {
  useSequences.setState({ running: true, runId: 'old', vars: { token: 'secret' } })
  useIntruder.setState({ running: true, runId: 'old', replayId: 'old' })
  useSequences.getState().reset()
  useIntruder.getState().reset()
  expect(useSequences.getState()).toMatchObject({ running: false, runId: null, vars: {}, results: [] })
  expect(useIntruder.getState()).toMatchObject({ running: false, runId: null, replayId: null, results: [], runs: [] })
})

it('ignores a late environment response from the previous project', async () => {
  let resolve!: (v: unknown) => void
  vi.stubGlobal('window', { wirestoat: { env: { get: () => new Promise((r) => { resolve = r }) } } })
  const pending = useEnv.getState().load()
  nextProjectGeneration()
  useEnv.setState({ vars: [] })
  resolve([{ name: 'token', value: 'old secret', enabled: true }])
  await pending
  expect(useEnv.getState().vars).toEqual([])
})

it('lazy-loads Repeater attempts and merges newly sent attempts instead of clobbering them', async () => {
  let resolveOld!: (v: unknown) => void
  const attemptsMock = vi.fn(() => new Promise((r) => { resolveOld = r }))
  const req = { method: 'GET', url: 'https://api.test/', headers: [], body: '' }
  const sentAttempt = { id: 'a-new', replayId: 'r1', number: 2, request: req, sentAt: 200, durationMs: 5 }
  const oldAttempt = { id: 'a-old', replayId: 'r1', number: 1, request: req, sentAt: 100, durationMs: 5 }
  vi.stubGlobal('window', {
    wirestoat: {
      replay: {
        attempts: attemptsMock,
        send: vi.fn(async () => sentAttempt)
      }
    }
  })

  useReplay.getState().init([
    { id: 'r1', projectId: 'p', name: 'One', request: req, createdAt: 1, updatedAt: 1 },
    { id: 'r2', projectId: 'p', name: 'Two', request: req, createdAt: 2, updatedAt: 2 }
  ])
  // Lazy load: only active tab r1 fetched on init
  expect(attemptsMock).toHaveBeenCalledTimes(1)
  expect(attemptsMock).toHaveBeenCalledWith('r1')

  // User sends before loadAttempts resolves
  await useReplay.getState().send('r1')
  expect(useReplay.getState().items[0].selectedAttemptId).toBe('a-new')

  // Now historical loadAttempts resolves with only a-old; must merge, keeping a-new and selection
  resolveOld([oldAttempt])
  await vi.waitFor(() => expect(useReplay.getState().items[0].loaded).toBe(true))
  const item = useReplay.getState().items[0]
  expect(item.attempts.map((a) => a.id)).toEqual(['a-old', 'a-new'])
  expect(item.selectedAttemptId).toBe('a-new')

  // Switching to r2 lazily loads r2's attempts
  useReplay.getState().setActive('r2')
  expect(attemptsMock).toHaveBeenCalledWith('r2')
})

it('maintains incremental siteCounts/sitesVersion in useTraffic and ingests Intruder batches without quadratic copying', () => {
  useTraffic.getState().reset([])
  const v0 = useTraffic.getState().sitesVersion
  useTraffic.getState().upsert([
    makeRequest({ id: 't1', tabId: 'tab1', url: 'https://a.test/1' }),
    makeRequest({ id: 't2', tabId: 'tab1', url: 'https://a.test/2' })
  ])
  const v1 = useTraffic.getState().sitesVersion
  expect(v1).toBe(v0 + 1)
  expect(useTraffic.getState().siteCounts.get('a.test')).toBe(2)

  // Updating an existing request or adding another request on the same site must NOT bump sitesVersion
  useTraffic.getState().upsert([makeRequest({ id: 't3', tabId: 'tab2', url: 'https://a.test/3' })])
  expect(useTraffic.getState().sitesVersion).toBe(v1)
  expect(useTraffic.getState().siteCounts.get('a.test')).toBe(3)

  // Clearing tab1 decrements siteCounts accurately; clearing tab2 removes the site and bumps sitesVersion
  useTraffic.getState().clear('tab1')
  expect(useTraffic.getState().siteCounts.get('a.test')).toBe(1)
  useTraffic.getState().clear('tab2')
  expect(useTraffic.getState().siteCounts.has('a.test')).toBe(false)
  expect(useTraffic.getState().sitesVersion).toBe(v1 + 1)

  // Intruder _ingest appends in place and bumps resultsVersion
  useIntruder.setState({ running: true, runId: 'run1', results: [], resultsVersion: 0 })
  const batch1 = [{ id: 'ir1', index: 0, payload: 'a', payloads: ['a'], request: { method: 'GET', url: 'https://a.test/', headers: [], body: '' }, sentAt: 1, durationMs: 1 }]
  const batch2 = [{ id: 'ir2', index: 1, payload: 'b', payloads: ['b'], request: { method: 'GET', url: 'https://a.test/', headers: [], body: '' }, sentAt: 2, durationMs: 1 }]
  useIntruder.getState()._ingest({ runId: 'run1', total: 2, results: batch1 })
  const arrRef = useIntruder.getState().results
  useIntruder.getState()._ingest({ runId: 'run1', total: 2, results: batch2 })
  expect(useIntruder.getState().results).toBe(arrRef)
  expect(useIntruder.getState().results).toHaveLength(2)
  expect(useIntruder.getState().resultsVersion).toBe(2)
})
