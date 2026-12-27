import type { Evidence, Finding, NoteLink } from './types'
import { evidenceSnapshotText, fencedEvidence } from './evidence'

const KIND_LABEL: Record<Evidence['kind'], string> = {
  request: 'Request',
  attempt: 'Replay attempt',
  identityRun: 'Replay As',
  authz: 'Auto-Authz',
  endpoint: 'Endpoint',
  wsFrame: 'WebSocket message',
  screenshot: 'Screenshot',
  observation: 'Observation',
  session: 'Session'
}

export function evidenceLabel(e: Evidence): string {
  return KIND_LABEL[e.kind]
}

/** A finding as Markdown, for pasting into a report or ticket. Screenshots are referenced, not embedded. */
export function findingToMarkdown(f: Finding): string {
  const lines = [`## ${f.title}`, '', `**Status:** ${f.status}`]
  if (f.tags.length) lines.push(`**Tags:** ${f.tags.join(', ')}`)
  if (f.notes.trim()) lines.push('', f.notes.trim())
  if (f.evidence.length) {
    lines.push('', '### Evidence', '')
    for (const e of f.evidence) {
      const where = e.kind === 'request' ? ` — ${e.url}` : ''
      lines.push(`- **${KIND_LABEL[e.kind]}:** ${e.summary.replace(/\n+/g, ' ')}${e.kind === 'screenshot' ? ` (screenshot of ${e.url})` : where}`)
      if (e.snapshot) lines.push('', fencedEvidence(evidenceSnapshotText(e.snapshot)), '')
    }
  }
  return lines.join('\n') + '\n'
}

const LINK_LABEL: Record<NoteLink['kind'], string> = {
  request: 'Request',
  attempt: 'Replay attempt',
  identityRun: 'Replay As',
  endpoint: 'Endpoint',
  wsFrame: 'WebSocket message',
  observation: 'Observation',
  finding: 'Finding',
  site: 'Site',
  session: 'Session'
}

export function noteLinkLabel(l: Pick<NoteLink, 'kind'>): string {
  return LINK_LABEL[l.kind]
}
