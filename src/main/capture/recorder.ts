import type { DomContext, Header, NetworkRequest, RequestInitiator, ResourceType, StackFrame, WsFrame } from '@shared/types'
import { headersFromObject } from '@shared/http'
import { splitUrl } from '@shared/url'

/* eslint-disable @typescript-eslint/no-explicit-any */

export interface RecorderContext {
  tabId: string
  sessionId: string
  newId: () => string
  isInScope: (url: string) => boolean
  onUpdate: (req: NetworkRequest) => void
  /** Returns the user interaction that likely caused a request issued at `wallMs`. */
  correlate?: (wallMs: number) => DomContext | undefined
  onWsFrame?: (frame: WsFrame) => void
}

/** Frame payloads are kept up to this many characters. */
export const MAX_WS_FRAME_CHARS = 64 * 1024

interface RawTiming {
  requestTime: number
  dnsStart: number
  dnsEnd: number
  connectStart: number
  connectEnd: number
  sslStart: number
  sslEnd: number
  sendStart: number
  sendEnd: number
  receiveHeadersEnd: number
}

interface Hop {
  req: NetworkRequest
  /** CDP monotonic seconds when the request started. */
  t0: number
  rawTiming?: RawTiming
  requestExtraReceived?: boolean
  responseExtra?: Header[]
  responseExtraStatus?: number
  servedFromCache?: boolean
  extraExpected?: boolean
}

function isRedirectExtra(hop: Hop): boolean {
  if (typeof hop.responseExtraStatus === 'number') {
    return hop.responseExtraStatus >= 300 && hop.responseExtraStatus < 400
  }
  return !!hop.responseExtra?.some(([k]) => k.toLowerCase() === 'location')
}

function isInterimOrAuthExtra(status?: number): boolean {
  if (typeof status !== 'number') return false
  return status < 200 || status === 401 || status === 407
}

interface Extra {
  reqHeaders?: Header[]
  resHeaders?: Header[]
  resStatusText?: string
}

const MAX_RECORDS = 10_000
const PRUNE_BATCH = 1_000

const CAPTURED_SCHEMES = /^(https?|wss?):/i

function cleanHeaders(hs: Header[]): Header[] {
  return hs.filter(([k]) => !k.startsWith(':'))
}

/** CDP stack traces are 0-based; flatten async parents into one frame list. */
export function flattenInitiator(init: any, idMap: (cdpId: string) => string | undefined): RequestInitiator {
  const out: RequestInitiator = { type: init?.type ?? 'other' }
  if (init?.url) out.url = init.url
  if (typeof init?.lineNumber === 'number') out.lineNumber = init.lineNumber + 1
  if (typeof init?.columnNumber === 'number') out.columnNumber = init.columnNumber + 1
  if (init?.requestId) out.requestId = idMap(init.requestId)
  const frames: StackFrame[] = []
  let stack = init?.stack
  let isParent = false
  while (stack) {
    // For async parents, `description` names the boundary (e.g. "Promise.then").
    const asyncDescription: string | undefined = isParent ? stack.description : undefined
    stack.callFrames?.forEach((f: any, i: number) =>
      frames.push({
        functionName: f.functionName || '(anonymous)',
        url: f.url,
        lineNumber: (f.lineNumber ?? 0) + 1,
        columnNumber: (f.columnNumber ?? 0) + 1,
        ...(i === 0 && asyncDescription ? { asyncDescription } : {})
      })
    )
    stack = stack.parent
    isParent = true
    if (frames.length > 60) break
  }
  if (frames.length) out.stack = frames
  return out
}

/**
 * Turns the raw Chrome DevTools Protocol `Network.*` event stream of one tab
 * into stable NetworkRequest records. Pure logic: no Electron imports, so it
 * is unit-testable with synthetic events.
 *
 * Invariants:
 *  - every logical request gets its own internal id at creation and keeps it;
 *  - a redirect finalises the old record and starts a new one, linked by
 *    `redirectedFrom`;
 *  - ExtraInfo events may arrive before or after their main event and are
 *    merged either way.
 */
export class NetworkRecorder {
  private hops = new Map<string, Hop>()
  private chains = new Map<string, Hop[]>()
  private extras = new Map<string, Extra>()
  private wsSeq = new Map<string, number>()
  /** All records ever created by this recorder, keyed by internal id. */
  readonly records = new Map<string, NetworkRequest>()

  clear(): void {
    this.records.clear()
    this.hops.clear()
    this.chains.clear()
    this.extras.clear()
    this.wsSeq.clear()
  }

  constructor(private ctx: RecorderContext) {}

