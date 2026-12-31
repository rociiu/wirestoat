import { session, type Session } from 'electron'
import type { BrowserSession } from '@shared/types'

const prepared = new Set<string>()
const defaultUserAgents = new Map<string, string>()

/** Partition name for a Wirestoat session. Ephemeral sessions have no `persist:` prefix. */
export function partitionFor(s: Pick<BrowserSession, 'id' | 'ephemeral'>): string {
  return s.ephemeral ? `wirestoat-eph-${s.id}` : `persist:wirestoat-${s.id}`
}

/** Permissions inspected pages may use without a prompt (only in the focused main frame). Everything else is denied. */
const ALLOWED_PERMISSIONS = new Set(['fullscreen', 'clipboard-sanitized-write'])
const ALLOWED_SHELL_PERMISSIONS = new Set(['clipboard-sanitized-write'])

const DEVICE_CHOOSER_EVENTS = ['select-usb-device', 'select-hid-device', 'select-serial-port', 'select-bluetooth-device'] as const

function isFocusedMainFrame(wc: Electron.WebContents | null | undefined, details?: { isMainFrame?: boolean }): boolean {
  if (details && details.isMainFrame === false) return false
  if (!wc) return true
  if (typeof wc.isDestroyed === 'function' && wc.isDestroyed()) return false
  if (typeof wc.isFocused === 'function' && !wc.isFocused()) return false
  return true
}

/** Attach strict permission, device-permission, and hardware chooser denial handlers to an Electron session. */
export function hardenSessionPermissions(ses: Session, allowed: ReadonlySet<string> = ALLOWED_PERMISSIONS): void {
  if (!ses) return
  if (typeof ses.setPermissionRequestHandler === 'function') {
    ses.setPermissionRequestHandler((wc, permission, callback, details) => {
      callback(allowed.has(permission) && isFocusedMainFrame(wc, details as { isMainFrame?: boolean }))
    })
  }
  if (typeof ses.setPermissionCheckHandler === 'function') {
    ses.setPermissionCheckHandler((wc, permission, _requestingOrigin, details) => {
      return allowed.has(permission) && isFocusedMainFrame(wc, details as { isMainFrame?: boolean })
    })
  }
  if (typeof ses.setDevicePermissionHandler === 'function') {
    ses.setDevicePermissionHandler(() => false)
  }
  if (typeof ses.on === 'function') {
    for (const ev of DEVICE_CHOOSER_EVENTS) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ;(ses as any).on(ev, (event: Electron.Event, _details?: unknown, callback?: (id: string) => void) => {
        event.preventDefault()
        if (typeof callback === 'function') callback('')
      })
    }
  }
}

let defaultSessionHardened = false

/** Harden Electron's defaultSession (used by the shell UI) against unsolicited permissions and hardware device prompts. */
export function hardenDefaultSession(): void {
  if (defaultSessionHardened || !session?.defaultSession) return
  defaultSessionHardened = true
  hardenSessionPermissions(session.defaultSession, ALLOWED_SHELL_PERMISSIONS)
}

/**
 * Harden a partition that hosts untrusted pages. Called once per partition
 * before the first WebContents is created in it.
 */
export function prepareSession(partition: string): Session {
  const ses = session.fromPartition(partition)
  if (prepared.has(partition)) return ses
  prepared.add(partition)
  hardenSessionPermissions(ses, ALLOWED_PERMISSIONS)
  // Look like the Chrome the user expects; many sites branch on the Electron token.
  if (typeof ses?.getUserAgent === 'function' && typeof ses?.setUserAgent === 'function') {
    const cleanUa = ses.getUserAgent().replace(/\sElectron\/\S+/, '').replace(/\swirestoat\/\S+/i, '')
    defaultUserAgents.set(partition, cleanUa)
    ses.setUserAgent(cleanUa)
  }
  return ses
}

/** Forget cached partition state when a session or project is deleted. */
export function unprepareSession(partition: string): void {
  prepared.delete(partition)
  defaultUserAgents.delete(partition)
}

/** Apply an optional custom User-Agent override to a partition, or restore the sanitized default Chrome UA. */
export function applySessionUserAgent(partition: string, customUserAgent?: string): void {
  const ses = prepareSession(partition)
  if (typeof ses?.setUserAgent !== 'function') return
  const trimmed = customUserAgent?.trim()
  const fallback = defaultUserAgents.get(partition) ?? (typeof ses.getUserAgent === 'function' ? ses.getUserAgent() : '')
  const next = trimmed || fallback
  if (next) ses.setUserAgent(next)
}

const LOOPBACK_DEV_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1'])

/**
 * Resolve ELECTRON_RENDERER_URL only in unpackaged dev builds and only for local loopback origins.
 * Packaged builds always load the local bundled renderer HTML.
 */
export function resolveDevRendererUrl(isPackaged: boolean, rawUrl: string | undefined): string | null {
  if (isPackaged || !rawUrl?.trim()) return null
  try {
    const parsed = new URL(rawUrl.trim())
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    if (!LOOPBACK_DEV_HOSTS.has(parsed.hostname.toLowerCase())) return null
    return parsed.href
  } catch {
    return null
  }
}

/** True only for http:// or https:// URLs. */
export function isHttpUrl(url: string): boolean {
  try {
    const u = new URL(url)
    return u.protocol === 'http:' || u.protocol === 'https:'
  } catch {
    return false
  }
}

/** Allow-list for inspected tab / popup navigations (blocks file:, chrome:, and OS protocol launchers). */
export function isAllowedPageNavigation(
  url: string,
  opts?: { allowBlank?: boolean; allowSrcdoc?: boolean; allowErrorDataPage?: boolean }
): boolean {
  if (opts?.allowBlank && url === 'about:blank') return true
  if (opts?.allowSrcdoc && url === 'about:srcdoc') return true
  if (opts?.allowErrorDataPage && url.startsWith('data:text/html')) return true
  return isHttpUrl(url)
}

/** Allow-list for network requests originating from the privileged shell UI session. */
export function isAllowedShellRequestUrl(url: string, devRendererUrl: string | null): boolean {
  try {
    const u = new URL(url)
    if (u.protocol === 'file:' || u.protocol === 'devtools:' || u.protocol === 'data:' || u.protocol === 'blob:') {
      return true
    }
    if (devRendererUrl) {
      const dev = new URL(devRendererUrl)
      if ((u.protocol === 'http:' || u.protocol === 'https:') && u.origin === dev.origin) return true
      if ((u.protocol === 'ws:' || u.protocol === 'wss:') && u.host === dev.host) return true
    }
    return false
  } catch {
    return false
  }
}
