import type { BrowserSession, NetworkRequest, NoteLink, NoteLinkInput, WsFrame } from '@shared/types'
import type { Endpoint } from '@shared/endpoints'
import { useUi } from '@/store'
import { useTraffic } from '@/traffic'
import { useNotebook } from '@/notebookStore'
import { useNotes, addToNote } from '@/notesStore'
import { openEvidence, sessionSummary } from './evidence'
import { statusText } from './requests'

/** Navigate to the object a note link points at. Returns false when it is gone. */
export function openNoteLink(l: NoteLink): boolean {
  const ui = useUi.getState()
  switch (l.kind) {
    case 'finding': {
      if (!useNotebook.getState().findings.some((f) => f.id === l.findingId)) return false
      useNotebook.getState().select(l.findingId)
      ui.showWorkspace('notebook')
      return true
    }
    case 'site':
      ui.setSiteFilter(l.host)
      ui.showWorkspace('traffic', 'requests')
      return true
    default:
      // request / attempt / endpoint / wsFrame / observation share the evidence navigator.
      return openEvidence(l as never)
  }
}

/** Right-click → Add to Note, for the objects a note can link. */
export function addRequestToNote(r: NetworkRequest): void {
  const who = useUi.getState().sessions.find((s) => s.id === r.sessionId)?.name
  const summary = `${r.method} ${r.path}${r.query ? `?${r.query}` : ''} → ${statusText(r)}${who ? ` (as ${who})` : ''}`
  addToNote({ kind: 'request', requestId: r.id, url: r.url, summary }, `${r.method} ${r.path}`)
}

export function addEndpointToNote(e: Endpoint, label: string): void {
  addToNote({ kind: 'endpoint', endpointKey: e.key, summary: `${label} on ${e.host} · ${e.count} requests` }, label)
}

export function addSiteToNote(host: string): void {
  addToNote({ kind: 'site', host, summary: host }, host)
}

export function addWsFrameToNote(conn: NetworkRequest, f: WsFrame): void {
  const preview = f.opcode === 2 ? `binary, ${f.size} bytes` : f.data.replace(/\s+/g, ' ').slice(0, 120)
  addToNote(
    { kind: 'wsFrame', requestId: conn.id, seq: f.seq, summary: `${f.direction === 'sent' ? '→' : '←'} ${conn.host}${conn.path} #${f.seq}: ${preview}` },
    `WebSocket message on ${conn.path}`
  )
}

export function addFindingToNote(findingId: string, title: string): void {
  addToNote({ kind: 'finding', findingId, summary: title }, title)
}

export function addSessionToNote(s: BrowserSession): void {
  addToNote({ kind: 'session', sessionId: s.id, summary: sessionSummary(s) }, `Session ${s.name}`)
}

export type { NoteLinkInput }
