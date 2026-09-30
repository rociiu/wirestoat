import { create } from 'zustand'
import type { WsFrame } from '@shared/types'

const MAX_PER_CONNECTION = 2000

/** WebSocket messages by connection (request id). Memory only, like the main-process store. */
interface WsState {
  frames: Map<string, WsFrame[]>
  version: number
  add(batch: WsFrame[]): void
  load(requestId: string, frames: WsFrame[]): void
  retain(keep: (requestId: string) => boolean): void
  reset(): void
}

export const useWs = create<WsState>((set, get) => ({
  frames: new Map(),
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
  /** Fill a connection from the main process (e.g. after a UI reload). */
  load: (requestId, list) => {
    get().frames.set(requestId, list.slice(-MAX_PER_CONNECTION))
    set({ version: get().version + 1 })
  },
  retain: (keep) => {
    const { frames } = get()
    for (const id of [...frames.keys()]) if (!keep(id)) frames.delete(id)
    set({ version: get().version + 1 })
  },
  reset: () => set({ frames: new Map(), version: get().version + 1 })
}))
