import { FINDING_SEVERITIES, type Evidence, type Finding, type FindingSeverity, type NoteLink } from './types'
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

export interface ProjectReportOptions extends MarkdownExportOptions {
  projectName: string
  scopePatterns?: string[]
  generatedAt?: number
  /** Include False Positive and Resolved findings (default true). */
  includeClosed?: boolean
}

const SEVERITY_RANK: Record<FindingSeverity, number> = {
  Critical: 0,
  High: 1,
  Medium: 2,
  Low: 3,
  Informational: 4
}

const VALID_SEVERITIES = new Set<string>(FINDING_SEVERITIES)

/** Sort findings from highest severity/CVSS down to informational/unrated. */
export function sortFindingsBySeverity(findings: Finding[]): Finding[] {
  return [...findings].sort((a, b) => {
    const ra = a.severity && VALID_SEVERITIES.has(a.severity) ? SEVERITY_RANK[a.severity] : 5
    const rb = b.severity && VALID_SEVERITIES.has(b.severity) ? SEVERITY_RANK[b.severity] : 5
    if (ra !== rb) return ra - rb
    const ca = typeof a.cvssScore === 'number' && Number.isFinite(a.cvssScore) ? a.cvssScore : -1
    const cb = typeof b.cvssScore === 'number' && Number.isFinite(b.cvssScore) ? b.cvssScore : -1
    if (ca !== cb) return cb - ca
    return a.createdAt - b.createdAt
  })
}

function filterReportFindings(findings: Finding[], includeClosed = true): Finding[] {
  const list = includeClosed ? findings : findings.filter((f) => f.status !== 'False Positive' && f.status !== 'Resolved')
  return sortFindingsBySeverity(list)
}

function safeIsoDate(ts: unknown): string {
  const n = typeof ts === 'number' && Number.isFinite(ts) && Math.abs(ts) <= 8.64e15 ? ts : Date.now()
  return new Date(n).toISOString()
}

function mdLine(s: string): string {
  return s.replace(/[\r\n]+/g, ' ').trim()
}

