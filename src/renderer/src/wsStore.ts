import { create } from 'zustand'
import type { WsClientConnection, WsClientEvent, WsFrame } from '@shared/types'
import { isCurrentProject, projectGeneration } from './lib/projectGeneration'

const MAX_PER_CONNECTION = 2000

function mergeFrames(existing: WsFrame[] | undefined, incoming: WsFrame[]): WsFrame[] {
  if (!existing?.length) return incoming.slice(-MAX_PER_CONNECTION)
  const bySeq = new Map<number, WsFrame>()
  for (const f of incoming) bySeq.set(f.seq, f)
  for (const f of existing) bySeq.set(f.seq, f)
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq).slice(-MAX_PER_CONNECTION)
}

/** WebSocket messages (captured + standalone WS client connections). */
interface WsState {
  frames: Map<string, WsFrame[]>
  /** Request IDs whose historical frames have already been hydrated from the main process. */
  hydrated: Set<string>
  clientConns: WsClientConnection[]
  clientFrames: Map<string, WsFrame[]>
  version: number
  add(batch: WsFrame[]): void
  load(requestId: string, frames: WsFrame[]): void
  retain(keep: (requestId: string) => boolean): void
  ingestClient(ev: WsClientEvent): void
  loadClientState(): Promise<void>
  reset(): void
}

export const useWs = create<WsState>((set, get) => ({
  frames: new Map(),
  hydrated: new Set(),
  clientConns: [],
  clientFrames: new Map(),
  version: 0,
  add: (batch) => {
    const { frames } = get()
    for (const f of batch) {
      const list = frames.get(f.requestId) ?? []
      if (!list.length || list[list.length - 1].seq < f.seq) list.push(f)
      if (list.length > MAX_PER_CONNECTION) list.splice(0, list.length - MAX_PER_CONNECTION)
      frames.set(f.requestId, list)
    }
    set({ version: get().version + 1 })
  },
  /** Merge hydrated frames from the main process with any live frames received in flight. */
  load: (requestId, list) => {
    const { frames, hydrated } = get()
    hydrated.add(requestId)
    if (list.length || frames.has(requestId)) {
      frames.set(requestId, mergeFrames(frames.get(requestId), list))
    }
    set({ version: get().version + 1 })
  },
  retain: (keep) => {
    const { frames, hydrated } = get()
    let changed = false
    for (const id of [...frames.keys()]) {
      if (!keep(id)) {
        frames.delete(id)
        changed = true
      }
    }
    for (const id of [...hydrated]) {
      if (!keep(id)) hydrated.delete(id)
    }
    if (changed) set({ version: get().version + 1 })
  },
  ingestClient: (ev) => {
    const state = get()
    let nextConns = state.clientConns
    if (ev.connection) {
      const exists = nextConns.some((c) => c.id === ev.connection!.id)
      nextConns = exists
        ? nextConns.map((c) => (c.id === ev.connection!.id ? ev.connection! : c))
        : [ev.connection, ...nextConns]
    }
    if (ev.frame) {
      const list = state.clientFrames.get(ev.connectionId) ?? []
      if (!list.some((f) => f.seq === ev.frame!.seq)) list.push(ev.frame)
      if (list.length > MAX_PER_CONNECTION) list.splice(0, list.length - MAX_PER_CONNECTION)
      state.clientFrames.set(ev.connectionId, list)
    }
    set({ clientConns: nextConns, version: state.version + 1 })
  },
  loadClientState: async () => {
    const gen = projectGeneration()
    try {
      const loadedConns = await window.wirestoat.wsClient.list()
      if (!isCurrentProject(gen)) return
      const frameEntries = await Promise.all(
        loadedConns.map(async (c) => [c.id, await window.wirestoat.wsClient.frames(c.id).catch(() => [] as WsFrame[])] as const)
      )
      if (!isCurrentProject(gen)) return
      const cur = get()
      const clientFrames = cur.clientFrames
      for (const [id, list] of frameEntries) {
        clientFrames.set(id, mergeFrames(clientFrames.get(id), list))
      }
      // Merge loaded connections with any live connections ingested while awaiting IPC.
      const byId = new Map<string, WsClientConnection>()
      for (const c of loadedConns) byId.set(c.id, c)
      for (const c of cur.clientConns) byId.set(c.id, c)
      const mergedConns = [...byId.values()].sort((a, b) => b.createdAt - a.createdAt)
      set({ clientConns: mergedConns, version: cur.version + 1 })
    } catch {
      /* ignore during boot */
    }
  },
  reset: () => set({ frames: new Map(), hydrated: new Set(), clientConns: [], clientFrames: new Map(), version: get().version + 1 })
}))
