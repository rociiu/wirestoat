import type { FindingSeverity } from './types'
import { isAuthHeader } from './identity'

export interface RedactionOptions {
  authHeaders?: boolean
  cookies?: boolean
  tokens?: boolean
  emails?: boolean
}

export const DEFAULT_REDACTION: Required<RedactionOptions> = {
  authHeaders: true,
  cookies: true,
  tokens: true,
  emails: true
}

/** Linear-time PEM private key block redactor (avoids O(N^2) scanning on repeated unclosed BEGIN headers). */
function redactPemBlocks(input: string): { text: string; count: number } {
  const BEGIN = '-----BEGIN '
  const END = '-----END '
  const SUFFIX = 'PRIVATE KEY-----'
  if (!input.includes(BEGIN) || !input.includes(END)) return { text: input, count: 0 }
  const missingClose = new Set<string>()
  let out = ''
  let pos = 0
  let count = 0
  while (pos < input.length) {
    const start = input.indexOf(BEGIN, pos)
    if (start === -1) {
      out += input.slice(pos)
      break
    }
    const lineEnd = input.indexOf('\n', start)
    const headerSlice = input.slice(start, lineEnd === -1 ? input.length : lineEnd).replace(/\r$/, '')
    const suffixIdx = headerSlice.indexOf(SUFFIX, BEGIN.length)
    if (suffixIdx === -1) {
      out += input.slice(pos, start + BEGIN.length)
      pos = start + BEGIN.length
      continue
    }
    const label = headerSlice.slice(BEGIN.length, suffixIdx)
    if (!/^[A-Z0-9 -]*$/.test(label)) {
      out += input.slice(pos, start + BEGIN.length)
      pos = start + BEGIN.length
      continue
    }
    const headerEnd = start + suffixIdx + SUFFIX.length
    const closeMarker = `${END}${label}${SUFFIX}`
    if (missingClose.has(closeMarker)) {
      out += input.slice(pos, headerEnd)
      pos = headerEnd
      continue
    }
    const closeIdx = input.indexOf(closeMarker, headerEnd)
    if (closeIdx === -1) {
      missingClose.add(closeMarker)
      out += input.slice(pos, headerEnd)
      pos = headerEnd
      continue
    }
    out += input.slice(pos, start) + '[REDACTED_PRIVATE_KEY]'
    count++
    pos = closeIdx + closeMarker.length
  }
  return { text: out, count }
}

/**
 * Redact sensitive credentials, cookies, tokens, private keys, and PII from report text
 * before sharing with a security team or bug bounty triage platform.
 */
export function redactText(text: string, opts: RedactionOptions = DEFAULT_REDACTION): { text: string; count: number } {
  const cfg = { ...DEFAULT_REDACTION, ...opts }
  let out = text
  let count = 0
  const rep = (re: RegExp, fn: (...args: string[]) => string) => {
    out = out.replace(re, (...args) => {
      count++
      return fn(...(args as string[]))
    })
  }

  if (cfg.authHeaders) {
    out = out.replace(/^([A-Za-z0-9-]+)(\s*:\s*)(.+)$/gm, (full, name: string, sep: string) => {
      if (!isAuthHeader(name)) return full
      count++
      return `${name}${sep}[REDACTED_AUTH]`
    })
  }
  if (cfg.cookies) {
    rep(/^(cookie\s*:\s*)(.+)$/gim, (_m, head, val) => {
      const masked = val.replace(/([^=;\s]+)=([^;\r\n]+)/g, '$1=[REDACTED]')
      return `${head}${masked}`
    })
    rep(/^(set-cookie\s*:\s*)(.+)$/gim, (_m, head, val) => {
      const semi = val.indexOf(';')
      const first = semi === -1 ? val : val.slice(0, semi)
      const rest = semi === -1 ? '' : val.slice(semi)
      const masked = first.replace(/([^=;\s]+)=([^;\r\n]*)/, '$1=[REDACTED]')
      return `${head}${masked}${rest}`
    })
  }
  if (cfg.tokens) {
    const pem = redactPemBlocks(out)
    out = pem.text
    count += pem.count
    rep(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*(?![A-Za-z0-9_-])/g, () => '[REDACTED_JWT]')
    rep(/\b(AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk_live_[0-9a-zA-Z]{16,}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z\-_]{35})\b/g, () => '[REDACTED_SECRET]')
  }
  if (cfg.emails) {
    rep(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, () => '[REDACTED_EMAIL]')
  }
  return { text: out, count }
}

