import type { AppSnapshot } from '@shared/types'
import { useNet } from '@/netStore'
import { useReplay } from '@/replayStore'
import { useUi } from '@/store'
import { useTraffic } from '@/traffic'
import { useWs } from '@/wsStore'
import { useNotebook } from '@/notebookStore'
import { usePicker } from '@/views/compare/pickerStore'

/** Load a full app snapshot (startup, project switch) into every store. */
export function applyAppSnapshot(s: AppSnapshot): void {
  useUi.getState().applySnapshot(s)
  useTraffic.getState().reset(s.requests)
  useReplay.getState().init(s.replays)
  // Selections point at the previous project's records.
  useNet.setState({ selectedId: null, actionId: null, endpointKey: null, wsId: null, wsSeq: null, observationKey: null })
  usePicker.setState({ from: null, a: null, b: null })
  useWs.getState().reset()
  useNotebook.getState().init(s.findings)
}

/**
 * Open, create or delete a project. The main process swaps everything over and
 * returns the new snapshot; failures are reported instead of silently ignored.
 */
export async function changeProject(run: () => Promise<AppSnapshot>, done?: (s: AppSnapshot) => string): Promise<void> {
  const { notify } = useUi.getState()
  try {
    const s = await run()
    applyAppSnapshot(s)
    if (done) notify(done(s))
  } catch (e) {
    notify(`Could not switch project: ${e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e)}`)
  }
}
