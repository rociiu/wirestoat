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

  forget(sessionId: string): void {
    this.seen.delete(sessionId)
  }
}
