import { describe, expect, it, vi } from 'vitest'
import { modalFocus } from '../src/renderer/src/lib/modalFocus'
import { useIntruder } from '../src/renderer/src/intruderStore'
import { useSequences } from '../src/renderer/src/sequenceStore'
import { useIntercept } from '../src/renderer/src/interceptStore'
import { useWs } from '../src/renderer/src/wsStore'
import { useUi } from '../src/renderer/src/store'
import { applyAppSnapshot } from '../src/renderer/src/lib/snapshot'
import { sendToReplay, useReplay } from '../src/renderer/src/replayStore'
import { nextProjectGeneration } from '../src/renderer/src/lib/projectGeneration'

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

describe('projectGeneration guards and snapshot reset (M-20)', () => {
  it('resets useIntercept and closes project-bound dialogs on applyAppSnapshot, and drops stale sendToReplay', async () => {
    let resolveCreate!: (r: any) => void
    ;(globalThis as any).window = {
      wirestoat: {
        env: { get: vi.fn().mockResolvedValue([]) },
        rules: { get: vi.fn().mockResolvedValue([]) },
        intruder: { runs: vi.fn().mockResolvedValue([]) },
        sequence: { list: vi.fn().mockResolvedValue([]), runs: vi.fn().mockResolvedValue([]) },
        authz: { state: vi.fn().mockResolvedValue({ config: {}, entries: [], activeCount: 0 }) },
        oast: { state: vi.fn().mockResolvedValue({ config: {}, payloads: [], callbacks: [], polling: false }) },
        intercept: { state: vi.fn().mockResolvedValue({ enabled: false, onlyInScope: true, stage: 'request', queue: [] }) },
        project: { stats: vi.fn().mockResolvedValue({}) },
        replay: { create: vi.fn(() => new Promise((r) => { resolveCreate = r })) }
      }
    }

    useIntercept.setState({ enabled: true, queue: [{ id: 'q1' } as any] })
    useUi.setState({ dialog: { kind: 'replayAs', replayId: 'r1' }, paletteOpen: true })
    applyAppSnapshot({
      project: { id: 'p2', name: 'P2', createdAt: 1, updatedAt: 1 },
      projects: [{ id: 'p2', name: 'P2', createdAt: 1, updatedAt: 1 }],
      sessions: [],
      tabs: [],
      activeTabId: null,
      browserDetached: false,
      scope: [],
      requests: [],
      replays: [],
      findings: [],
      notes: [],
      siteStatus: {}
    })
    expect(useIntercept.getState().enabled).toBe(false)
    expect(useIntercept.getState().queue).toEqual([])
    expect(useUi.getState().dialog).toBeNull()
    expect(useUi.getState().paletteOpen).toBe(false)

    // Stale sendToReplay resolving after project switch is ignored
    const pending = sendToReplay('old-req')
    nextProjectGeneration()
    resolveCreate({ id: 'leaked-replay', projectId: 'p1', name: 'Leaked', request: { method: 'GET', url: 'https://a.test', headers: [], body: '' }, createdAt: 1, updatedAt: 1 })
    expect(await pending).toBeNull()
    expect(useReplay.getState().items.some((i) => i.replay.id === 'leaked-replay')).toBe(false)
  })
})

describe('wsStore hydration, pruning, and client connection merge (M-21)', () => {
  it('tracks hydrated separately from live frames, prunes hydrated on retain, and merges live clientConns', async () => {
    useWs.getState().reset()
    useWs.getState().add([{ requestId: 'ws-1', seq: 5, direction: 'received', opcode: 1, data: 'live', size: 4, truncated: false, timestamp: 5 }])
    expect(useWs.getState().hydrated.has('ws-1')).toBe(false)
    useWs.getState().load('ws-1', [{ requestId: 'ws-1', seq: 1, direction: 'sent', opcode: 1, data: 'old', size: 3, truncated: false, timestamp: 1 }])
    expect(useWs.getState().hydrated.has('ws-1')).toBe(true)
    expect(useWs.getState().frames.get('ws-1')?.map((f) => f.seq)).toEqual([1, 5])

    useWs.getState().retain(() => false)
    expect(useWs.getState().frames.size).toBe(0)
    expect(useWs.getState().hydrated.size).toBe(0)

    let resolveList!: (conns: any[]) => void
    ;(globalThis as any).window = {
      wirestoat: {
        wsClient: {
          list: vi.fn(() => new Promise((r) => { resolveList = r })),
          frames: vi.fn().mockResolvedValue([])
        }
      }
    }
    const loadP = useWs.getState().loadClientState()
    // Live connection arrives while wsClient.list is in flight
    useWs.getState().ingestClient({
      connectionId: 'c-live',
      connection: { id: 'c-live', url: 'wss://live.test', status: 'open', createdAt: 20 }
    })
    resolveList([{ id: 'c-old', url: 'wss://old.test', status: 'closed', createdAt: 10 }])
    await loadP
    expect(useWs.getState().clientConns.map((c) => c.id)).toEqual(['c-live', 'c-old'])
  })
})
