import type { Header, ReplayRequestSnapshot } from './types'
import { hostMatches } from './scope'
import { setHeader } from './http'

/**
 * A match/modify rule. The architecture is deliberately small for a first pass: rules match on
 * host / method / path and modify request headers. URL rewriting, response modification and
 * request pausing are described here as future action kinds but not yet applied.
 */
export interface RuleMatch {
  /** Host glob (e.g. `*.example.com`), empty = any host. */
  host: string
  /** Case-insensitive substring the path+query must contain, empty = any. */
  pathContains: string
  /** Methods this rule applies to; empty = any method. */
  methods: string[]
}

export type RuleActionType = 'setHeader' | 'removeHeader'

export interface RuleAction {
  type: RuleActionType
  /** Header name. */
  name: string
  /** New value for setHeader. */
  value: string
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

/** The enabled rules that should modify live browser traffic. */
export function liveRules(rules: Rule[]): Rule[] {
  return rules.filter((r) => r.enabled && r.live)
}

/** Whether any rule asks to modify live browser traffic (so Fetch must be enabled). */
export function hasLiveRules(rules: Rule[]): boolean {
  return rules.some((r) => r.enabled && r.live)
}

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

/**
 * Apply every enabled, matching rule's header actions to a request, in order. Returns the new
 * request and a human list of what changed (for the Repeater/attempt record and the status chip).
 */
export function applyRules(req: ReplayRequestSnapshot, rules: Rule[]): { request: ReplayRequestSnapshot; applied: string[] } {
  let headers: Header[] = req.headers
  const applied: string[] = []
  for (const rule of rules) {
    if (!rule.enabled || !ruleMatches(rule, req)) continue
    for (const a of rule.actions) {
      if (!a.name.trim()) continue
      if (a.type === 'setHeader') {
        headers = setHeader(headers, a.name, a.value)
        applied.push(`${rule.name}: set ${a.name}`)
      } else if (a.type === 'removeHeader') {
        headers = setHeader(headers, a.name, null)
        applied.push(`${rule.name}: remove ${a.name}`)
      }
    }
  }
  return { request: headers === req.headers ? req : { ...req, headers }, applied }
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
        .map((a): RuleAction => ({ type: (a as RuleAction).type === 'removeHeader' ? 'removeHeader' : 'setHeader', name: (a as RuleAction).name.trim(), value: String((a as RuleAction).value ?? '') }))
        .slice(0, 20)
    }))
    .slice(0, 100)
}