  handle(method: string, p: any): void {
    switch (method) {
      case 'Network.requestWillBeSent':
        return this.onRequest(p)
      case 'Network.requestWillBeSentExtraInfo':
        return this.onRequestExtra(p)
      case 'Network.responseReceived':
        return this.onResponse(p)
      case 'Network.responseReceivedExtraInfo':
        return this.onResponseExtra(p)
      case 'Network.dataReceived':
        return this.onData(p)
      case 'Network.requestServedFromCache': {
        const hop = this.hops.get(p.requestId)
        if (hop) {
          hop.servedFromCache = true
          if (hop.req.response) this.touch(hop, (r) => { r.response!.fromCache = true })
        }
        return
      }
      case 'Network.loadingFinished':
        return this.onFinished(p)
      case 'Network.loadingFailed':
        return this.onFailed(p)
      case 'Network.webSocketCreated':
        return this.onWsCreated(p)
      case 'Network.webSocketWillSendHandshakeRequest':
        return this.onWsHandshakeRequest(p)
      case 'Network.webSocketHandshakeResponseReceived':
        return this.onWsHandshakeResponse(p)
      case 'Network.webSocketClosed':
        return this.onWsClosed(p)
      case 'Network.webSocketFrameSent':
        return this.onWsFrame(p, 'sent')
      case 'Network.webSocketFrameReceived':
        return this.onWsFrame(p, 'received')
    }
  }

  rescope(isInScope: (url: string) => boolean): NetworkRequest[] {
    const changed: NetworkRequest[] = []
    for (const r of this.records.values()) {
      const next = isInScope(r.url)
      if (next !== r.inScope) {
        r.inScope = next
        changed.push(r)
      }
    }
    return changed
  }

  /** Forget the oldest records so a long-lived tab does not grow without bound. */
  private prune(): void {
    let drop = PRUNE_BATCH
    for (const [id, r] of this.records) {
      if (drop-- <= 0) break
      this.records.delete(id)
      if (this.hops.get(r.cdpId)?.req === r) this.hops.delete(r.cdpId)
      const chain = this.chains.get(r.cdpId)?.filter((h) => h.req.id !== id)
      if (chain?.length) this.chains.set(r.cdpId, chain)
      else { this.chains.delete(r.cdpId); this.wsSeq.delete(r.cdpId) }
    }
  }

  cdpToInternal(cdpId: string): string | undefined {
    return this.hops.get(cdpId)?.req.id
  }

  private emit(req: NetworkRequest): void {
    this.ctx.onUpdate(req)
  }

  private touch(hop: Hop, fn: (r: NetworkRequest) => void): void {
    fn(hop.req)
    this.emit(hop.req)
  }

  private create(
    cdpId: string,
    base: Partial<NetworkRequest> & { url: string; method: string },
    t0: number,
    isRedirect = false
  ): Hop {
    const parts = splitUrl(base.url)
    const extra = this.extras.get(cdpId)
    this.extras.delete(cdpId)
    const req: NetworkRequest = {
      id: this.ctx.newId(),
      cdpId,
      tabId: this.ctx.tabId,
      sessionId: this.ctx.sessionId,
      scheme: parts.scheme,
      host: parts.host,
      path: parts.path,
      query: parts.query,
      headers: [],
      hasPostData: false,
      resourceType: 'Other',
      initiator: { type: 'other' },
      timestamp: Date.now(),
      finished: false,
      inScope: this.ctx.isInScope(base.url),
      ...base
    }
    if (extra?.reqHeaders) req.headers = extra.reqHeaders
    const hop: Hop = { req, t0, requestExtraReceived: !!extra?.reqHeaders, responseExtra: extra?.resHeaders }
    this.chains.set(cdpId, isRedirect ? [...(this.chains.get(cdpId) ?? []), hop] : [hop])
    this.hops.set(cdpId, hop)
    this.records.set(req.id, req)
    if (this.records.size > MAX_RECORDS) this.prune()
    return hop
  }

  private onRequest(p: any): void {
    const url: string = p.request?.url ?? ''
    const prev = this.hops.get(p.requestId)
    let redirectedFrom: string | undefined
    if (prev && p.redirectResponse) {
      prev.extraExpected = p.redirectHasExtraInfo
      redirectedFrom = prev.req.id
      this.applyResponse(prev, p.redirectResponse)
      prev.req.finished = true
      prev.req.duration = Math.max(0, (p.timestamp - prev.t0) * 1000)
      this.finalizeTiming(prev)
      this.emit(prev.req)
    }
    if (!CAPTURED_SCHEMES.test(url)) {
      if (prev && p.redirectResponse) this.hops.delete(p.requestId)
      return
    }
    const wallMs = typeof p.wallTime === 'number' ? p.wallTime * 1000 : Date.now()
    const initiator = flattenInitiator(p.initiator, (id) => this.hops.get(id)?.req.id)
    const dom = this.ctx.correlate?.(wallMs)
    if (dom && initiator.type !== 'parser') initiator.dom = dom
    const hop = this.create(
      p.requestId,
      {
        url,
        method: p.request.method,
        headers: cleanHeaders(headersFromObject(p.request.headers)),
        postData: p.request.postData,
        hasPostData: !!p.request.hasPostData || !!p.request.postData,
        resourceType: (p.type as ResourceType) ?? 'Other',
        initiator,
        timestamp: wallMs,
        redirectedFrom
      },
      p.timestamp,
      Boolean(prev && p.redirectResponse)
    )
    this.emit(hop.req)
  }

