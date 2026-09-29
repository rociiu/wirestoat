import type { AppSnapshot } from '@shared/types'
import { useNet } from '@/netStore'
import { useReplay } from '@/replayStore'
import { useUi } from '@/store'
import { useTraffic } from '@/traffic'

/** Load a full app snapshot (startup, project switch) into every store. */
export function applyAppSnapshot(s: AppSnapshot): void {
  useUi.getState().applySnapshot(s)
  useTraffic.getState().reset(s.requests)
  useReplay.getState().init(s.replays)
  useNet.getState().select(null)
}
