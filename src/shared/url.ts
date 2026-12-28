export interface UrlParts {
  scheme: string
  host: string
  path: string
  query: string
}

/** Split a URL into the parts Wirestoat indexes on. Never throws. */
export function splitUrl(raw: string): UrlParts {
  try {
    const u = new URL(raw)
    return {
      scheme: u.protocol.replace(/:$/, ''),
      host: u.host,
      path: u.pathname || '/',
      query: u.search.replace(/^\?/, '')
    }
  } catch {
    return { scheme: '', host: '', path: raw, query: '' }
  }
}

const LOCAL_RE = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\]|0\.0\.0\.0)(:\d+)?([/?#].*)?$/i
const IPV4_RE = /^\d{1,3}(\.\d{1,3}){3}(:\d+)?([/?#].*)?$/
const SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i

/**
 * Turn whatever was typed into the address bar into a navigable URL.
 * Bare hosts get https (http for localhost / raw IPs), anything that does not
 * look like a host becomes a DuckDuckGo query.
 */
export function normalizeAddress(input: string): string {
  const text = input.trim()
  if (!text) return 'about:blank'
  if (/^(about|view-source):/i.test(text)) return text
  if (SCHEME_RE.test(text) && !/^[a-z0-9.-]+:\d+/i.test(text)) return text
  if (LOCAL_RE.test(text) || IPV4_RE.test(text)) return `http://${text}`
  if (!/\s/.test(text) && (text.includes('.') || /^[a-z0-9-]+:\d+/i.test(text))) return `https://${text}`
  return `https://duckduckgo.com/?q=${encodeURIComponent(text)}`
}

export function isCapturable(url: string): boolean {
  return /^(https?|wss?):/i.test(url)
}
