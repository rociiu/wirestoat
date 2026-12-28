/// <reference lib="dom" />
/// <reference path="../src/renderer/src/global.d.ts" />
import { afterEach, expect, it, vi } from 'vitest'
import { useSequences } from '../src/renderer/src/sequenceStore'
import { useIntruder } from '../src/renderer/src/intruderStore'
import { useEnv } from '../src/renderer/src/envStore'
import { nextProjectGeneration } from '../src/renderer/src/lib/projectGeneration'

afterEach(() => { vi.unstubAllGlobals(); useSequences.getState().reset(); useIntruder.getState().reset() })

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
