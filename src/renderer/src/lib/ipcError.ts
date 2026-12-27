/** Electron wraps errors thrown in the main process; keep only the message. */
export function ipcMessage(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e)
  return msg.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}
