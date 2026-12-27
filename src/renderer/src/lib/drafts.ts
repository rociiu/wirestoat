import { create } from 'zustand'

type Draft = {
  timer?: ReturnType<typeof setTimeout>
  running?: Promise<void>
  failed?: boolean
  write: () => Promise<unknown>
}

const drafts = new Set<Draft>()
export const useSaveStatus = create<{ status: 'saved' | 'saving' | 'failed' }>(() => ({ status: 'saved' }))

function report() {
  const status = !drafts.size ? 'saved' : [...drafts].some(d => d.failed) ? 'failed' : 'saving'
  if (useSaveStatus.getState().status !== status) useSaveStatus.setState({ status })
}

function save(d: Draft): Promise<void> {
  if (d.running) return d.running
  clearTimeout(d.timer)
  d.failed = false
  report()
  d.running = Promise.resolve().then(async () => {
    try {
      // An edit during IPC replaces write. Serialize the newer revision behind this one.
      while (drafts.has(d)) {
        const write = d.write
        if (!(await write())) throw new Error('The edited record is no longer available.')
        if (write === d.write) drafts.delete(d)
      }
    } catch (error) {
      d.failed = true
      throw error
    } finally {
      d.running = undefined
      report()
    }
  })
  return d.running
}

export function draftQueue<P extends object>(persist: (id: string, patch: P) => Promise<unknown>) {
  const byRecord = new Map<string, Draft & { patch: P }>()
  return (project: string, id: string, patch: P) => {
    const key = JSON.stringify([project, id])
    const current = byRecord.get(key)
    const merged = { ...current?.patch, ...patch }
    const write = async () => {
      const result = await persist(id, merged)
      if (result && byRecord.get(key)?.patch === merged) byRecord.delete(key)
      return result
    }
    const d = current ?? { patch: merged, write }
    d.patch = merged
    d.write = write
    byRecord.set(key, d)
    drafts.add(d)
    clearTimeout(d.timer)
    if (!d.running) d.timer = setTimeout(() => void save(d).catch(() => {}), 400)
    report()
  }
}

export async function flushDrafts() {
  while (drafts.size) await Promise.all([...drafts].map(save))
}

let closing = false
export function protectDrafts(event: BeforeUnloadEvent) {
  if (!drafts.size) return
  event.preventDefault()
  event.returnValue = false
  if (closing) return
  closing = true
  void flushDrafts().then(() => window.close(), () => {
    // Keep the editor and Retry available when storage fails.
  }).finally(() => { closing = false })
}
