import { readFile, stat } from 'node:fs/promises'
import { basename } from 'node:path'
import type { InterceptResponseSnapshot } from '@shared/intercept'
import type {
  CookieInfo,
  EvidenceInput,
  NetworkRequest,
  NoteLinkInput,
  ReplayRequestSnapshot,
  RequestColorTag
} from '@shared/types'

const VALID_TAG_COLORS = new Set<RequestColorTag>(['red', 'orange', 'yellow', 'green', 'blue', 'purple'])
const NOTE_LINK_KINDS = ['request', 'attempt', 'identityRun', 'endpoint', 'wsFrame', 'observation', 'finding', 'site', 'session']
const EVIDENCE_KINDS = ['request', 'attempt', 'identityRun', 'authz', 'endpoint', 'wsFrame', 'screenshot', 'observation', 'session']

const MIME_BY_EXT: Record<string, string> = {
  txt: 'text/plain',
  json: 'application/json',
  xml: 'application/xml',
  html: 'text/html',
  htm: 'text/html',
  csv: 'text/csv',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  pdf: 'application/pdf',
  zip: 'application/zip'
}

export function addBounded(set: Set<string>, value: string, max: number): void {
  set.add(value)
  while (set.size > max) set.delete(set.values().next().value!)
}

export async function readBoundedFile(filePath: string, maxBytes: number, label: string): Promise<Buffer> {
  const info = await stat(filePath)
  if (!info.isFile()) throw new Error(`${label} must be a regular file.`)
  const mb = Math.round(maxBytes / (1024 * 1024))
  if (info.size > maxBytes) throw new Error(`${label} exceeds the ${mb} MB limit.`)
  const buf = await readFile(filePath)
  if (buf.length > maxBytes) throw new Error(`${label} exceeds the ${mb} MB limit.`)
  return buf
}

/** Strip path separators, traversal segments (`.` / `..`), and control chars from a browser download filename. */
export function sanitizeDownloadFilename(raw: string): string {
  const normalized = String(raw ?? '').replace(/\\/g, '/').replace(/[\x00-\x1f\x7f]/g, '')
  const base = basename(normalized).replace(/^\.+/, '').trim()
  if (!base || base === '.' || base === '..') return 'download'
  return base.slice(0, 200)
}

export function inferAttachmentMimeType(filename: string): string {
  const ext = filename.split('.').pop()?.toLowerCase() ?? ''
  return MIME_BY_EXT[ext] ?? 'application/octet-stream'
}

export function cookieUrl(c: CookieInfo): string {
  const domain = typeof c.domain === 'string' ? c.domain.trim().replace(/^\./, '') : ''
  if (!domain) throw new Error('Cookie domain is required')
  const rawPath = typeof c.path === 'string' ? c.path.trim() : ''
  const path = !rawPath ? '/' : rawPath.startsWith('/') ? rawPath : `/${rawPath}`
  return `${c.secure ? 'https' : 'http'}://${domain}${path}`
}

/** Requests restored from disk belong to a previous run: nothing about them is still in flight. */
export function restored(reqs: NetworkRequest[]): NetworkRequest[] {
  return reqs.map((r) => (r.finished ? r : { ...r, finished: true, ...(r.resourceType === 'WebSocket' ? {} : { failed: r.failed ?? 'interrupted' }) }))
}

export function bodyError(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e)
  if (/No resource with given identifier|No data found/i.test(msg))
    return 'Chromium no longer holds this response body (it was evicted or the page navigated).'
  return msg
}

export function isTerminalCdpError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error)
  return /invalid interceptionid|session with given id not found|target closed|webcontents.*destroyed|debugger is not attached|cannot find context/i.test(msg)
}

export function requireStr(v: unknown, what: string): string {
  if (typeof v !== 'string') throw new Error(`${what} must be a string`)
  return v
}

export function requireObj(v: unknown, what: string): Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`${what} must be an object`)
  return v as Record<string, unknown>
}

export function checkNoteLink(l: unknown): NoteLinkInput {
  const link = l as NoteLinkInput
  if (!link || typeof link !== 'object' || !NOTE_LINK_KINDS.includes(link.kind) || typeof link.summary !== 'string') {
    throw new Error('Invalid note link')
  }
  return { ...link, summary: link.summary.slice(0, 500) }
}

