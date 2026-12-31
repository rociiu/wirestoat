import { flushDrafts } from './drafts'
import { useEnv } from '../envStore'
import { useRules } from '../rulesStore'
import { useSites } from '../sitesStore'
import { useSequences } from '../sequenceStore'
import { useIntruder } from '../intruderStore'
import { useAuthz } from '../authzStore'
import { useOast } from '../oastStore'
import { useIntercept } from '../interceptStore'
import { useDecoder } from '../decoderStore'
import { nextProjectGeneration } from './projectGeneration'
import { clearBodyCaches } from './useBody'
import type { AppSnapshot } from '@shared/types'
import { useNet } from '../netStore'
import { useReplay } from '../replayStore'
import { useNotes } from '../notesStore'
import { useUi } from '../store'
import { useTraffic } from '../traffic'
import { useWs } from '../wsStore'
import { useNotebook } from '../notebookStore'
import { usePicker } from '../views/compare/pickerStore'

/** Load a full app snapshot (startup, project switch) into every store. */
export function applyAppSnapshot(s: AppSnapshot): void {
  nextProjectGeneration()
  clearBodyCaches()
  const curDialog = useUi.getState().dialog
  if (curDialog && curDialog.kind !== 'userGuide') useUi.getState().openDialog(null)
  useUi.getState().setPaletteOpen(false)
  useIntruder.getState().reset()
  useSequences.getState().reset()
  useAuthz.getState().reset()
  useOast.getState().reset()
  useIntercept.getState().reset()
  useDecoder.getState().reset()
  useEnv.setState({ vars: [] })
  useRules.setState({ rules: [] })
  useUi.getState().applySnapshot(s)
  useUi.getState().refreshProjectStats()
  void useEnv.getState().load()
  void useRules.getState().load()
  useTraffic.getState().reset(s.requests)
  useReplay.getState().init(s.replays)
  // Selections point at the previous project's records.
  useNet.setState({ selectedId: null, actionId: null, endpointKey: null, wsId: null, wsSeq: null, observationKey: null })
  usePicker.setState({ from: null, a: null, b: null })
  useWs.getState().reset()
  useNotebook.getState().init(s.findings)
  useNotes.getState().init(s.notes)
  useSites.getState().init(s.siteStatus)
  void useIntruder.getState().loadRuns()
  void useSequences.getState().load()
  void useAuthz.getState().load()
  void useOast.getState().load()
  void useIntercept.getState().load()
}

let changing = false

/** Resolve once the current state has been painted (or shortly after, if the window is hidden and frames are paused). */
const painted = () =>
  Promise.race([
    new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
    new Promise<void>((r) => setTimeout(r, 50))
  ])

/**
 * Open, create or delete a project. The main process swaps everything over and
 * returns the new snapshot. Receiving and rendering a large project blocks this
 * thread for a moment, so the spinner labelled `label` is put up and painted
 * *before* starting (it fades in after a delay in CSS, so quick switches never
 * show it, and its animation runs off the main thread). Failures are reported
 * instead of silently ignored.
 */
export async function changeProject(label: string, run: () => Promise<AppSnapshot | null>, done?: (s: AppSnapshot) => string): Promise<void> {
  if (changing) return
  changing = true
  const ui = useUi.getState()
  useUi.setState({ busy: label })
  try {
    await painted()
    await flushDrafts()
    const s = await run()
    if (!s) return
    applyAppSnapshot(s)
    if (done) ui.notify(done(s), 'success')
  } catch (e) {
    ui.notify(`Could not switch project: ${e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e)}`, 'error')
  } finally {
    useUi.setState({ busy: null })
    changing = false
  }
}
