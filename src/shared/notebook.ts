import type { Evidence, Finding, NoteLink } from './types'
import { evidenceSnapshotText, fencedEvidence } from './evidence'
import { redactText, type RedactionOptions } from './redaction'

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

export interface MarkdownExportOptions {
  redact?: boolean
  redactionOptions?: RedactionOptions
  /** Map of screenshot evidence id -> relative filename (e.g. `screenshot-1.jpg`) when exporting a bundle. */
  screenshotFiles?: Map<string, string>
}

/** A finding as structured Markdown ready for security reports or bug bounty submission. */
export function findingToMarkdown(f: Finding, opts?: MarkdownExportOptions): string {
  const lines = [`## ${f.title}`, '']
  const meta: string[] = [`**Status:** ${f.status}`]
  if (f.severity) meta.push(`**Severity:** ${f.severity}${f.cvssScore !== undefined ? ` (CVSS ${f.cvssScore.toFixed(1)})` : ''}`)
  if (f.cwe) meta.push(`**CWE:** ${f.cwe}`)
  if (f.asset) meta.push(`**Asset:** \`${f.asset}\``)
  lines.push(meta.join(' · '))
  if (f.cvssVector) lines.push(`**CVSS Vector:** \`${f.cvssVector}\``)
  if (f.tags.length) lines.push(`**Tags:** ${f.tags.join(', ')}`)

  if (f.notes.trim()) {
    if (f.steps?.trim() || f.impact?.trim() || f.remediation?.trim()) lines.push('', '### Summary', '', f.notes.trim())
    else lines.push('', f.notes.trim())
  }
  if (f.steps?.trim()) lines.push('', '### Steps to Reproduce', '', f.steps.trim())
  if (f.impact?.trim()) lines.push('', '### Impact', '', f.impact.trim())
  if (f.remediation?.trim()) lines.push('', '### Remediation', '', f.remediation.trim())

  if (f.evidence.length) {
    lines.push('', '### Evidence', '')
    for (const e of f.evidence) {
      const where = e.kind === 'request' ? ` — ${e.url}` : ''
      if (e.kind === 'screenshot') {
        const file = opts?.screenshotFiles?.get(e.id)
        if (file) {
          lines.push(`- **${KIND_LABEL[e.kind]}:** ${e.summary.replace(/\n+/g, ' ')} (${e.url})`, '', `![${e.summary.replace(/[\[\]\n]+/g, ' ')}](./${file})`, '')
        } else {
          lines.push(`- **${KIND_LABEL[e.kind]}:** ${e.summary.replace(/\n+/g, ' ')} (screenshot of ${e.url})`)
        }
      } else {
        lines.push(`- **${KIND_LABEL[e.kind]}:** ${e.summary.replace(/\n+/g, ' ')}${where}`)
        if (e.snapshot) lines.push('', fencedEvidence(evidenceSnapshotText(e.snapshot)), '')
      }
    }
  }
  const raw = lines.join('\n') + '\n'
  return opts?.redact ? redactText(raw, opts.redactionOptions).text : raw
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