  private rememberExtra(cdpId: string, patch: Partial<Extra>): void {
    this.extras.set(cdpId, { ...this.extras.get(cdpId), ...patch })
    if (this.extras.size > 2000) {
      let drop = 500
      for (const k of this.extras.keys()) {
        if (drop-- <= 0) break
        this.extras.delete(k)
      }
    }
  }

  private onRequestExtra(p: any): void {
    const headers = cleanHeaders(headersFromObject(p.headers))
    const chain = this.chains.get(p.requestId)
    let hop = chain?.find((h) => !h.requestExtraReceived && h.extraExpected !== false)
    if (!hop && chain?.length) {
      const cur = chain[chain.length - 1]
      // Repeat requestWillBeSentExtraInfo on the same unfinished hop (e.g. HTTP 401/407 auth retry)
      // updates its headers in place unless the hop already received a 3xx redirect extra.
      if (!cur.req.finished && cur.extraExpected !== false && !isRedirectExtra(cur)) {
        hop = cur
      }
    }
    if (hop) {
      hop.requestExtraReceived = true
      this.touch(hop, (r) => (r.headers = headers))
    } else {
      this.rememberExtra(p.requestId, { reqHeaders: headers })
    }
  }

  private applyResponse(hop: Hop, res: any): void {
    const extra = this.extras.get(hop.req.cdpId)
    const useBufferedRes = !hop.responseExtra && !!extra?.resHeaders
    const t: RawTiming | undefined = res.timing
    hop.rawTiming = t
    hop.req.response = {
      status: res.status,
      statusText: res.statusText ?? '',
      protocol: res.protocol ?? '',
      headers: hop.responseExtra ?? (useBufferedRes ? extra!.resHeaders! : headersFromObject(res.headers)),
      mimeType: res.mimeType ?? '',
      remoteAddress: res.remoteIPAddress ? `${res.remoteIPAddress}:${res.remotePort ?? ''}` : undefined,
      fromCache: !!hop.servedFromCache || !!res.fromDiskCache || !!res.fromServiceWorker || !!res.fromPrefetchCache,
      size: typeof res.encodedDataLength === 'number' && res.encodedDataLength > 0 ? res.encodedDataLength : undefined,
      bodySize: 0
    }
    if (useBufferedRes && extra) {
      hop.responseExtra = extra.resHeaders
      extra.resHeaders = undefined
    }
  }

  private onResponse(p: any): void {
    const hop = this.hops.get(p.requestId)
    if (!hop) return
    hop.extraExpected = p.hasExtraInfo
    this.touch(hop, (r) => {
      this.applyResponse(hop, p.response)
      if (p.type) r.resourceType = p.type
    })
  }

  private onResponseExtra(p: any): void {
    const headers = headersFromObject(p.headers)
    const statusCode = typeof p.statusCode === 'number' ? p.statusCode : undefined
    const chain = this.chains.get(p.requestId)
    let hop = chain?.find((h) => !h.responseExtra && h.extraExpected !== false)
    if (!hop && chain?.length) {
      const cur = chain[chain.length - 1]
      // Repeat responseReceivedExtraInfo on the same unfinished hop (e.g. 103 Early Hints or 401/407 auth retry)
      // replaces the interim/challenge headers instead of spilling into `extras`.
      if (!cur.req.finished && cur.extraExpected !== false && (isInterimOrAuthExtra(cur.responseExtraStatus) || (!cur.req.response && !isRedirectExtra(cur)))) {
        hop = cur
      }
    }
    if (hop) {
      hop.responseExtra = headers
      hop.responseExtraStatus = statusCode
      if (hop.req.response) this.touch(hop, (r) => (r.response!.headers = headers))
    } else {
      this.rememberExtra(p.requestId, { resHeaders: headers, resStatusText: p.statusText })
    }
  }

  private onData(p: any): void {
    const hop = this.hops.get(p.requestId)
    if (!hop?.req.response) return
    hop.req.response.bodySize = (hop.req.response.bodySize ?? 0) + (p.dataLength ?? 0)
    // No emit per chunk: the final loadingFinished update carries the totals.
  }

