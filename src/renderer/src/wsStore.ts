import { create } from 'zustand'
import type { WsClientConnection, WsClientEvent, WsFrame } from '@shared/types'

const MAX_PER_CONNECTION = 2000

/** WebSocket messages (captured + standalone WS client connections). */
interface WsState {
  frames: Map<string, WsFrame[]>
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
  /** Fill a connection from the main process (e.g. after a UI reload or persisted project load). */
  load: (requestId, list) => {
    get().frames.set(requestId, list.slice(-MAX_PER_CONNECTION))
    set({ version: get().version + 1 })
  },
  retain: (keep) => {
    const { frames } = get()
    for (const id of [...frames.keys()]) if (!keep(id)) frames.delete(id)
    set({ version: get().version + 1 })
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
    const clientConns = await window.tracebit.wsClient.list()
    set({ clientConns })
  },
  reset: () => set({ frames: new Map(), clientConns: [], clientFrames: new Map(), version: get().version + 1 })
}))
