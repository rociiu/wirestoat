import type { ReplayResponseSnapshot, Extraction, SequenceStep, Sequence } from './types'

/** How many steps a sequence may hold, so a stray import can't launch a runaway chain. */
export const MAX_STEPS = 50

export const EXTRACTION_SOURCES: { id: Extraction['source']; label: string; hint: string }[] = [
  { id: 'header', label: 'Response header', hint: 'Header name, e.g. location' },
  { id: 'json', label: 'JSON field', hint: 'Dot path, e.g. data.token or items.0.id' },
  { id: 'regex', label: 'Regex', hint: 'First capture group, e.g. csrf"\\s*:\\s*"([^"]+)' },
  { id: 'status', label: 'Status code', hint: 'No expression needed' }
]

/** Find a response header value by case-insensitive name (the first match). */
function headerValue(response: ReplayResponseSnapshot, name: string): string | null {
  const lower = name.trim().toLowerCase()
  for (const [k, v] of response.headers) if (k.toLowerCase() === lower) return v
  return null
}

/** Walk a dot path (`a.b.0.c`) through parsed JSON; returns the leaf as a string, or null. */
function jsonPath(body: string, path: string): string | null {
  let cur: unknown
  try {
    cur = JSON.parse(body)
  } catch {
    return null
  }
  for (const key of path.split('.').map((k) => k.trim()).filter(Boolean)) {
    if (cur == null || typeof cur !== 'object') return null
    cur = (cur as Record<string, unknown>)[key]
  }
  if (cur == null) return null
  if (typeof cur === 'object') return JSON.stringify(cur)
  return String(cur)
}

/** Pull one value out of a response per an extraction rule. Returns null when nothing matched. */
export function extractValue(ex: Extraction, response: ReplayResponseSnapshot): string | null {
  switch (ex.source) {
    case 'status':
      return String(response.status)
    case 'header':
      return headerValue(response, ex.expr)
    case 'json':
      return jsonPath(response.body, ex.expr)
    case 'regex':
      try {
        const m = new RegExp(ex.expr).exec(response.body)
        return m ? (m[1] ?? m[0]) : null
      } catch {
        return null
      }
  }
}

/** Apply a step's extractions to its response, returning only the variables that resolved. */
export function applyExtractions(step: SequenceStep, response: ReplayResponseSnapshot): Record<string, string> {
  const out: Record<string, string> = {}
  for (const ex of step.extractions) {
    if (!ex.name.trim()) continue
    const v = extractValue(ex, response)
    if (v !== null) out[ex.name.trim()] = v
  }
  return out
}

function sanitizeExtraction(v: unknown): Extraction | null {
  if (!v || typeof v !== 'object') return null
  const e = v as Extraction
  const source = ['header', 'json', 'regex', 'status'].includes(e.source) ? e.source : 'header'
  if (typeof e.name !== 'string') return null
  return { name: e.name.slice(0, 80), source, expr: typeof e.expr === 'string' ? e.expr.slice(0, 500) : '' }
}

export function sanitizeSteps(v: unknown): SequenceStep[] {
  if (!Array.isArray(v)) return []
  return v
    .filter((s) => s && typeof s === 'object' && (s as SequenceStep).request && typeof (s as SequenceStep).request === 'object')
    .map((s: SequenceStep) => ({
      id: typeof s.id === 'string' ? s.id : '',
      name: typeof s.name === 'string' ? s.name.slice(0, 120) : 'Step',
      request: {
        method: typeof s.request.method === 'string' ? s.request.method : 'GET',
        url: typeof s.request.url === 'string' ? s.request.url : '',
        headers: Array.isArray(s.request.headers) ? s.request.headers.filter((h) => Array.isArray(h) && h.length === 2) : [],
        body: typeof s.request.body === 'string' ? s.request.body : ''
      },
      extractions: Array.isArray(s.extractions) ? s.extractions.map(sanitizeExtraction).filter((e): e is Extraction => !!e).slice(0, 20) : []
    }))
    .slice(0, MAX_STEPS)
}

/** Variables a sequence references but never defines or extracts before use (a best-effort warning). */
export function unresolvedVars(seq: Pick<Sequence, 'steps'>, defined: Set<string>): string[] {
  const known = new Set(defined)
  const missing = new Set<string>()
  const scan = (text: string) => {
    for (const m of text.matchAll(/\{\{\s*([\w.-]+)\s*\}\}/g)) if (!known.has(m[1])) missing.add(m[1])
  }
  for (const step of seq.steps) {
    scan(step.request.url)
    scan(step.request.method)
    scan(step.request.body)
    for (const [k, v] of step.request.headers) (scan(k), scan(v))
    for (const ex of step.extractions) if (ex.name.trim()) known.add(ex.name.trim())
  }
  return [...missing]
}
