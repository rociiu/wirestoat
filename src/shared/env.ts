import type { ReplayRequestSnapshot } from './types'

/** A project environment variable, used as `{{name}}` in Repeater and Intruder requests. */
export interface EnvVar {
  name: string
  value: string
  enabled: boolean
}

const VAR_RE = /\{\{\s*([A-Za-z_][\w.-]*)\s*\}\}/g
export const VAR_NAME_RE = /^[A-Za-z_][\w.-]*$/

/** Variable names referenced in `text`, in order of first use. */
export function varsIn(text: string): string[] {
  const out: string[] = []
  for (const m of text.matchAll(VAR_RE)) if (!out.includes(m[1])) out.push(m[1])
  return out
}

/** Variable names referenced anywhere in a request. */
export function varsInRequest(r: ReplayRequestSnapshot): string[] {
  const all = [r.method, r.url, ...(r.rawPath ? [r.rawPath] : []), r.body, ...(r.target ? [r.target.host] : []), ...r.headers.flat()].flatMap(varsIn)
  return [...new Set(all)]
}

/** Replace `{{name}}` in `text`; unknown names are collected in `missing` and left untouched. */
export function substitute(text: string, vars: Map<string, string>, missing: Set<string>): string {
  if (!text.includes('{{')) return text
  return text.replace(VAR_RE, (whole, name: string) => {
    const v = vars.get(name)
    if (v === undefined) {
      missing.add(name)
      return whole
    }
    return v
  })
}

/**
 * Resolve every `{{name}}` in a request. Throws when a variable is not defined, so a request is
 * never sent with a literal `{{token}}` in it by accident.
 */
export function resolveRequest(r: ReplayRequestSnapshot, env: EnvVar[]): ReplayRequestSnapshot {
  const vars = new Map(env.filter((v) => v.enabled && v.name).map((v) => [v.name, v.value]))
  const missing = new Set<string>()
  const out: ReplayRequestSnapshot = {
    method: substitute(r.method, vars, missing),
    url: substitute(r.url, vars, missing),
    ...(r.rawPath ? { rawPath: substitute(r.rawPath, vars, missing) } : {}),
    body: substitute(r.body, vars, missing),
    headers: r.headers.map(([k, v]) => [substitute(k, vars, missing), substitute(v, vars, missing)]),
    ...(r.bodyBase64 ? { bodyBase64: r.bodyBase64 } : {}),
    ...(r.target ? { target: { ...r.target, host: substitute(r.target.host, vars, missing) } } : {}),
    ...(r.options ? { options: { ...r.options } } : {})
  }
  if (missing.size) throw new Error(`Undefined variable${missing.size > 1 ? 's' : ''}: ${[...missing].map((n) => `{{${n}}}`).join(', ')}. Define it in Settings → Environment.`)
  return out
}

/** Keeps only well-formed variables (input from the renderer). */
export function sanitizeEnv(v: unknown): EnvVar[] {
  if (!Array.isArray(v)) return []
  return v
    .filter((x) => x && typeof x.name === 'string' && typeof x.value === 'string')
    .map((x) => ({ name: x.name.trim(), value: x.value, enabled: x.enabled !== false }))
    .filter((x) => x.name === '' || VAR_NAME_RE.test(x.name))
    .slice(0, 200)
}
