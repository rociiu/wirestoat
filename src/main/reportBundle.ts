import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { findingToMarkdown, projectReportToHtml, projectReportToMarkdown, sortFindingsBySeverity } from '@shared/notebook'
import type { Finding } from '@shared/types'

export async function publishBundle(parentDir: string, f: Finding, redact = true) {
  await mkdir(parentDir, { recursive: true })
  // Stage on the destination filesystem so the final rename publishes all files together.
  const staging = await mkdtemp(join(parentDir, '.wirestoat-'))
  try {
    const slug = f.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'finding'
    const bundleDir = join(parentDir, `${slug}-report-${randomUUID()}`)
    const screenshotFiles = new Map<string, string>()
    const files: string[] = []
    let shotNum = 0
    for (const ev of f.evidence) {
      if (ev.kind !== 'screenshot') continue
      const m = ev.dataUrl.match(/^data:image\/(jpeg|png);base64,(.+)$/)
      if (!m) continue
      const ext = m[1] === 'png' ? 'png' : 'jpg'
      const filename = `screenshot-${++shotNum}.${ext}`
      await writeFile(join(staging, filename), Buffer.from(m[2], 'base64'))
      screenshotFiles.set(ev.id, filename)
      files.push(filename)
    }
    const md = findingToMarkdown(f, { redact, screenshotFiles })
    await writeFile(join(staging, 'report.md'), md, 'utf8')
    files.unshift('report.md')
    await rename(staging, bundleDir)
    return { dir: bundleDir, files }
  } catch (error) {
    await rm(staging, { recursive: true, force: true })
    throw error
  }
}

/**
 * Publish a combined multi-finding engagement report bundle containing:
 * `report.md` (with relative screenshot links), `report.html` (standalone printable HTML),
 * and every finding's extracted screenshot files.
 */
export async function publishProjectBundle(
  parentDir: string,
  projectName: string,
  findings: Finding[],
  opts?: { redact?: boolean; includeClosed?: boolean; scopePatterns?: string[] }
): Promise<{ path: string; files: string[]; count: number }> {
  await mkdir(parentDir, { recursive: true })
  const staging = await mkdtemp(join(parentDir, '.wirestoat-'))
  const redact = opts?.redact !== false
  const includeClosed = opts?.includeClosed !== false
  const ordered = sortFindingsBySeverity(
    includeClosed ? findings : findings.filter((f) => f.status !== 'False Positive' && f.status !== 'Resolved')
  )
  try {
    const slug = projectName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'project'
    const bundleDir = join(parentDir, `${slug}-engagement-report-${randomUUID().slice(0, 8)}`)
    const screenshotFiles = new Map<string, string>()
    const files: string[] = []
    for (let i = 0; i < ordered.length; i++) {
      let shotNum = 0
      for (const ev of ordered[i].evidence) {
        if (ev.kind !== 'screenshot') continue
        const m = ev.dataUrl.match(/^data:image\/(jpeg|png);base64,(.+)$/)
        if (!m) continue
        const ext = m[1] === 'png' ? 'png' : 'jpg'
        const filename = `finding-${i + 1}-screenshot-${++shotNum}.${ext}`
        await writeFile(join(staging, filename), Buffer.from(m[2], 'base64'))
        screenshotFiles.set(ev.id, filename)
        files.push(filename)
      }
    }
    const md = projectReportToMarkdown(ordered, {
      projectName,
      scopePatterns: opts?.scopePatterns,
      redact,
      includeClosed: true,
      screenshotFiles
    })
    const html = projectReportToHtml(ordered, {
      projectName,
      scopePatterns: opts?.scopePatterns,
      redact,
      includeClosed: true
    })
    await writeFile(join(staging, 'report.md'), md, 'utf8')
    await writeFile(join(staging, 'report.html'), html, 'utf8')
    files.unshift('report.md', 'report.html')
    await rename(staging, bundleDir)
    return { path: bundleDir, files, count: ordered.length }
  } catch (error) {
    await rm(staging, { recursive: true, force: true })
    throw error
  }
}

/** Write a single self-contained, offline, printable HTML engagement report. */
export async function publishProjectHtml(
  filePath: string,
  projectName: string,
  findings: Finding[],
  opts?: { redact?: boolean; includeClosed?: boolean; scopePatterns?: string[] }
): Promise<{ path: string; files: string[]; count: number }> {
  const includeClosed = opts?.includeClosed !== false
  const ordered = sortFindingsBySeverity(
    includeClosed ? findings : findings.filter((f) => f.status !== 'False Positive' && f.status !== 'Resolved')
  )
  const html = projectReportToHtml(ordered, {
    projectName,
    scopePatterns: opts?.scopePatterns,
    redact: opts?.redact !== false,
    includeClosed: true
  })
  await writeFile(filePath, html, 'utf8')
  return { path: filePath, files: [filePath], count: ordered.length }
}
