/**
 * BYO OAST / Webhook Callback Monitor: configure your own callback domain or
 * webhook polling endpoint, generate unique correlation tags (`{{oast}}`), and
 * correlate received DNS/HTTP callbacks back to the originating request.
 */

export type OastMode = 'webhook' | 'interactsh'

export interface OastConfig {
  enabled: boolean
  mode: OastMode
  /** Callback base domain (e.g. `abc123.oast.pro`) or webhook base URL (e.g. `https://hooks.example.com/in`). */
  baseDomain: string
  /** JSON polling URL that returns recent callback events. */
  pollUrl: string
  /** Optional Authorization header value for polling (e.g. `Bearer <token>`). */
  authHeader: string
  /** Polling interval in seconds (5–300). */
  pollIntervalSec: number
}

export interface OastPayloadRecord {
  id: string
  /** Unique short correlation token embedded in the generated callback host/URL. */
  tag: string
  /** Full callback host or URL inserted into a request. */
  payload: string
  label: string
  sourceUrl?: string
  createdAt: number
}

export interface OastCallback {
  id: string
  /** Matched correlation tag, if found. */
  tag?: string
  protocol: 'http' | 'dns' | 'smtp' | 'other'
  remoteAddress?: string
  method?: string
  path?: string
  rawRequest?: string
  rawResponse?: string
  timestamp: number
  matchedPayloadId?: string
  matchedLabel?: string
  matchedSourceUrl?: string
}

export interface OastState {
  config: OastConfig
  payloads: OastPayloadRecord[]
  callbacks: OastCallback[]
  /** Active native Interactsh session domain (when registered with an Interactsh server). */
  interactshDomain?: string
  lastPollAt?: number
  lastError?: string | null
}

export const DEFAULT_OAST_CONFIG: OastConfig = {
  enabled: false,
  mode: 'webhook',
  baseDomain: '',
  pollUrl: '',
  authHeader: '',
  pollIntervalSec: 15
}

export function sanitizeOastConfig(raw: unknown): OastConfig {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_OAST_CONFIG }
  const r = raw as Record<string, unknown>
  const sec = Number(r.pollIntervalSec)
  return {
    enabled: r.enabled === true,
    mode: r.mode === 'interactsh' ? 'interactsh' : 'webhook',
    baseDomain: typeof r.baseDomain === 'string' ? r.baseDomain.trim().replace(/\/+$/, '') : '',
    pollUrl: typeof r.pollUrl === 'string' ? r.pollUrl.trim() : '',
    authHeader: typeof r.authHeader === 'string' ? r.authHeader.trim() : '',
    pollIntervalSec: Number.isFinite(sec) ? Math.max(5, Math.min(300, Math.round(sec))) : DEFAULT_OAST_CONFIG.pollIntervalSec
  }
}

/** Build a concrete callback host or URL containing the correlation `tag`. */
export function buildOastPayload(config: OastConfig, tag: string): string {
  const base = config.baseDomain.trim().replace(/\/+$/, '')
  if (!base) return ''
  if (/^https?:\/\//i.test(base)) return `${base}/${tag}`
  return `${tag}.${base}`
}

function normalizeProtocol(v: unknown): OastCallback['protocol'] {
  const s = String(v ?? '').toLowerCase()
  if (s.includes('http')) return 'http'
  if (s.includes('dns')) return 'dns'
  if (s.includes('smtp')) return 'smtp'
  return 'other'
}

/**
 * Normalize polled JSON from either a generic webhook collector (`[{ id, method, path, body, ... }]`
 * or `{ data: [...] }` / `{ callbacks: [...] }`) or an Interactsh-compatible polling response, and
 * correlate each event against known `OastPayloadRecord` tags.
 */
export function normalizePolledCallbacks(rawJson: unknown, payloads: OastPayloadRecord[]): OastCallback[] {
  const arr = Array.isArray(rawJson)
    ? rawJson
    : rawJson && typeof rawJson === 'object'
      ? ((rawJson as Record<string, unknown>).data ?? (rawJson as Record<string, unknown>).callbacks ?? (rawJson as Record<string, unknown>).events)
      : null
  if (!Array.isArray(arr)) return []

  const out: OastCallback[] = []
  for (let i = 0; i < arr.length; i++) {
    const item = arr[i]
    if (!item || typeof item !== 'object') continue
    const e = item as Record<string, unknown>
    const rawRequest =
      typeof e['raw-request'] === 'string'
        ? e['raw-request']
        : typeof e.rawRequest === 'string'
          ? e.rawRequest
          : typeof e.body === 'string'
            ? e.body
            : JSON.stringify(e, null, 2)
    const rawResponse = typeof e['raw-response'] === 'string' ? e['raw-response'] : typeof e.rawResponse === 'string' ? e.rawResponse : undefined
    const method = typeof e.method === 'string' ? e.method : undefined
    const path = typeof e.path === 'string' ? e.path : typeof e.url === 'string' ? e.url : typeof e['full-id'] === 'string' ? e['full-id'] : undefined
    const remoteAddress = typeof e['remote-address'] === 'string' ? e['remote-address'] : typeof e.remoteAddress === 'string' ? e.remoteAddress : typeof e.ip === 'string' ? e.ip : undefined
    const tsRaw = e.timestamp ?? e.createdAt ?? e.time
    const hasTs = tsRaw !== undefined && tsRaw !== null && tsRaw !== ''
    const ts =
      typeof tsRaw === 'number'
        ? tsRaw > 0 && tsRaw < 1e12
          ? Math.round(tsRaw * 1000)
          : tsRaw
        : typeof tsRaw === 'string'
          ? /^\d+(\.\d+)?$/.test(tsRaw.trim())
            ? Number(tsRaw) < 1e12
              ? Math.round(Number(tsRaw) * 1000)
              : Math.round(Number(tsRaw))
            : Date.parse(tsRaw) || Date.now()
          : Date.now()
    const searchable = `${e['unique-id'] ?? ''} ${e['full-id'] ?? ''} ${path ?? ''} ${e.host ?? ''} ${rawRequest}`.toLowerCase()
    const matched = payloads.find((p) => p.tag && searchable.includes(p.tag.toLowerCase()))
    const proto = normalizeProtocol(e.protocol ?? (method ? 'http' : 'other'))
    const fingerprint = (s: string) => {
      let h = 2166136261
      for (let j = 0; j < s.length; j++) {
        h ^= s.charCodeAt(j)
        h = Math.imul(h, 16777619)
      }
      return (h >>> 0).toString(16)
    }
    const id =
      typeof e.id === 'string' && e.id
        ? e.id
        : `${proto}:${hasTs ? ts : 'no-ts'}:${path ?? ''}:${remoteAddress ?? ''}:${fingerprint(`${method ?? ''}|${e['unique-id'] ?? ''}|${rawRequest.slice(0, 512)}`)}`

    out.push({
      id,
      tag: matched?.tag ?? (typeof e['unique-id'] === 'string' ? e['unique-id'] : undefined),
      protocol: proto,
      remoteAddress,
      method,
      path,
      rawRequest: rawRequest.slice(0, 64 * 1024),
      rawResponse: rawResponse?.slice(0, 32 * 1024),
      timestamp: ts,
      matchedPayloadId: matched?.id,
      matchedLabel: matched?.label,
      matchedSourceUrl: matched?.sourceUrl
    })
  }
  return out
}
