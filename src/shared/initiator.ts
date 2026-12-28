import type { NetworkRequest, StackFrame } from './types'

export interface InitiatorStep {
  kind: 'dom' | 'event' | 'script' | 'api' | 'browser' | 'redirect' | 'request'
  title: string
  detail?: string
}

export function shortUrl(url: string | undefined): string {
  if (!url) return '(unknown)'
  try {
    const u = new URL(url)
    const last = u.pathname.split('/').filter(Boolean).pop()
    return last ?? u.host
  } catch {
    return url
  }
}

export function frameLabel(f: StackFrame): string {
  if (!f.url) return f.functionName
  return `${f.functionName} · ${shortUrl(f.url)}:${f.lineNumber}`
}

const API_FOR_TYPE: Record<string, (r: NetworkRequest) => string> = {
  Fetch: (r) => `fetch("${r.path}")`,
  XHR: (r) => `XMLHttpRequest.open("${r.method}", "${r.path}")`,
  Document: () => 'Navigation',
  Script: () => '<script src>',
  Stylesheet: () => '<link rel="stylesheet">',
  Image: () => '<img> / image load',
  Font: () => '@font-face',
  Media: () => '<video> / <audio>',
  WebSocket: (r) => `new WebSocket("${r.path}")`,
  Ping: () => 'navigator.sendBeacon / <a ping>',
  Preflight: () => 'CORS preflight (OPTIONS)',
  EventSource: () => 'new EventSource()'
}

/**
 * Builds the causal chain shown in the Initiator tab, from the most
 * "human" cause (a click) down to the request itself. Every step is optional:
 * the chain only contains what Wirestoat actually knows.
 */
export function buildInitiatorChain(req: NetworkRequest): InitiatorStep[] {
  const steps: InitiatorStep[] = []
  const i = req.initiator

  if (req.redirectedFrom) steps.push({ kind: 'redirect', title: 'HTTP redirect', detail: 'Followed a 3xx response from the previous request in this chain' })

  if (i.dom) {
    steps.push({ kind: 'dom', title: i.dom.text ? `${i.dom.tag} “${i.dom.text}”` : i.dom.tag, detail: i.dom.selector })
    steps.push({ kind: 'event', title: `${i.dom.eventType} handler`, detail: `${Math.round(i.dom.deltaMs)} ms before the request` })
  }

  const top = i.stack?.[0]
  switch (i.type) {
    case 'script':
      if (top) {
        steps.push({ kind: 'script', title: `${shortUrl(top.url)}:${top.lineNumber}`, detail: `${top.functionName} (${top.url}:${top.lineNumber}:${top.columnNumber})` })
      } else if (i.url) {
        steps.push({ kind: 'script', title: `${shortUrl(i.url)}:${i.lineNumber ?? '?'}`, detail: i.url })
      } else {
        steps.push({ kind: 'script', title: 'Script', detail: 'No stack trace was available' })
      }
      break
    case 'parser':
      steps.push({ kind: 'browser', title: 'HTML parser', detail: i.url ? `${i.url}${i.lineNumber ? `:${i.lineNumber}` : ''}` : undefined })
      break
    case 'preload':
      steps.push({ kind: 'browser', title: 'Preload scanner', detail: i.url })
      break
    case 'preflight':
      steps.push({ kind: 'browser', title: 'CORS preflight', detail: 'Sent by the browser before a cross-origin request' })
      break
    default:
      steps.push({ kind: 'browser', title: i.url ? shortUrl(i.url) : 'Browser', detail: i.url ?? 'Navigation or other browser-initiated request' })
  }

  const api = API_FOR_TYPE[req.resourceType]
  if (api && (i.type === 'script' || i.type === 'other' || i.type === 'parser')) steps.push({ kind: 'api', title: api(req) })
  steps.push({ kind: 'request', title: `${req.method} ${req.path}`, detail: req.host })
  return steps
}
