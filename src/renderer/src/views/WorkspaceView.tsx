import { useUi, type SubViews } from '@/store'
import { useTraffic } from '@/traffic'
import { NetworkView } from './network/NetworkView'
import { ReplayView } from './replay/ReplayView'
import { CompareView } from './compare/CompareView'
import { IntruderView } from './replay/IntruderView'
import { AuthzView } from './AuthzView'
import { SequencesView } from './automate/SequencesView'
import { SitemapView } from './traffic/SitemapView'
import { DecoderView } from './DecoderView'
import { StorageView } from './StorageView'
import { NotebookView } from './notebook/NotebookView'
import { NotesView } from './notebook/NotesView'
import { ActionsView } from './traffic/ActionsView'
import { EndpointsView } from './traffic/EndpointsView'
import { WebSocketsView } from './traffic/WebSocketsView'
import { JsReconView } from './traffic/JsReconView'
import { Toggle } from './network/parts'
import { OverviewView } from './page/OverviewView'
import { ObservationsView } from './page/ObservationsView'
import { DomMonitorView } from './page/DomMonitorView'
import { OastView } from './OastView'
import { SitesView } from './SitesView'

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
        { id: 'compare', label: 'Comparer' }
      ]}
    />
  )
}

function TrafficModes() {
  const mode = useUi((s) => s.subViews.traffic)
  const setSubView = useUi((s) => s.setSubView)
  return (
    <Toggle
      value={mode}
      onChange={(v) => setSubView('traffic', v as SubViews['traffic'])}
      options={[
        { id: 'requests', label: 'Requests' },
        { id: 'actions', label: 'Actions' },
        { id: 'endpoints', label: 'Endpoints' },
        { id: 'websockets', label: 'WebSockets' },
        { id: 'jsrecon', label: 'JS Recon' }
      ]}
    />
  )
}

function PageModes() {
  const mode = useUi((s) => s.subViews.page)
  const setSubView = useUi((s) => s.setSubView)
  return (
    <Toggle
      value={mode === 'overview' || mode === 'observations' || mode === 'dom' ? mode : 'storage'}
      onChange={(v) => setSubView('page', (v === 'storage' ? 'cookies' : v) as SubViews['page'])}
      options={[
        { id: 'overview', label: 'Overview' },
        { id: 'observations', label: 'Observations' },
        { id: 'storage', label: 'Storage' },
        { id: 'dom', label: 'DOM & postMessage' }
      ]}
    />
  )
}

/** Hosts the workspace selected in the panel header. */
export function WorkspaceView() {
  const tab = useUi((s) => s.workspaceTab)
  const replayMode = useUi((s) => s.subViews.replay)
  const trafficMode = useUi((s) => s.subViews.traffic)
  const pageMode = useUi((s) => s.subViews.page)
  switch (tab) {
    case 'traffic':
      return trafficMode === 'actions' ? (
        <ActionsView lead={<TrafficModes />} />
      ) : trafficMode === 'endpoints' ? (
        <EndpointsView lead={<TrafficModes />} />
      ) : trafficMode === 'websockets' ? (
        <WebSocketsView lead={<TrafficModes />} />
      ) : trafficMode === 'jsrecon' ? (
        <JsReconView lead={<TrafficModes />} />
      ) : (
        <NetworkView lead={<TrafficModes />} />
      )
    case 'replay':
      return replayMode === 'compare' ? <CompareView lead={<ReplayModes />} /> : <ReplayView lead={<ReplayModes />} />
    case 'sitemap':
      return <SitemapView />
    case 'intruder':
      return <IntruderView />
    case 'authz':
      return <AuthzView />
    case 'automate':
      return <SequencesView />
    case 'page':
      return pageMode === 'overview' ? (
        <OverviewView lead={<PageModes />} />
      ) : pageMode === 'observations' ? (
        <ObservationsView lead={<PageModes />} />
      ) : pageMode === 'dom' ? (
        <DomMonitorView lead={<PageModes />} />
      ) : (
        <StorageView lead={<PageModes />} />
      )
    case 'notebook':
      return <NotebookView />
    case 'notes':
      return <NotesView />
    case 'decoder':
      return <DecoderView />
    case 'oast':
      return <OastView />
    case 'sites':
      return <SitesView />
    case 'browser':
      return null
  }
}
