import type { EvidenceSnapshot } from './types'
import { formatRawRequest } from './http'

function safeIso(ts: unknown): string {
  const n = typeof ts === 'number' && Number.isFinite(ts) && Math.abs(ts) <= 8.64e15 ? ts : Date.now()
  return new Date(n).toISOString()
}

/** A portable, readable rendering of an immutable snapshot. Binary bodies remain base64. */
export function evidenceSnapshotText(s: EvidenceSnapshot): string {
  const parts = [`Saved at: ${safeIso(s.savedAt)}`]
  for (const error of s.unavailable) parts.push(`Incomplete evidence: ${error}`)
  if (s.request) {
    parts.push(formatRawRequest({ method: s.request.method, url: s.request.url, headers: s.request.headers, body: s.requestBody ?? s.request.postData ?? '' }))
    if (s.request.response) {
      const r = s.request.response
      parts.push(`${r.protocol} ${r.status} ${r.statusText}\n${r.headers.map(([k, v]) => `${k}: ${v}`).join('\n')}\n\n${s.responseBody ? (s.responseBody.base64Encoded ? 'Body (base64):\n' : '') + s.responseBody.body : '[body unavailable]'}`)
    }
  }
  for (const a of s.attempts ?? []) {
    parts.push(`Attempt ${a.number}${a.identity ? ` as ${a.identity.name}` : ''}\n${formatRawRequest(a.request)}`)
    if (a.response) parts.push(`${a.response.httpVersion} ${a.response.status} ${a.response.statusText}\n${a.response.headers.map(([k, v]) => `${k}: ${v}`).join('\n')}\n\n${a.response.bodyBase64 !== undefined ? 'Body (base64):\n' + a.response.bodyBase64 : a.response.body}`)
    else parts.push(a.error ?? 'No response')
  }
  if (s.frame) parts.push(`WebSocket ${s.frame.direction} #${s.frame.seq}${s.frame.opcode === 2 ? ' (base64)' : ''}\n${s.frame.data}`)
  if (s.details) parts.push(s.details)
  return parts.join('\n\n')
}

export function fencedEvidence(text: string): string {
  let longest = 2
  for (const m of text.matchAll(/`+/g)) {
    if (m[0].length > longest) longest = m[0].length
  }
  const fence = '`'.repeat(longest + 1)
  return `${fence}text\n${text}\n${fence}`
}