// ---- CVSS v3.1 Base Score Calculator ---------------------------------------

export interface CvssMetrics {
  AV: 'N' | 'A' | 'L' | 'P'
  AC: 'L' | 'H'
  PR: 'N' | 'L' | 'H'
  UI: 'N' | 'R'
  S: 'U' | 'C'
  C: 'N' | 'L' | 'H'
  I: 'N' | 'L' | 'H'
  A: 'N' | 'L' | 'H'
}

export const DEFAULT_CVSS_METRICS: CvssMetrics = {
  AV: 'N',
  AC: 'L',
  PR: 'L',
  UI: 'N',
  S: 'U',
  C: 'H',
  I: 'N',
  A: 'N'
}

const AV_W = { N: 0.85, A: 0.62, L: 0.55, P: 0.2 } as const
const AC_W = { L: 0.77, H: 0.44 } as const
const PR_U = { N: 0.85, L: 0.62, H: 0.27 } as const
const PR_C = { N: 0.85, L: 0.68, H: 0.5 } as const
const UI_W = { N: 0.85, R: 0.62 } as const
const CIA_W = { N: 0, L: 0.22, H: 0.56 } as const

function roundUp1(n: number): number {
  const int = Math.round(n * 100000)
  if (int % 10000 === 0) return int / 100000
  return (Math.floor(int / 10000) + 1) / 10
}

export function severityFromCvss(score: number): FindingSeverity {
  if (score >= 9.0) return 'Critical'
  if (score >= 7.0) return 'High'
  if (score >= 4.0) return 'Medium'
  if (score > 0) return 'Low'
  return 'Informational'
}

/** Calculate official CVSS v3.1 Base Score, severity rating, and vector string. */
export function calculateCvss31(m: CvssMetrics): { score: number; severity: FindingSeverity; vector: string } {
  const iss = 1 - (1 - CIA_W[m.C]) * (1 - CIA_W[m.I]) * (1 - CIA_W[m.A])
  const impact = m.S === 'U' ? 6.42 * iss : 7.52 * (iss - 0.029) - 3.25 * Math.pow(iss - 0.02, 15)
  const pr = m.S === 'U' ? PR_U[m.PR] : PR_C[m.PR]
  const exploitability = 8.22 * AV_W[m.AV] * AC_W[m.AC] * pr * UI_W[m.UI]
  let score = 0
  if (impact > 0) {
    score = m.S === 'U' ? roundUp1(Math.min(impact + exploitability, 10)) : roundUp1(Math.min(1.08 * (impact + exploitability), 10))
  }
  const vector = `CVSS:3.1/AV:${m.AV}/AC:${m.AC}/PR:${m.PR}/UI:${m.UI}/S:${m.S}/C:${m.C}/I:${m.I}/A:${m.A}`
  return { score, severity: severityFromCvss(score), vector }
}

/** Parse a `CVSS:3.1/...` vector back into `CvssMetrics`, or null if invalid. */
export function parseCvss31(vector: string | undefined): CvssMetrics | null {
  if (!vector) return null
  const m = vector.match(/^CVSS:3\.[01]\/AV:([NALP])\/AC:([LH])\/PR:([NLH])\/UI:([NR])\/S:([UC])\/C:([NLH])\/I:([NLH])\/A:([NLH])$/)
  if (!m) return null
  return {
    AV: m[1] as CvssMetrics['AV'],
    AC: m[2] as CvssMetrics['AC'],
    PR: m[3] as CvssMetrics['PR'],
    UI: m[4] as CvssMetrics['UI'],
    S: m[5] as CvssMetrics['S'],
    C: m[6] as CvssMetrics['C'],
    I: m[7] as CvssMetrics['I'],
    A: m[8] as CvssMetrics['A']
  }
}
