import { useUi } from '@/store'
import { NetworkView } from './network/NetworkView'
import { ReplayView } from './replay/ReplayView'
import { CompareView } from './compare/CompareView'
import { DecoderView } from './DecoderView'
import { StorageView } from './StorageView'
import { Toggle } from './network/parts'

/** Replay's sub-view switch; rendered at the start of the view's own toolbar row to save a row. */
function ReplayModes() {
  const mode = useUi((s) => s.subViews.replay)
  const setSubView = useUi((s) => s.setSubView)
  return (
    <Toggle
      value={mode}
      onChange={(v) => setSubView('replay', v as 'requests' | 'compare')}
      options={[
        { id: 'requests', label: 'Requests' },
        { id: 'compare', label: 'Compare' }
      ]}
    />
  )
}

/** Hosts the workspace selected in the panel header. */
export function WorkspaceView() {
  const tab = useUi((s) => s.workspaceTab)
  const replayMode = useUi((s) => s.subViews.replay)
  switch (tab) {
    case 'traffic':
      return <NetworkView />
    case 'replay':
      return replayMode === 'compare' ? <CompareView lead={<ReplayModes />} /> : <ReplayView lead={<ReplayModes />} />
    case 'page':
      return <StorageView />
    case 'decoder':
      return <DecoderView />
  }
}
