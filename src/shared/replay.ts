import type { ReplayAttempt, ReplayRequest, ReplayRequestSnapshot, NetworkRequest } from './types'

export function nextAttemptNumber(attempts: Pick<ReplayAttempt, 'number'>[]): number {
  return attempts.reduce((max, a) => Math.max(max, a.number), 0) + 1
}

/** Short label for the attempt list: "Attempt 2  403  112 B  61 ms" is built from these fields. */
export function attemptSummary(a: ReplayAttempt): { label: string; status: string; size: number | undefined; durationMs: number } {
  return {
    label: `Attempt ${a.number}`,
    status: a.response ? String(a.response.status) : 'ERR',
    size: a.response?.size,
    durationMs: a.durationMs
  }
}

const SKIP_ON_CLONE = new Set([':method', ':path', ':authority', ':scheme'])

/** Build an editable replay request from a captured request. */
export function replayFromCaptured(req: NetworkRequest, body?: string): ReplayRequestSnapshot {
  return {
    method: req.method,
    url: req.url,
    headers: req.headers.filter(([k]) => !SKIP_ON_CLONE.has(k.toLowerCase())),
    body: body ?? req.postData ?? ''
  }
}

export function replayName(req: Pick<ReplayRequest, 'request'>): string {
  try {
    const u = new URL(req.request.url)
    return `${req.request.method} ${u.pathname}`
  } catch {
    return req.request.method
  }
}
