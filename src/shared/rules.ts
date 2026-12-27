import type { Header, ReplayRequestSnapshot } from './types'
import type { InterceptResponseSnapshot } from './intercept'
import { substitute, type EnvVar } from './env'
import { hostMatches } from './scope'
import { setHeader } from './http'

/**
 * A match/modify rule. Matches on host / method / path and rewrites outgoing requests
 * (headers, URL, body) and/or incoming live responses (headers, body).
 */
export interface RuleMatch {
  /** Host glob (e.g. `*.example.com`), empty = any host. */
  host: string
  /** Case-insensitive substring the path+query must contain, empty = any. */
  pathContains: string
  /** Methods this rule applies to; empty = any method. */
  methods: string[]
}

export type RuleActionType =
  | 'setHeader'
  | 'removeHeader'
  | 'rewriteUrl'
  | 'replaceRequestBody'
  | 'setResponseHeader'
  | 'removeResponseHeader'
  | 'replaceResponseBody'

const VALID_ACTIONS = new Set<RuleActionType>([
  'setHeader',
  'removeHeader',
  'rewriteUrl',
  'replaceRequestBody',
  'setResponseHeader',
  'removeResponseHeader',
  'replaceResponseBody'
])

export interface RuleAction {
  type: RuleActionType
  /** Header name (for *Header actions) or search substring / regex pattern (for rewriteUrl / replace*Body). */
  name: string
  /** New header value or replacement text (supports `{{vars}}`). */
  value: string
  /** When true, treat `name` as a regular expression (for rewriteUrl / replace*Body). */
  regex?: boolean
}

export interface Rule {
  id: string
  name: string
  enabled: boolean
  /** Also apply this rule to live browser traffic (via Fetch interception), not just tool requests. */
  live: boolean
  match: RuleMatch
  actions: RuleAction[]
}

export function isResponseAction(a: Pick<RuleAction, 'type'>): boolean {
  return a.type === 'setResponseHeader' || a.type === 'removeResponseHeader' || a.type === 'replaceResponseBody'
}

export function isRequestAction(a: Pick<RuleAction, 'type'>): boolean {
  return !isResponseAction(a)
}

/** The enabled rules that should modify live browser traffic. */
export function liveRules(rules: Rule[]): Rule[] {
  return rules.filter((r) => r.enabled && r.live)
}

/** Whether any rule asks to modify live browser traffic (so Fetch must be enabled). */
export function hasLiveRules(rules: Rule[]): boolean {
  return rules.some((r) => r.enabled && r.live)
}

/** Whether any live rule modifies outgoing requests. */
export function hasLiveRequestRules(rules: Rule[]): boolean {
  return rules.some((r) => r.enabled && r.live && r.actions.some(isRequestAction))
}

/** Whether any live rule modifies incoming responses. */
export function hasLiveResponseRules(rules: Rule[]): boolean {
  return rules.some((r) => r.enabled && r.live && r.actions.some(isResponseAction))
}

/** Quick one-click presets shown in Settings → Rules. */
export interface RulePreset {
  id: string
  label: string
  description: string
  build: (id: string) => Rule
}

export const RULE_PRESETS: RulePreset[] = [
  {
    id: 'bounty-header',
    label: 'Add Bounty Header',
    description: 'Attach an X-Bug-Bounty / custom researcher header to all outgoing & live requests',
    build: (id) => ({
      id,
      name: 'Bounty Header',
      enabled: true,
      live: true,
      match: { host: '', pathContains: '', methods: [] },
      actions: [{ type: 'setHeader', name: 'X-Bug-Bounty', value: 'researcher' }]
    })
  },
  {
    id: 'strip-csp',
    label: 'Strip CSP',
    description: 'Remove Content-Security-Policy headers on live browser responses',
    build: (id) => ({
      id,
      name: 'Strip CSP',
      enabled: true,
      live: true,
      match: { host: '', pathContains: '', methods: [] },
      actions: [
        { type: 'removeResponseHeader', name: 'Content-Security-Policy', value: '' },
        { type: 'removeResponseHeader', name: 'Content-Security-Policy-Report-Only', value: '' }
      ]
    })
  },
  {
    id: 'force-cors',
    label: 'Force CORS',
    description: 'Add permissive Access-Control-Allow-Origin headers on live responses',
    build: (id) => ({
      id,
      name: 'Force CORS',
      enabled: true,
      live: true,
      match: { host: '', pathContains: '', methods: [] },
      actions: [
        { type: 'setResponseHeader', name: 'Access-Control-Allow-Origin', value: '*' },
        { type: 'setResponseHeader', name: 'Access-Control-Allow-Headers', value: '*' }
      ]
    })
  }
]