function mdInlineCode(s: string): string {
  const clean = mdLine(s)
  let maxTicks = 0
  for (const m of clean.matchAll(/`+/g)) if (m[0].length > maxTicks) maxTicks = m[0].length
  const fence = '`'.repeat(maxTicks + 1)
  const pad = clean.startsWith('`') || clean.endsWith('`') ? ' ' : ''
  return `${fence}${pad}${clean}${pad}${fence}`
}

function safeMdRelFile(file: string): string {
  return file.replace(/[\r\n()[\]<>\\]/g, '').replace(/^\.+\//, '')
}

/** A finding as structured Markdown ready for security reports or bug bounty submission. */
export function findingToMarkdown(f: Finding, opts?: MarkdownExportOptions): string {
  const lines = [`## ${mdLine(f.title)}`, '']
  const meta: string[] = [`**Status:** ${mdLine(f.status)}`]
  if (f.severity) meta.push(`**Severity:** ${mdLine(f.severity)}${typeof f.cvssScore === 'number' && Number.isFinite(f.cvssScore) ? ` (CVSS ${f.cvssScore.toFixed(1)})` : ''}`)
  if (f.cwe) meta.push(`**CWE:** ${mdLine(f.cwe)}`)
  if (f.asset) meta.push(`**Asset:** ${mdInlineCode(f.asset)}`)
  lines.push(meta.join(' · '))
  if (f.cvssVector) lines.push(`**CVSS Vector:** ${mdInlineCode(f.cvssVector)}`)
  if (f.tags.length) lines.push(`**Tags:** ${f.tags.map(mdLine).join(', ')}`)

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
      const where = e.kind === 'request' ? ` — ${mdLine(e.url)}` : ''
      if (e.kind === 'screenshot') {
        const file = opts?.screenshotFiles?.get(e.id)
        if (file) {
          lines.push(`- **${KIND_LABEL[e.kind]}:** ${e.summary.replace(/\n+/g, ' ')} (${mdLine(e.url)})`, '', `![${e.summary.replace(/[\[\]\r\n]+/g, ' ')}](./${safeMdRelFile(file)})`, '')
        } else {
          lines.push(`- **${KIND_LABEL[e.kind]}:** ${e.summary.replace(/\n+/g, ' ')} (screenshot of ${mdLine(e.url)})`)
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

const mdCell = (s: string) => s.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim()

/** Full multi-finding engagement report in structured Markdown with severity summary table. */
export function projectReportToMarkdown(findings: Finding[], opts: ProjectReportOptions): string {
  const ordered = filterReportFindings(findings, opts.includeClosed !== false)
  const generated = safeIsoDate(opts.generatedAt)
  const doRedact = opts.redact !== false
  const counts: Record<string, number> = { Critical: 0, High: 0, Medium: 0, Low: 0, Informational: 0, Unrated: 0 }
  for (const f of ordered) {
    const sev = f.severity && VALID_SEVERITIES.has(f.severity) ? f.severity : 'Unrated'
    counts[sev]++
  }

  const lines: string[] = [
    `# Security Assessment Report — ${mdLine(opts.projectName)}`,
    '',
    `**Generated:** ${generated} · **Findings:** ${ordered.length}`
  ]
  if (opts.scopePatterns?.length) lines.push(`**Scope:** ${opts.scopePatterns.map((p) => mdInlineCode(p)).join(', ')}`)
  lines.push(
    '',
    '## Executive Summary',
    '',
    '| Severity | Count |',
    '|---|---:|',
    ...(['Critical', 'High', 'Medium', 'Low', 'Informational', 'Unrated'] as const).map((sev) => `| ${sev} | ${counts[sev]} |`)
  )

  if (ordered.length) {
    lines.push(
      '',
      '| # | Severity | CVSS | Status | CWE | Finding | Asset |',
      '|---:|---|---:|---|---|---|---|',
      ...ordered.map((f, idx) =>
        `| ${idx + 1} | ${f.severity && VALID_SEVERITIES.has(f.severity) ? f.severity : 'Unrated'} | ${typeof f.cvssScore === 'number' && Number.isFinite(f.cvssScore) ? f.cvssScore.toFixed(1) : '—'} | ${mdCell(f.status)} | ${mdCell(f.cwe ?? '—')} | ${mdCell(f.title)} | ${f.asset ? mdInlineCode(mdCell(f.asset)) : '—'} |`
      ),
      '',
      '---',
      ''
    )
    for (let i = 0; i < ordered.length; i++) {
      if (i > 0) lines.push('---', '')
      const section = findingToMarkdown(ordered[i], { ...opts, redact: false }).replace(/^## /, `## ${i + 1}. `)
      lines.push(section.trimEnd(), '')
    }
  } else {
    lines.push('', '_No findings matched the export criteria._', '')
  }

  const raw = lines.join('\n').trimEnd() + '\n'
  return doRedact ? redactText(raw, opts.redactionOptions).text : raw
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : c === '"' ? '&quot;' : '&#39;'))
}

function safeDataImageUrl(url: string): string | null {
  return /^data:image\/(jpeg|png);base64,[A-Za-z0-9+/=\s]+$/.test(url) ? url.replace(/\s+/g, '') : null
}

/**
 * Full multi-finding engagement report as a self-contained, offline, print-ready HTML document.
 * All captured content and analyst text is strictly HTML-escaped (never rendered as raw HTML).
 */
export function projectReportToHtml(findings: Finding[], opts: ProjectReportOptions): string {
  const ordered = filterReportFindings(findings, opts.includeClosed !== false)
  const generated = safeIsoDate(opts.generatedAt)
  const doRedact = opts.redact !== false
  const cleanText = (s: string) => (doRedact ? redactText(s, opts.redactionOptions).text : s)
  const counts: Record<string, number> = { Critical: 0, High: 0, Medium: 0, Low: 0, Informational: 0, Unrated: 0 }
  for (const f of ordered) {
    const sev = f.severity && VALID_SEVERITIES.has(f.severity) ? f.severity : 'Unrated'
    counts[sev]++
  }

  const sevBadge = (sev?: FindingSeverity) => {
    const valid = typeof sev === 'string' && VALID_SEVERITIES.has(sev) ? (sev as FindingSeverity) : undefined
    const label = valid ?? 'Unrated'
    const cls = label.toLowerCase()
    return `<span class="sev sev-${escapeHtml(cls)}">${escapeHtml(label)}</span>`
  }

  const fmtCvss = (score: unknown) => (typeof score === 'number' && Number.isFinite(score) ? score.toFixed(1) : '—')

  const summaryRows = ordered
    .map(
      (f, i) => `<tr>
        <td class="num">${i + 1}</td>
        <td>${sevBadge(f.severity)}</td>
        <td class="num">${fmtCvss(f.cvssScore)}</td>
        <td>${escapeHtml(typeof f.status === 'string' ? f.status : 'Investigating')}</td>
        <td class="mono">${escapeHtml(cleanText(f.cwe || '—'))}</td>
        <td><a href="#finding-${i + 1}">${escapeHtml(cleanText(f.title))}</a></td>
        <td class="mono">${escapeHtml(cleanText(f.asset || '—'))}</td>
      </tr>`
    )
    .join('\n')

  const detailBlocks = ordered
    .map((f, i) => {
      const evList = Array.isArray(f.evidence) ? f.evidence : []
      const evidenceHtml = evList.length
        ? `<section class="sub"><h3>Evidence</h3>${evList
            .map((e) => {
              const summary = escapeHtml(cleanText((typeof e.summary === 'string' ? e.summary : '').replace(/\n+/g, ' ')))
              const kind = escapeHtml(KIND_LABEL[e.kind] ?? 'Evidence')
              if (e.kind === 'screenshot') {
                const safeSrc = safeDataImageUrl(e.dataUrl)
                const caption = escapeHtml(cleanText(e.url))
                return `<figure class="ev-card"><div class="ev-head"><strong>${kind}:</strong> ${summary} <span class="muted mono">(${caption})</span></div>${
                  safeSrc ? `<img src="${safeSrc}" alt="${summary}" />` : ''
                }</figure>`
              }
              const where = e.kind === 'request' ? ` — <span class="mono">${escapeHtml(cleanText(e.url))}</span>` : ''
              const snap = e.snapshot ? `<pre class="code">${escapeHtml(cleanText(evidenceSnapshotText(e.snapshot)))}</pre>` : ''
              return `<div class="ev-card"><div class="ev-head"><strong>${kind}:</strong> ${summary}${where}</div>${snap}</div>`
            })
            .join('')}</section>`
        : ''

      const block = (label: string, text?: string) =>
        text?.trim() ? `<section class="sub"><h3>${label}</h3><div class="prose">${escapeHtml(cleanText(text.trim()))}</div></section>` : ''

      const tags = Array.isArray(f.tags) ? f.tags.filter((t): t is string => typeof t === 'string') : []
      return `<article class="finding" id="finding-${i + 1}">
        <header class="finding-head">
          <h2>${i + 1}. ${escapeHtml(cleanText(f.title))}</h2>
          <div class="meta">
            ${sevBadge(f.severity)}
            ${typeof f.cvssScore === 'number' && Number.isFinite(f.cvssScore) ? `<span class="pill mono">CVSS ${f.cvssScore.toFixed(1)}</span>` : ''}
            <span class="pill">${escapeHtml(typeof f.status === 'string' ? f.status : 'Investigating')}</span>
            ${f.cwe ? `<span class="pill mono">${escapeHtml(cleanText(f.cwe))}</span>` : ''}
            ${f.asset ? `<span class="pill mono">${escapeHtml(cleanText(f.asset))}</span>` : ''}
          </div>
          ${f.cvssVector ? `<div class="small mono muted">Vector: ${escapeHtml(cleanText(f.cvssVector))}</div>` : ''}
          ${tags.length ? `<div class="small muted">Tags: ${escapeHtml(cleanText(tags.join(', ')))}</div>` : ''}
        </header>
        ${block('Summary', f.notes)}
        ${block('Steps to Reproduce', f.steps)}
        ${block('Impact', f.impact)}
        ${block('Remediation', f.remediation)}
        ${evidenceHtml}
      </article>`
    })
    .join('\n')

  const scopeHtml = opts.scopePatterns?.length
    ? `<div class="small muted"><strong>Scope:</strong> ${opts.scopePatterns.map((p) => `<code>${escapeHtml(cleanText(p))}</code>`).join(' ')}</div>`
    : ''

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none';" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Security Assessment Report — ${escapeHtml(cleanText(opts.projectName))}</title>
<style>
  :root{--bg:#f8fafc;--card:#ffffff;--ink:#0f172a;--muted:#475569;--border:#e2e8f0;--code-bg:#0f172a;--code-ink:#e2e8f0}
  *{box-sizing:border-box}
  body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}
  main{max-width:1020px;margin:0 auto;padding:32px 24px 64px}
  h1{font-size:24px;margin:0 0 6px} h2{font-size:18px;margin:0 0 8px} h3{font-size:13px;text-transform:uppercase;letter-spacing:.04em;color:var(--muted);margin:14px 0 6px}
  a{color:#2563eb;text-decoration:none} a:hover{text-decoration:underline}
  .mono{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12.5px}
  .small{font-size:12.5px} .muted{color:var(--muted)} .num{text-align:right;font-variant-numeric:tabular-nums}
  .report-head{background:var(--card);border:1px solid var(--border);border-radius:10px;padding:20px 24px;margin-bottom:20px}
  .stats{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:10px;margin:16px 0}
  .stat{background:var(--card);border:1px solid var(--border);border-radius:8px;padding:10px 12px;text-align:center}
  .stat strong{display:block;font-size:20px} .stat span{font-size:11px;text-transform:uppercase;color:var(--muted)}
  table{width:100%;border-collapse:collapse;background:var(--card);border:1px solid var(--border);border-radius:8px;overflow:hidden;margin-bottom:24px}
  th,td{padding:8px 10px;border-bottom:1px solid var(--border);text-align:left;vertical-align:top}
  th{background:#f1f5f9;font-size:12px;color:var(--muted);text-transform:uppercase;letter-spacing:.03em}
  tr:last-child td{border-bottom:none}
  .finding{background:var(--card);border:1px solid var(--border);border-radius:10px;padding:20px 24px;margin-bottom:18px;page-break-inside:avoid}
  .finding-head{border-bottom:1px solid var(--border);padding-bottom:12px;margin-bottom:12px}
  .meta{display:flex;flex-wrap:wrap;gap:6px;margin:6px 0}
  .pill,.sev{display:inline-block;padding:2px 8px;border-radius:999px;font-size:12px;font-weight:600;border:1px solid var(--border);background:#f8fafc}
  .sev-critical{background:#fee2e2;color:#991b1b;border-color:#fca5a5}
  .sev-high{background:#ffedd5;color:#9a3412;border-color:#fdba74}
  .sev-medium{background:#fef9c3;color:#854d0e;border-color:#fde047}
  .sev-low{background:#dbeafe;color:#1e40af;border-color:#93c5fd}
  .sev-informational,.sev-unrated{background:#f1f5f9;color:#334155;border-color:#cbd5e1}
  .prose{white-space:pre-wrap}
  .ev-card{border:1px solid var(--border);border-radius:8px;padding:10px 12px;margin:8px 0;background:#f8fafc}
  .ev-card img{max-width:100%;height:auto;border:1px solid var(--border);border-radius:6px;margin-top:8px;display:block}
  .code{background:var(--code-bg);color:var(--code-ink);padding:12px;border-radius:6px;overflow:auto;font:12px/1.5 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;white-space:pre-wrap;word-break:break-word;margin:8px 0 0}
  @media print{body{background:#fff} main{padding:0} .finding,.report-head,table{box-shadow:none}}
</style>
</head>
<body>
<main>
  <header class="report-head">
    <h1>Security Assessment Report — ${escapeHtml(cleanText(opts.projectName))}</h1>
    <div class="small muted">Generated ${escapeHtml(generated)} · ${ordered.length} finding${ordered.length === 1 ? '' : 's'}${doRedact ? ' · Credentials & PII redacted' : ''}</div>
    ${scopeHtml}
  </header>
  <section class="stats">
    ${(['Critical', 'High', 'Medium', 'Low', 'Informational', 'Unrated'] as const)
      .map((s) => `<div class="stat"><strong>${counts[s]}</strong><span>${s}</span></div>`)
      .join('')}
  </section>
  ${
    ordered.length
      ? `<table>
          <thead><tr><th class="num">#</th><th>Severity</th><th class="num">CVSS</th><th>Status</th><th>CWE</th><th>Finding</th><th>Asset</th></tr></thead>
          <tbody>${summaryRows}</tbody>
        </table>
        ${detailBlocks}`
      : '<p class="muted">No findings matched the export criteria.</p>'
  }
</main>
</body>
</html>
`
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