export function checkEvidence(e: unknown): EvidenceInput {
  const ev = e as EvidenceInput
  if (!ev || typeof ev !== 'object' || !EVIDENCE_KINDS.includes(ev.kind) || typeof ev.summary !== 'string') {
    throw new Error('Invalid evidence')
  }
  if (ev.kind === 'screenshot' && (!/^data:image\/(jpeg|png);base64,/.test(ev.dataUrl) || ev.dataUrl.length > 4 * 1024 * 1024)) {
    throw new Error('Invalid screenshot')
  }
  return { ...ev, snapshot: undefined, summary: ev.summary.slice(0, 500) }
}

/** Validates a draft request snapshot persisted by Repeater (allows in-progress URLs & binary/rawWire metadata). */
export function checkDraftSnapshot(v: unknown): ReplayRequestSnapshot {
  const r = v as ReplayRequestSnapshot
  if (!r || typeof r.method !== 'string' || typeof r.url !== 'string' || typeof r.body !== 'string' || !Array.isArray(r.headers)) {
    throw new Error('Invalid request')
  }
  return {
    method: r.method,
    url: r.url,
    body: r.body,
    headers: r.headers.filter((h) => Array.isArray(h) && typeof h[0] === 'string' && typeof h[1] === 'string').map(([n, val]) => [n, val]),
    ...(typeof r.bodyBase64 === 'string' ? { bodyBase64: r.bodyBase64 } : {}),
    ...(typeof r.rawPath === 'string' ? { rawPath: r.rawPath } : {}),
    ...(r.target && typeof r.target === 'object' ? { target: r.target } : {}),
    ...(r.options && typeof r.options === 'object' ? { options: r.options } : {})
  }
}

/** Validates a request snapshot coming from the renderer. */
export function checkSnapshot(v: unknown): ReplayRequestSnapshot {
  const r = v as ReplayRequestSnapshot
  if (!r || typeof r.method !== 'string' || typeof r.url !== 'string' || typeof r.body !== 'string' || !Array.isArray(r.headers))
    throw new Error('Invalid request')
  if (!/^https?:\/\//i.test(r.url)) throw new Error('Only http(s) URLs can be forwarded')
  return {
    method: r.method,
    url: r.url,
    body: r.body,
    headers: r.headers.filter((h) => Array.isArray(h) && typeof h[0] === 'string' && typeof h[1] === 'string').map(([n, val]) => [n, val])
  }
}

/** Validates an intercepted or mock response snapshot coming from the renderer. */
export function checkResponseSnapshot(v: unknown): InterceptResponseSnapshot {
  const r = v as InterceptResponseSnapshot
  if (!r || typeof r.status !== 'number' || !Number.isFinite(r.status) || r.status < 100 || r.status > 599 || typeof r.body !== 'string' || !Array.isArray(r.headers))
    throw new Error('Invalid response')
  return {
    status: Math.round(r.status),
    statusText: typeof r.statusText === 'string' ? r.statusText : '',
    body: r.body,
    base64Encoded: r.base64Encoded === true,
    headers: r.headers.filter((h) => Array.isArray(h) && typeof h[0] === 'string' && typeof h[1] === 'string').map(([n, val]) => [n, val])
  }
}

export function sanitizeReplayDraftPatch(raw: unknown): { name?: string; request?: ReplayRequestSnapshot } {
  const p = requireObj(raw ?? {}, 'patch')
  const out: { name?: string; request?: ReplayRequestSnapshot } = {}
  if (p.name !== undefined) out.name = requireStr(p.name, 'name').slice(0, 160)
  if (p.request !== undefined) out.request = checkDraftSnapshot(p.request)
  return out
}

export function sanitizeAnnotationPatch(raw: unknown): { color?: RequestColorTag | null; note?: string } {
  const p = requireObj(raw ?? {}, 'patch')
  const out: { color?: RequestColorTag | null; note?: string } = {}
  if ('color' in p) {
    if (p.color === null || p.color === '') out.color = null
    else if (typeof p.color === 'string' && VALID_TAG_COLORS.has(p.color as RequestColorTag)) out.color = p.color as RequestColorTag
    else throw new Error('Invalid tag color')
  }
  if (p.note !== undefined) out.note = requireStr(p.note, 'note').slice(0, 1000)
  return out
}
