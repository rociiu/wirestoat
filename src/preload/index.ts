import { contextBridge, ipcRenderer } from 'electron'
import { CH, INVOKE_METHODS, SEND_METHODS } from '@shared/ipc'

/**
 * The entire surface exposed to the privileged UI. It is generated from the
 * allow-lists in shared/ipc.ts, so nothing else can be reached through it.
 * Inspected pages never load this script.
 */
type Fn = (...args: unknown[]) => unknown
const api: Record<string, Record<string, Fn>> = {}

for (const method of INVOKE_METHODS) {
  const [ns, fn] = method.split('.')
  ;(api[ns] ??= {})[fn] = (...args) => ipcRenderer.invoke(CH.invoke, method, ...args)
}
for (const method of SEND_METHODS) {
  const [ns, fn] = method.split('.')
  ;(api[ns] ??= {})[fn] = (...args) => ipcRenderer.send(CH.send, method, ...args)
}

function subscribe(channel: string) {
  return (cb: (payload: unknown) => void) => {
    const listener = (_e: unknown, payload: unknown) => cb(payload)
    ipcRenderer.on(channel, listener)
    return () => ipcRenderer.removeListener(channel, listener)
  }
}

api.on = {
  tabs: subscribe(CH.tabs) as Fn,
  traffic: subscribe(CH.traffic) as Fn,
  shortcut: subscribe(CH.shortcut) as Fn,
  decoder: subscribe(CH.decoder) as Fn,
  ws: subscribe(CH.ws) as Fn,
  wsClient: subscribe(CH.wsClient) as Fn,
  intruder: subscribe(CH.intruder) as Fn,
  intercept: subscribe(CH.intercept) as Fn,
  sequence: subscribe(CH.sequence) as Fn,
  authz: subscribe(CH.authz) as Fn,
  domMonitor: subscribe(CH.domMonitor) as Fn,
  oast: subscribe(CH.oast) as Fn,
  proxy: subscribe(CH.proxy) as Fn,
  authPrompt: subscribe(CH.authPrompt) as Fn,
  notice: subscribe(CH.notice) as Fn
}

contextBridge.exposeInMainWorld('wirestoat', api)