  private finalizeTiming(hop: Hop): void {
    const r = hop.req
    const t = hop.rawTiming
    if (!r.response || !t) return
    const span = (a: number, b: number) => (a >= 0 && b >= 0 ? Math.max(0, b - a) : 0)
    const headersAt = t.receiveHeadersEnd >= 0 ? t.receiveHeadersEnd : 0
    const queuedMs = Math.max(0, (t.requestTime - hop.t0) * 1000)
    const total = r.duration ?? 0
    const ssl = span(t.sslStart, t.sslEnd)
    r.response.timing = {
      startTime: r.timestamp,
      dnsMs: span(t.dnsStart, t.dnsEnd),
      connectMs: Math.max(0, span(t.connectStart, t.connectEnd) - ssl),
      sslMs: ssl,
      sendMs: span(t.sendStart, t.sendEnd),
      waitMs: span(t.sendEnd, t.receiveHeadersEnd),
      receiveMs: Math.max(0, total - queuedMs - headersAt),
      totalMs: total
    }
  }

  private onFinished(p: any): void {
    const hop = this.hops.get(p.requestId)
    if (!hop) return
    this.touch(hop, (r) => {
      r.finished = true
      r.duration = Math.max(0, (p.timestamp - hop.t0) * 1000)
      if (r.response) {
        if (typeof p.encodedDataLength === 'number') r.response.size = p.encodedDataLength
        if (!r.response.bodySize) r.response.bodySize = undefined
      }
      this.finalizeTiming(hop)
    })
  }

  private onFailed(p: any): void {
    const hop = this.hops.get(p.requestId)
    if (!hop) return
    this.touch(hop, (r) => {
      r.finished = true
      r.failed = p.blockedReason ? `blocked: ${p.blockedReason}` : p.canceled ? 'canceled' : p.errorText || 'failed'
      r.duration = Math.max(0, (p.timestamp - hop.t0) * 1000)
    })
  }

  // ---- WebSocket --------------------------------------------------------

  private onWsCreated(p: any): void {
    if (!CAPTURED_SCHEMES.test(p.url ?? '')) return
    const hop = this.create(
      p.requestId,
      { url: p.url, method: 'GET', resourceType: 'WebSocket', initiator: flattenInitiator(p.initiator, () => undefined) },
      0
    )
    const dom = this.ctx.correlate?.(Date.now())
    if (dom) hop.req.initiator.dom = dom
    this.emit(hop.req)
  }

  private onWsHandshakeRequest(p: any): void {
    const hop = this.hops.get(p.requestId)
    if (!hop) return
    hop.t0 = p.timestamp
    this.touch(hop, (r) => {
      r.headers = cleanHeaders(headersFromObject(p.request?.headers))
      if (typeof p.wallTime === 'number') r.timestamp = p.wallTime * 1000
    })
  }

  private onWsHandshakeResponse(p: any): void {
    const hop = this.hops.get(p.requestId)
    if (!hop) return
    this.touch(hop, (r) => {
      r.response = {
        status: p.response.status,
        statusText: p.response.statusText ?? '',
        protocol: 'websocket',
        headers: headersFromObject(p.response.headers),
        mimeType: 'websocket',
        fromCache: false
      }
    })
  }

  private onWsClosed(p: any): void {
    const hop = this.hops.get(p.requestId)
    if (!hop) return
    this.touch(hop, (r) => {
      r.finished = true
      r.duration = Math.max(0, (p.timestamp - hop.t0) * 1000)
    })
  }

  private onWsFrame(p: any, direction: WsFrame['direction']): void {
    const hop = this.hops.get(p.requestId)
    const payload = p.response
    if (!hop || !this.ctx.onWsFrame || !payload) return
    const opcode = typeof payload.opcode === 'number' ? payload.opcode : 1
    const data = typeof payload.payloadData === 'string' ? payload.payloadData : ''
    const size = opcode === 2 ? Math.floor((data.length * 3) / 4) - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0) : Buffer.byteLength(data)
    const seq = (this.wsSeq.get(p.requestId) ?? 0) + 1
    this.wsSeq.set(p.requestId, seq)
    const wall = hop.t0 && typeof p.timestamp === 'number' ? hop.req.timestamp + (p.timestamp - hop.t0) * 1000 : Date.now()
    this.ctx.onWsFrame({
      requestId: hop.req.id,
      seq,
      direction,
      opcode,
      data: data.length > MAX_WS_FRAME_CHARS ? data.slice(0, MAX_WS_FRAME_CHARS) : data,
      size,
      truncated: data.length > MAX_WS_FRAME_CHARS,
      timestamp: Math.round(wall)
    })
  }
}
