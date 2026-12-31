import { useUi } from '../store'
import { ipcMessage } from './ipcError'

/**
 * Run a fire-and-forget IPC promise, surfacing failures to the user instead of
 * producing unhandled promise rejections.
 */
export function runIpc<T>(promise: Promise<T>, opts?: { silent?: boolean }): Promise<T | undefined> {
  return promise.catch((e) => {
    if (!opts?.silent) useUi.getState().notify(ipcMessage(e), 'error')
    return undefined
  })
}
