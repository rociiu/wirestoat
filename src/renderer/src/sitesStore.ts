import { create } from 'zustand'
import type { SiteStatus, SiteStatusMap } from '@shared/sites'
import { useUi } from './store'

interface SitesState {
  status: SiteStatusMap
  init(status: SiteStatusMap): void
  load(): Promise<void>
  /** Triage a site. `inScope` also adds a scope include (reflected in the ui store). */
  triage(host: string, status: SiteStatus, inScope?: boolean): Promise<void>
}

/** The current project's per-site triage state (known / ignored). */
export const useSites = create<SitesState>((set) => ({
  status: {},
  init: (status) => set({ status }),
  load: async () => set({ status: await window.tracebit.sites.get() }),
  triage: async (host, status, inScope = false) => {
    const res = await window.tracebit.sites.set(host, status, inScope)
    set({ status: res.statuses })
    useUi.getState().setScope(res.scope)
    const verb = status === 'known' ? (inScope ? 'added + in scope' : 'added') : status === 'ignored' ? 'ignored' : 'reset'
    useUi.getState().notify(`${host} ${verb}`)
  }
}))
