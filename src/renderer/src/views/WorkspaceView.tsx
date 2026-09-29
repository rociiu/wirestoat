import { useUi } from '@/store'
import { NetworkView } from './network/NetworkView'
import { ReplayView } from './replay/ReplayView'
import { CompareView } from './compare/CompareView'
import { DecoderView } from './DecoderView'
import { StorageView } from './StorageView'

/** Hosts the workspace tab selected in the bottom bar. */
export function WorkspaceView() {
  const tab = useUi((s) => s.workspaceTab)
  switch (tab) {
    case 'network':
      return <NetworkView />
    case 'replay':
      return <ReplayView />
    case 'compare':
      return <CompareView />
    case 'storage':
      return <StorageView />
    case 'decoder':
      return <DecoderView />
  }
}
