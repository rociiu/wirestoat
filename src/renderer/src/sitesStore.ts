import { create } from 'zustand'
import type { SiteStatus, SiteStatusMap } from '@shared/sites'
import { isCurrentProject, projectGeneration } from './lib/projectGeneration'
import { ipcMessage } from './lib/ipcError'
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
  load: async () => {
    const gen = projectGeneration()
    try {
      const status = await window.wirestoat.sites.get()
      if (isCurrentProject(gen)) set({ status })
    } catch {
      /* ignore during boot */
    }
  },
  triage: async (host, status, inScope = false) => {
    const gen = projectGeneration()
    try {
      const res = await window.wirestoat.sites.set(host, status, inScope)
      if (!isCurrentProject(gen)) return
      set({ status: res.statuses })
      useUi.getState().setScope(res.scope)
      const verb = status === 'known' ? (inScope ? 'added + in scope' : 'added') : status === 'ignored' ? 'ignored' : 'reset'
      useUi.getState().notify(`${host} ${verb}`)
    } catch (e) {
      if (isCurrentProject(gen)) useUi.getState().notify(ipcMessage(e), 'error')
    }
  }
}))