function hostOf(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return ''
  }
}

function pathOf(url: string): string {
  try {
    const u = new URL(url)
    return `${u.pathname}${u.search}`
  } catch {
    return url
  }
}

/** True when a rule's match applies to this request. */
export function ruleMatches(rule: Rule, req: Pick<ReplayRequestSnapshot, 'method' | 'url'>): boolean {
  const m = rule.match
  if (m.host && !hostMatches(m.host, hostOf(req.url))) return false
  if (m.methods.length && !m.methods.map((x) => x.toUpperCase()).includes(req.method.toUpperCase())) return false
  if (m.pathContains && !pathOf(req.url).toLowerCase().includes(m.pathContains.toLowerCase())) return false
  return true
}

function replaceText(input: string, pattern: string, replacement: string, regex?: boolean): { out: string; changed: boolean } {
  if (!pattern) return { out: input, changed: false }
  if (regex) {
    try {
      const re = new RegExp(pattern, 'g')
      const out = input.replace(re, replacement)
      return { out, changed: out !== input }
    } catch {
      return { out: input, changed: false }
    }
  }
  if (!input.includes(pattern)) return { out: input, changed: false }
  return { out: input.split(pattern).join(replacement), changed: true }
}

/**
 * Apply every enabled, matching rule's request-side actions to a request, in order. Returns the
 * new request and a human list of what changed (for the Repeater/attempt record and the status chip).
 * When `env` is supplied, `{{vars}}` inside rule action values are resolved too.
 */
export function applyRules(
  req: ReplayRequestSnapshot,
  rules: Rule[],
  opts?: { env?: EnvVar[]; strictVars?: boolean }
): { request: ReplayRequestSnapshot; applied: string[] } {
  const vars = opts?.env ? new Map(opts.env.filter((v) => v.enabled && v.name).map((v) => [v.name, v.value])) : null
  const missing = new Set<string>()
  let headers: Header[] = req.headers
  let url = req.url
  let body = req.body
  let bodyChanged = false
  const applied: string[] = []
  for (const rule of rules) {
    if (!rule.enabled || !ruleMatches(rule, { method: req.method, url })) continue
    for (const a of rule.actions) {
      if (!isRequestAction(a) || !a.name.trim()) continue
      if (a.type === 'setHeader') {
        const value = vars ? substitute(a.value, vars, missing) : a.value
        headers = setHeader(headers, a.name, value)
        applied.push(`${rule.name}: set ${a.name}`)
      } else if (a.type === 'removeHeader') {
        headers = setHeader(headers, a.name, null)
        applied.push(`${rule.name}: remove ${a.name}`)
      } else if (a.type === 'rewriteUrl') {
        const value = vars ? substitute(a.value, vars, missing) : a.value
        const prevHost = hostOf(url)
        const r = replaceText(url, a.name, value, a.regex)
        if (r.changed && /^https?:\/\//i.test(r.out)) {
          url = r.out
          const nextHost = hostOf(url)
          if (nextHost && prevHost && nextHost.toLowerCase() !== prevHost.toLowerCase()) {
            const existingHost = headers.find(([k]) => k.toLowerCase() === 'host')?.[1]
            if (existingHost && existingHost.toLowerCase() === prevHost.toLowerCase()) {
              headers = setHeader(headers, 'Host', nextHost)
            }
          }
          applied.push(`${rule.name}: rewrite URL`)
        }
      } else if (a.type === 'replaceRequestBody') {
        const value = vars ? substitute(a.value, vars, missing) : a.value
        const r = replaceText(body, a.name, value, a.regex)
        if (r.changed) {
          body = r.out
          bodyChanged = true
          applied.push(`${rule.name}: replace request body`)
        }
      }
    }
  }
  if (opts?.strictVars && missing.size) {
    throw new Error(`Undefined variable${missing.size > 1 ? 's' : ''} in rule: ${[...missing].map((n) => `{{${n}}}`).join(', ')}. Define it in Settings → Environment.`)
  }
  if (headers === req.headers && url === req.url && !bodyChanged) return { request: req, applied }
  return {
    request: {
      ...req,
      url,
      headers,
      body,
      ...(bodyChanged ? { bodyBase64: undefined } : {})
    },
    applied
  }
}

