import { create } from 'zustand'

type Draft = {
  timer?: ReturnType<typeof setTimeout>
  running?: Promise<void>
  failed?: boolean
  write: () => Promise<unknown>
  cleanup?: () => void
}

type Flusher = {
  fn: () => Promise<void>
  hasPending?: () => boolean
}

const drafts = new Set<Draft>()
const flushers = new Set<Flusher>()
export const useSaveStatus = create<{ status: 'saved' | 'saving' | 'failed' }>(() => ({ status: 'saved' }))

function hasPendingFlushers(): boolean {
  for (const f of flushers) if (f.hasPending?.()) return true
  return false
}

function report() {
  const status = !drafts.size && !hasPendingFlushers() ? 'saved' : [...drafts].some(d => d.failed) ? 'failed' : 'saving'
  if (useSaveStatus.getState().status !== status) useSaveStatus.setState({ status })
}

export function notifyFlusherState(): void {
  report()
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
        if (!(await write())) {
          // Record no longer exists: evict permanently so it cannot brick project switching or window close.
          drafts.delete(d)
          d.cleanup?.()
          throw new Error('The edited record is no longer available.')
        }
        if (write === d.write) drafts.delete(d)
      }
    } catch (error) {
      if (drafts.has(d)) d.failed = true
      throw error
    } finally {
      d.running = undefined
      report()
    }
  })
  return d.running
}

export type DraftEnqueuer<P extends object> = ((project: string, id: string, patch: P) => void) & {
  cancel(project: string, id: string): Promise<void>
}

export function draftQueue<P extends object>(persist: (id: string, patch: P) => Promise<unknown>): DraftEnqueuer<P> {
  const byRecord = new Map<string, Draft & { patch: P }>()
  const enqueue = ((project: string, id: string, patch: P) => {
    const key = JSON.stringify([project, id])
    const current = byRecord.get(key)
    const merged = { ...current?.patch, ...patch }
    const write = async () => {
      const result = await persist(id, merged)
      if (result && byRecord.get(key)?.patch === merged) byRecord.delete(key)
      return result
    }
    const d = current ?? { patch: merged, write, cleanup: () => byRecord.delete(key) }
    d.patch = merged
    d.write = write
    d.cleanup = () => byRecord.delete(key)
    byRecord.set(key, d)
    drafts.add(d)
    clearTimeout(d.timer)
    if (!d.running) d.timer = setTimeout(() => void save(d).catch(() => {}), 400)
    report()
  }) as DraftEnqueuer<P>

  enqueue.cancel = async (project: string, id: string) => {
    const key = JSON.stringify([project, id])
    const d = byRecord.get(key)
    if (!d) return
    clearTimeout(d.timer)
    drafts.delete(d)
    byRecord.delete(key)
    report()
    if (d.running) await d.running.catch(() => {})
  }
  return enqueue
}

/** Register an extra debounced-save flusher (e.g. Repeater, Sequences) run before project switch / export / close. */
export function registerFlusher(fn: () => Promise<void>, hasPending?: () => boolean): void {
  flushers.add({ fn, hasPending })
}

export function discardFailedDrafts(): void {
  for (const d of [...drafts]) {
    if (!d.failed) continue
    clearTimeout(d.timer)
    drafts.delete(d)
    d.cleanup?.()
  }
  report()
}

export async function flushDrafts() {
  let firstError: unknown
  const failedThisPass = new Set<Draft>()
  while (true) {
    const batch = [...drafts].filter((d) => !failedThisPass.has(d))
    if (!batch.length) break
    const results = await Promise.allSettled(batch.map(save))
    results.forEach((res, idx) => {
      if (res.status === 'rejected') {
        failedThisPass.add(batch[idx])
        if (firstError === undefined) firstError = res.reason
      }
    })
  }
  if (flushers.size) {
    const fResults = await Promise.allSettled([...flushers].map((f) => f.fn()))
    for (const r of fResults) {
      if (r.status === 'rejected' && firstError === undefined) firstError = r.reason
    }
  }
  report()
  if (firstError !== undefined) throw firstError
}

let closing = false
export function protectDrafts(event: BeforeUnloadEvent) {
  if (!drafts.size && !hasPendingFlushers()) return
  event.preventDefault()
  event.returnValue = false
  if (closing) return
  closing = true
  void flushDrafts().then(() => window.close(), () => {
    // Keep the editor and Retry / Discard available when storage fails.
  }).finally(() => { closing = false })
}
