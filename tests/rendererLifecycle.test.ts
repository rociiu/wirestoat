import { describe, expect, it, vi } from 'vitest'
import { modalFocus } from '../src/renderer/src/lib/modalFocus'
import { useIntruder } from '../src/renderer/src/intruderStore'
import { useSequences } from '../src/renderer/src/sequenceStore'

describe('modalFocus ref-counted inert handling (M-17)', () => {
  it('keeps shared background inert until all stacked modals close and leaves external inert untouched', () => {
    class FakeElement {
      id = ''
      inert = false
      tabIndex = 0
      isConnected = true
      parentElement: FakeElement | null = null
      children: FakeElement[] = []
      focused = false
      append(...kids: FakeElement[]) {
        for (const k of kids) {
          k.parentElement = this
          this.children.push(k)
        }
      }
      querySelector() { return null }
      querySelectorAll() { return [] }
      addEventListener() {}
      removeEventListener() {}
      focus() { this.focused = true }
    }

    const origHTMLElement = (globalThis as any).HTMLElement
    const origDocument = (globalThis as any).document
    ;(globalThis as any).HTMLElement = FakeElement
    const opener = new FakeElement()
    const body = new FakeElement()
    const root = new FakeElement()
    root.id = 'root'
    const app = new FakeElement()
    const sidebar = new FakeElement()
    const externalInert = new FakeElement()
    externalInert.inert = true
    const backdrop1 = new FakeElement()
    const dialog1 = new FakeElement()
    backdrop1.append(dialog1)
    const backdrop2 = new FakeElement()
    const dialog2 = new FakeElement()
    backdrop2.append(dialog2)
    app.append(sidebar, externalInert, backdrop1, backdrop2)
    root.append(app)
    body.append(root)
    ;(globalThis as any).document = { activeElement: opener, body }

    try {
      const cleanup1 = modalFocus(dialog1 as unknown as HTMLElement)!
      expect(sidebar.inert).toBe(true)
      expect(externalInert.inert).toBe(true)
      expect(backdrop2.inert).toBe(true)

      // Stack a second modal (e.g. Palette over Settings)
      backdrop2.inert = false // visible overlay
      const cleanup2 = modalFocus(dialog2 as unknown as HTMLElement)!
      expect(sidebar.inert).toBe(true)
      expect(backdrop1.inert).toBe(true)

      // Closing the inner modal restores backdrop1, but sidebar stays inert for outer modal
      cleanup2()
      expect(backdrop1.inert).toBe(false)
      expect(sidebar.inert).toBe(true)
      expect(externalInert.inert).toBe(true)

      // Closing the outer modal restores sidebar, while externalInert remains inert
      cleanup1()
      expect(sidebar.inert).toBe(false)
      expect(externalInert.inert).toBe(true)
      expect(opener.focused).toBe(true)
    } finally {
      ;(globalThis as any).HTMLElement = origHTMLElement
      ;(globalThis as any).document = origDocument
    }
  })
})

describe('useIntruder and useSequences cancellation & race guards (M-19)', () => {
  it('stops backend Intruder run if stopped during startup or on clearRun, and drops stale openRun responses', async () => {
    let resolveStart!: (id: string) => void
    const stopSpy = vi.fn().mockResolvedValue(undefined)
    let resolveRunA!: (v: any) => void
    let resolveRunB!: (v: any) => void
    const runSpy = vi.fn((id: string) => new Promise((r) => { if (id === 'run-a') resolveRunA = r; else resolveRunB = r }))
    ;(globalThis as any).window = {
      wirestoat: {
        intruder: {
          start: vi.fn(() => new Promise<string>((r) => { resolveStart = r })),
          stop: stopSpy,
          run: runSpy,
          runs: vi.fn().mockResolvedValue([])
        }
      }
    }
    useIntruder.getState().reset()

    const startP = useIntruder.getState().start('rep-1', {
      mode: 'sniper',
      rawTemplate: 'GET /§1§ HTTP/1.1',
      baseUrl: 'https://a.test/',
      lists: [['1']],
      encode: true,
      delayMs: 0
    })
    // Click Stop BEFORE start() resolves with runId
    useIntruder.getState().stop()
    resolveStart('backend-run-1')
    await startP
    expect(stopSpy).toHaveBeenCalledWith('backend-run-1')
    expect(useIntruder.getState().running).toBe(false)

    // clearRun stops active run
    stopSpy.mockClear()
    useIntruder.setState({ running: true, runId: 'live-2' })
    useIntruder.getState().clearRun(true)
    expect(stopSpy).toHaveBeenCalledWith('live-2')

    // Rapid openRun(A) then openRun(B): stale A arriving after B must not overwrite B
    const pA = useIntruder.getState().openRun('run-a')
    const pB = useIntruder.getState().openRun('run-b')
    resolveRunB({
      id: 'run-b', projectId: 'p1', replayId: 'r-b', name: 'Run B', status: 'complete',
      config: { mode: 'sniper', rawTemplate: 'GET /b HTTP/1.1', baseUrl: 'https://b.test/', lists: [['b']], encode: true, delayMs: 0 },
      results: [], createdAt: 2
    })
    await pB
    resolveRunA({
      id: 'run-a', projectId: 'p1', replayId: 'r-a', name: 'Run A', status: 'complete',
      config: { mode: 'sniper', rawTemplate: 'GET /a HTTP/1.1', baseUrl: 'https://a.test/', lists: [['a']], encode: true, delayMs: 0 },
      results: [], createdAt: 1
    })
    await pA
    expect(useIntruder.getState().loadedRunId).toBe('run-b')
  })

  it('cancels Sequence startup race and prevents viewRun from overwriting live results', async () => {
    let resolveRun!: (id: string) => void
    const stopSpy = vi.fn().mockResolvedValue(undefined)
    ;(globalThis as any).window = {
      wirestoat: {
        sequence: {
          update: vi.fn().mockResolvedValue(undefined),
          run: vi.fn(() => new Promise<string>((r) => { resolveRun = r })),
          stop: stopSpy
        }
      }
    }
    useSequences.getState().reset()
    useSequences.setState({
      sequences: [{ id: 'seq-1', projectId: 'p1', name: 'Login', steps: [], createdAt: 1, updatedAt: 1 }],
      activeId: 'seq-1'
    })

    const runP = useSequences.getState().run('seq-1')
    await Promise.resolve() // allow sequence.update to finish so sequence.run is in-flight
    // Attempting to view a past run while active must not clobber live results
    useSequences.getState().viewRun({
      id: 'old-1', sequenceId: 'seq-2', projectId: 'p1', sequenceName: 'Other', status: 'complete',
      results: [], vars: { leaked: 'yes' }, createdAt: 1
    })
    expect(useSequences.getState().vars).toEqual({})

    // Clicking Stop before sequence.run resolves cancels it once runId arrives
    useSequences.getState().stop()
    resolveRun('seq-run-9')
    await runP
    expect(stopSpy).toHaveBeenCalledWith('seq-run-9')
    expect(useSequences.getState().running).toBe(false)
  })
})
