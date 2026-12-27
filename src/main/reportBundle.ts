import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { findingToMarkdown } from '@shared/notebook'
import type { Finding } from '@shared/types'

export async function publishBundle(parentDir: string, f: Finding, redact = true) {
  await mkdir(parentDir, { recursive: true })
  // Stage on the destination filesystem so the final rename publishes all files together.
  const staging = await mkdtemp(join(parentDir, '.tracebit-'))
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
