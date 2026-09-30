import { create } from 'zustand'
import type { QuickFilter } from '@shared/filter'

export type InspectorTab = 'request' | 'response' | 'headers' | 'cookies' | 'timing' | 'initiator'

interface NetState {
  query: string
  quick: QuickFilter
  onlyInScope: boolean
  /** Restrict the list to the active browser tab (default) or show everything. */
  allTabs: boolean
  selectedId: string | null
  /** Traffic → Actions / Endpoints / WebSockets selection. */
  actionId: string | null
  endpointKey: string | null
  wsId: string | null
  wsSeq: number | null
  observationKey: string | null
  inspectorTab: InspectorTab
  prettyRequest: boolean
  prettyResponse: boolean
  setQuery(q: string): void
  setQuick(q: QuickFilter): void
  setOnlyInScope(v: boolean): void
  setAllTabs(v: boolean): void
  select(id: string | null): void
  selectAction(id: string | null): void
  selectEndpoint(key: string | null): void
  selectWs(requestId: string | null, seq?: number | null): void
  selectObservation(key: string | null): void
  setInspectorTab(t: InspectorTab): void
  setPretty(which: 'request' | 'response', v: boolean): void
}

export const useNet = create<NetState>((set) => ({
  query: '',
  quick: 'all',
  onlyInScope: false,
  allTabs: false,
  selectedId: null,
  actionId: null,
  endpointKey: null,
  wsId: null,
  wsSeq: null,
  observationKey: null,
  inspectorTab: 'response',
  prettyRequest: true,
  prettyResponse: true,
  setQuery: (query) => set({ query }),
  setQuick: (quick) => set({ quick }),
  setOnlyInScope: (onlyInScope) => set({ onlyInScope }),
  setAllTabs: (allTabs) => set({ allTabs }),
  select: (selectedId) => set({ selectedId }),
  selectAction: (actionId) => set({ actionId }),
  selectEndpoint: (endpointKey) => set({ endpointKey }),
  selectWs: (wsId, wsSeq = null) => set({ wsId, wsSeq }),
  selectObservation: (observationKey) => set({ observationKey }),
  setInspectorTab: (inspectorTab) => set({ inspectorTab }),
  setPretty: (which, v) => set(which === 'request' ? { prettyRequest: v } : { prettyResponse: v })
}))
