import type { Header, NetworkRequest } from '@shared/types'
import { authHeadersOf, type SeenAuth } from '@shared/identity'

/** Normalize an origin or host key so wss:/ws:/default :443/:80 ports map consistently. */
export function normalizeAuthOrigin(input: string): string {
  const trimmed = input.trim().replace(/\/+$/, '')
  if (!trimmed) return ''
  if (/^(https?|wss?):\/\//i.test(trimmed)) {
    try {
      const mapped = trimmed.replace(/^wss:\/\//i, 'https://').replace(/^ws:\/\//i, 'http://')
      return new URL(mapped).origin.toLowerCase()
    } catch {
      return trimmed.toLowerCase()
    }
  }
  return trimmed.toLowerCase()
}

/**
 * Remembers the auth headers (Authorization, API keys, CSRF tokens…) each
 * identity's own pages sent, per host. Replay As needs them because tokens kept
 * in JS memory or localStorage never reach the cookie jar.
 */
export class AuthTracker {
  private seen = new Map<string, Map<string, SeenAuth>>()
  /** Per-(session, origin, lowercase header name) latest timestamp so out-of-order requests with distinct auth headers do not drop each other. */
  private headerUpdatedAt = new Map<string, Map<string, Map<string, number>>>()

  constructor(
    private persist: (sessionId: string, host: string, changed: Header[], at: number) => void,
    private customHeaders: () => string[] = () => []
  ) {}

  private headerTimesFor(sessionId: string, origin: string): Map<string, number> {
    let bySession = this.headerUpdatedAt.get(sessionId)
    if (!bySession) this.headerUpdatedAt.set(sessionId, (bySession = new Map()))
    let byOrigin = bySession.get(origin)
    if (!byOrigin) bySession.set(origin, (byOrigin = new Map()))
    return byOrigin
  }

  reset(data: Map<string, SeenAuth[]>): void {
    this.seen = new Map()
    this.headerUpdatedAt = new Map()
    for (const [sid, recs] of data) {
      const originMap = new Map<string, SeenAuth>()
      const tsByOrigin = new Map<string, Map<string, number>>()
      for (const r of recs) {
        const key = normalizeAuthOrigin(r.host)
        if (!key) continue
        const lowerHeaders = r.headers.map(([k, v]): Header => [k.toLowerCase(), v])
        const existing = originMap.get(key)
        const hdrTs = tsByOrigin.get(key) ?? new Map<string, number>()
        if (!existing) {
          originMap.set(key, { ...r, host: key, headers: lowerHeaders })
          for (const [k] of lowerHeaders) hdrTs.set(k, r.updatedAt)
          tsByOrigin.set(key, hdrTs)
        } else {
          for (const [k, v] of lowerHeaders) {
            if (r.updatedAt < (hdrTs.get(k) ?? -Infinity)) continue
            hdrTs.set(k, r.updatedAt)
            const cur = existing.headers.find(([n]) => n === k)
            if (cur) cur[1] = v
            else existing.headers.push([k, v])
          }
          existing.updatedAt = Math.max(existing.updatedAt, r.updatedAt)
        }
      }
      this.seen.set(sid, originMap)
      this.headerUpdatedAt.set(sid, tsByOrigin)
    }
  }

  observe(req: Pick<NetworkRequest, 'sessionId' | 'host' | 'headers' | 'timestamp'> & { url?: string }): void {
    const auth = authHeadersOf(req.headers, this.customHeaders())
    if (!auth.length || !req.host) return
    const origin = (req.url ? normalizeAuthOrigin(req.url) : '') || normalizeAuthOrigin(req.host)
    if (!origin) return
    let bySession = this.seen.get(req.sessionId)
    if (!bySession) this.seen.set(req.sessionId, (bySession = new Map()))
    let rec = bySession.get(origin)
    if (!rec) bySession.set(origin, (rec = { host: origin, headers: [], updatedAt: 0 }))
    const hdrTimes = this.headerTimesFor(req.sessionId, origin)
    const changed: Header[] = []
    for (const [k, v] of auth) {
      const name = k.toLowerCase()
      const prevTs = hdrTimes.get(name) ?? -Infinity
      if (req.timestamp < prevTs) continue
      hdrTimes.set(name, req.timestamp)
      const cur = rec.headers.find(([n]) => n === name)
      if (cur?.[1] === v) continue
      if (cur) cur[1] = v
      else rec.headers.push([name, v])
      changed.push([name, v])
    }
    if (changed.length) {
      rec.updatedAt = Math.max(rec.updatedAt, req.timestamp)
      this.persist(req.sessionId, origin, changed, rec.updatedAt)
    }
  }

  records(sessionId: string): SeenAuth[] {
    return [...(this.seen.get(sessionId)?.values() ?? [])]
  }

  /** Manually set or override an auth header for an identity + origin (for headless/API engagements). */
  setManual(sessionId: string, origin: string, name: string, value: string, at = Date.now()): SeenAuth[] {
    const cleanOrigin = normalizeAuthOrigin(origin)
    const cleanName = name.trim().toLowerCase()
    if (!cleanOrigin || !cleanName) return this.records(sessionId)
    let bySession = this.seen.get(sessionId)
    if (!bySession) this.seen.set(sessionId, (bySession = new Map()))
    let rec = bySession.get(cleanOrigin)
    if (!rec) bySession.set(cleanOrigin, (rec = { host: cleanOrigin, headers: [], updatedAt: at }))
    const hdrTimes = this.headerTimesFor(sessionId, cleanOrigin)
    hdrTimes.set(cleanName, Math.max(hdrTimes.get(cleanName) ?? 0, at))
    const cur = rec.headers.find(([n]) => n === cleanName)
    if (cur) cur[1] = value
    else rec.headers.push([cleanName, value])
    rec.updatedAt = Math.max(rec.updatedAt, at)
    this.persist(sessionId, cleanOrigin, [[cleanName, value]], rec.updatedAt)
    return this.records(sessionId)
  }

  /** Remove one auth header (or all headers for an origin) from an identity. */
  removeManual(sessionId: string, origin: string, name?: string): SeenAuth[] {
    const cleanOrigin = normalizeAuthOrigin(origin)
    const bySession = this.seen.get(sessionId)
    if (!bySession) return []
    const byOriginTs = this.headerUpdatedAt.get(sessionId)
    if (!name) {
      bySession.delete(cleanOrigin)
      byOriginTs?.delete(cleanOrigin)
    } else {
      const rec = bySession.get(cleanOrigin)
      if (rec) {
        const lower = name.trim().toLowerCase()
        rec.headers = rec.headers.filter(([n]) => n !== lower)
        byOriginTs?.get(cleanOrigin)?.delete(lower)
        if (!rec.headers.length) {
          bySession.delete(cleanOrigin)
          byOriginTs?.delete(cleanOrigin)
        }
      }
    }
    return this.records(sessionId)
  }

  forget(sessionId: string): void {
    this.seen.delete(sessionId)
    this.headerUpdatedAt.delete(sessionId)
  }
}
