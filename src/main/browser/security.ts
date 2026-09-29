import { session, type Session } from 'electron'
import type { BrowserSession } from '@shared/types'

const prepared = new Set<string>()

/** Partition name for a Tracebit session. Ephemeral sessions have no `persist:` prefix. */
export function partitionFor(s: Pick<BrowserSession, 'id' | 'ephemeral'>): string {
  return s.ephemeral ? `tracebit-eph-${s.id}` : `persist:tracebit-${s.id}`
}

/** Permissions inspected pages may use without a prompt. Everything else is denied. */
const ALLOWED_PERMISSIONS = new Set(['fullscreen', 'clipboard-sanitized-write'])

/**
 * Harden a partition that hosts untrusted pages. Called once per partition
 * before the first WebContents is created in it.
 */
export function prepareSession(partition: string): Session {
  const ses = session.fromPartition(partition)
  if (prepared.has(partition)) return ses
  prepared.add(partition)
  ses.setPermissionRequestHandler((_wc, permission, callback) => callback(ALLOWED_PERMISSIONS.has(permission)))
  ses.setPermissionCheckHandler((_wc, permission) => ALLOWED_PERMISSIONS.has(permission))
  // Look like the Chrome the user expects; many sites branch on the Electron token.
  ses.setUserAgent(ses.getUserAgent().replace(/\sElectron\/\S+/, '').replace(/\stracebit\/\S+/i, ''))
  return ses
}
