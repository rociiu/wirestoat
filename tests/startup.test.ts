import { afterEach, expect, it, vi } from 'vitest'
import { startLoad } from '../src/renderer/src/lib/startup'
import { applyDensity, loadDensity } from '../src/renderer/src/lib/theme'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('reports failures and allows a new load to succeed', async () => {
  vi.useFakeTimers()
  const apply = vi.fn()
  const failed = vi.fn()
  startLoad(async () => { throw new Error('unavailable') }, apply, failed)
  await vi.advanceTimersByTimeAsync(0)
  expect(failed).toHaveBeenCalledOnce()
  startLoad(async () => 'ready', apply, failed)
  await vi.runAllTimersAsync()
  expect(apply).toHaveBeenCalledWith('ready')
  expect(failed).toHaveBeenCalledOnce()
})

it('ignores a late result after retry and cancels an unmounted load', async () => {
  vi.useFakeTimers()
  const apply = vi.fn()
  const failed = vi.fn()
  const slow = () => new Promise<string>((resolve) => setTimeout(() => resolve('late'), 20000))
  startLoad(slow, apply, failed)
  await vi.advanceTimersByTimeAsync(15000)
  expect(failed).toHaveBeenCalledOnce()
  const stop = startLoad(slow, apply, failed)
  await vi.advanceTimersByTimeAsync(1)
  stop()
  startLoad(async () => 'new', apply, failed)
  await vi.runAllTimersAsync()
  expect(failed).toHaveBeenCalledOnce()
  expect(apply).toHaveBeenCalledExactlyOnceWith('new')
})

it('defaults to compact and remembers the selected density', () => {
  const prefs = new Map<string, string>()
  vi.stubGlobal('localStorage', { getItem: prefs.get.bind(prefs), setItem: prefs.set.bind(prefs) })
  vi.stubGlobal('document', { documentElement: { dataset: {} } })
  expect(loadDensity()).toBe('compact')
  applyDensity('comfortable')
  expect(document.documentElement.dataset.density).toBe('comfortable')
  expect(loadDensity()).toBe('comfortable')
})
