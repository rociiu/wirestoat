import type { Header, NetworkRequest } from '@shared/types'
import { authHeadersOf, type SeenAuth } from '@shared/identity'

/**
 * Remembers the auth headers (Authorization, API keys, CSRF tokens…) each
 * identity's own pages sent, per host. Replay As needs them because tokens kept
 * in JS memory or localStorage never reach the cookie jar.
 */
export class AuthTracker {
  private seen = new Map<string, Map<string, SeenAuth>>()

  constructor(
    private persist: (sessionId: string, host: string, changed: Header[], at: number) => void,
    private customHeaders: () => string[] = () => []
  ) {}

  reset(data: Map<string, SeenAuth[]>): void {
    this.seen = new Map([...data].map(([sid, recs]) => [sid, new Map(recs.map((r) => [r.host, { ...r, headers: r.headers.map(([k, v]): Header => [k.toLowerCase(), v]) }]))]))
  }

  observe(req: Pick<NetworkRequest, 'sessionId' | 'host' | 'headers' | 'timestamp'> & { url?: string }): void {
    const auth = authHeadersOf(req.headers, this.customHeaders())
    if (!auth.length || !req.host) return
    let origin = req.host
    if (req.url) {
      try {
        origin = new URL(req.url).origin
      } catch {
        origin = req.host
      }
    }
    let bySession = this.seen.get(req.sessionId)
    if (!bySession) this.seen.set(req.sessionId, (bySession = new Map()))
    let rec = bySession.get(origin)
    if (!rec) bySession.set(origin, (rec = { host: origin, headers: [], updatedAt: 0 }))
    if (req.timestamp < rec.updatedAt) return
    const changed: Header[] = []
    for (const [k, v] of auth) {
      const name = k.toLowerCase()
      const cur = rec.headers.find(([n]) => n === name)
      if (cur?.[1] === v) continue
      if (cur) cur[1] = v
      else rec.headers.push([name, v])
      changed.push([name, v])
    }
    rec.updatedAt = Math.max(rec.updatedAt, req.timestamp)
    if (changed.length) this.persist(req.sessionId, origin, changed, rec.updatedAt)
  }

  records(sessionId: string): SeenAuth[] {
    return [...(this.seen.get(sessionId)?.values() ?? [])]
  }

  /** Manually set or override an auth header for an identity + origin (for headless/API engagements). */
  setManual(sessionId: string, origin: string, name: string, value: string, at = Date.now()): SeenAuth[] {
    const cleanOrigin = origin.trim().replace(/\/+$/, '').toLowerCase()
    const cleanName = name.trim().toLowerCase()
    if (!cleanOrigin || !cleanName) return this.records(sessionId)
    let bySession = this.seen.get(sessionId)
    if (!bySession) this.seen.set(sessionId, (bySession = new Map()))
    let rec = bySession.get(cleanOrigin)
    if (!rec) bySession.set(cleanOrigin, (rec = { host: cleanOrigin, headers: [], updatedAt: at }))
    const cur = rec.headers.find(([n]) => n === cleanName)
    if (cur) cur[1] = value
    else rec.headers.push([cleanName, value])
    rec.updatedAt = Math.max(rec.updatedAt, at)
    this.persist(sessionId, cleanOrigin, [[cleanName, value]], rec.updatedAt)
    return this.records(sessionId)
  }

  /** Remove one auth header (or all headers for an origin) from an identity. */
  removeManual(sessionId: string, origin: string, name?: string): SeenAuth[] {
    const cleanOrigin = origin.trim().replace(/\/+$/, '').toLowerCase()
    const bySession = this.seen.get(sessionId)
    if (!bySession) return []
    if (!name) {
      bySession.delete(cleanOrigin)
    } else {
      const rec = bySession.get(cleanOrigin)
      if (rec) {
        const lower = name.trim().toLowerCase()
        rec.headers = rec.headers.filter(([n]) => n !== lower)
        if (!rec.headers.length) bySession.delete(cleanOrigin)
      }
    }
    return this.records(sessionId)
  }

  forget(sessionId: string): void {
    this.seen.delete(sessionId)
  }
}