/**
 * Apply every enabled, matching rule's response-side actions to an intercepted response.
 */
export function applyResponseRules(
  req: Pick<ReplayRequestSnapshot, 'method' | 'url'>,
  res: InterceptResponseSnapshot,
  rules: Rule[],
  opts?: { env?: EnvVar[]; strictVars?: boolean }
): { response: InterceptResponseSnapshot; applied: string[]; changed: boolean } {
  const vars = opts?.env ? new Map(opts.env.filter((v) => v.enabled && v.name).map((v) => [v.name, v.value])) : null
  const missing = new Set<string>()
  let headers: Header[] = res.headers
  let body = res.body
  let bodyChanged = false
  const applied: string[] = []
  for (const rule of rules) {
    if (!rule.enabled || !ruleMatches(rule, req)) continue
    for (const a of rule.actions) {
      if (!isResponseAction(a) || !a.name.trim()) continue
      if (a.type === 'setResponseHeader') {
        const value = vars ? substitute(a.value, vars, missing) : a.value
        headers = setHeader(headers, a.name, value)
        applied.push(`${rule.name}: set response ${a.name}`)
      } else if (a.type === 'removeResponseHeader') {
        const next = setHeader(headers, a.name, null)
        if (next.length !== headers.length) {
          headers = next
          applied.push(`${rule.name}: remove response ${a.name}`)
        }
      } else if (a.type === 'replaceResponseBody' && !res.base64Encoded) {
        const value = vars ? substitute(a.value, vars, missing) : a.value
        const r = replaceText(body, a.name, value, a.regex)
        if (r.changed) {
          body = r.out
          bodyChanged = true
          applied.push(`${rule.name}: replace response body`)
        }
      }
    }
  }
  if (opts?.strictVars && missing.size) {
    throw new Error(`Undefined variable${missing.size > 1 ? 's' : ''} in rule: ${[...missing].map((n) => `{{${n}}}`).join(', ')}. Define it in Settings → Environment.`)
  }
  const changed = headers !== res.headers || bodyChanged
  return {
    response: changed ? { ...res, headers, body } : res,
    applied,
    changed
  }
}

/** Keeps only well-formed rules (input from the renderer). */
export function sanitizeRules(v: unknown): Rule[] {
  if (!Array.isArray(v)) return []
  return v
    .filter((r) => r && typeof r.id === 'string' && typeof r.name === 'string' && r.match && Array.isArray(r.actions))
    .map((r) => ({
      id: r.id,
      name: String(r.name).slice(0, 120),
      enabled: r.enabled !== false,
      live: r.live === true,
      match: {
        host: typeof r.match.host === 'string' ? r.match.host.trim() : '',
        pathContains: typeof r.match.pathContains === 'string' ? r.match.pathContains : '',
        methods: Array.isArray(r.match.methods) ? r.match.methods.filter((m: unknown) => typeof m === 'string') : []
      },
      actions: (r.actions as unknown[])
        .filter((a): a is RuleAction => !!a && typeof (a as RuleAction).name === 'string')
        .map((a): RuleAction => {
          const raw = a as RuleAction
          const type: RuleActionType = VALID_ACTIONS.has(raw.type) ? raw.type : 'setHeader'
          const isHeaderAction = type === 'setHeader' || type === 'removeHeader' || type === 'setResponseHeader' || type === 'removeResponseHeader'
          const out: RuleAction = { type, name: isHeaderAction ? raw.name.trim() : raw.name, value: String(raw.value ?? '') }
          if (raw.regex === true) out.regex = true
          return out
        })
        .slice(0, 20)
    }))
    .slice(0, 100)
}
