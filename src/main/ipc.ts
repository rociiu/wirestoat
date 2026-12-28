import { ipcMain, nativeTheme, type BrowserWindow, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron'
import { CH, INVOKE_METHODS, SEND_METHODS } from '@shared/ipc'
import type { Controller } from './controller'

type Handler = (...args: any[]) => unknown // eslint-disable-line @typescript-eslint/no-explicit-any

function assertString(v: unknown, what: string): string {
  if (typeof v !== 'string') throw new Error(`${what} must be a string`)
  return v
}

/**
 * The only bridge between the privileged UI and the main process. Calls are
 * dispatched by name through an allow-list; only the UI window's top frame
 * may call in (inspected pages have no preload and cannot reach this at all,
 * this is defence in depth).
 */
export function registerIpc(ui: BrowserWindow, c: Controller): void {
  const trusted = (e: IpcMainEvent | IpcMainInvokeEvent) =>
    e.sender === ui.webContents && e.senderFrame === ui.webContents.mainFrame

  const invoke: Record<string, Handler> = {
    'app.snapshot': () => c.snapshot(),

    'project.create': (name) => c.switchProject(() => c.workspace.create(assertString(name, 'name'))),
    'project.open': (id) => c.switchProject(() => c.workspace.open(assertString(id, 'id'))),
    'project.rename': (id, name) => {
      c.db.renameProject(assertString(id, 'id'), assertString(name, 'name'))
      c.workspace.project = c.db.getProject(c.workspace.project.id)!
      return c.workspace.listProjects()
    },
    'project.stats': () => c.db.projectStats(),
    'project.remove': (id) => c.removeProject(assertString(id, 'id')),
    'project.export': () => c.exportProject(),
    'project.import': () => c.importProject(),

    'session.create': (name, ephemeral) => c.createSession(assertString(name, 'name'), !!ephemeral),
    'session.rename': (id, name) => c.renameSession(assertString(id, 'id'), assertString(name, 'name')),
    'session.clear': (id) => c.clearSession(assertString(id, 'id')),
    'session.remove': (id) => c.removeSession(assertString(id, 'id')),

    'scope.add': (pattern, kind) => c.addScope(assertString(pattern, 'pattern'), kind === 'exclude' ? 'exclude' : 'include'),
    'scope.update': (rule) => c.updateScope(rule),
    'scope.remove': (id) => c.removeScope(assertString(id, 'id')),

    'tab.create': (opts) => c.newTab(opts?.sessionId, opts?.url),
    'tab.close': (id) => {
      c.tabs.close(assertString(id, 'id'))
      c.ensureTab()
    },
    'tab.activate': (id) => c.tabs.activate(assertString(id, 'id')),
    'tab.navigate': (id, input) => c.tabs.navigate(assertString(id, 'id'), assertString(input, 'input')),
    'tab.back': (id) => c.tabs.back(assertString(id, 'id')),
    'tab.forward': (id) => c.tabs.forward(assertString(id, 'id')),
    'tab.reload': (id) => c.tabs.reload(assertString(id, 'id')),
    'tab.stop': (id) => c.tabs.stop(assertString(id, 'id')),
    'tab.setSession': (id, sid) => c.tabs.setSession(assertString(id, 'id'), assertString(sid, 'sessionId')),
    'tab.toggleDevTools': (id) => c.tabs.toggleDevTools(assertString(id, 'id')),
    'tab.reattachCapture': (id) => c.reattachTabCapture(assertString(id, 'id')),

    ...c.extraHandlers()
  }

  const send: Record<string, Handler> = {
    'layout.setPageBounds': (b) => c.tabs.setBounds(b),
    'layout.setPageVisible': (v) => c.setPageVisible(!!v),
    'app.setTheme': (mode) => {
      if (mode !== 'dark' && mode !== 'light' && mode !== 'system') return
      nativeTheme.themeSource = mode
      if (!ui.isDestroyed()) {
        const dark = mode === 'dark' || (mode === 'system' && nativeTheme.shouldUseDarkColors)
        ui.setBackgroundColor(dark ? '#0f1115' : '#f4f6f9')
      }
    }
  }

  const onSend = (e: IpcMainEvent, method: string, ...args: unknown[]) => {
    if (!trusted(e)) return
    if (!(SEND_METHODS as readonly string[]).includes(method) || !send[method]) return
    send[method](...args)
  }
  ipcMain.removeHandler(CH.invoke)
  ipcMain.handle(CH.invoke, async (e, method: string, ...args: unknown[]) => {
    if (!trusted(e)) throw new Error('Untrusted IPC sender')
    if (!(INVOKE_METHODS as readonly string[]).includes(method) || !invoke[method]) throw new Error(`Unknown method ${method}`)
    return invoke[method](...args)
  })
  ipcMain.on(CH.send, onSend)
  ui.once('closed', () => {
    ipcMain.removeHandler(CH.invoke)
    ipcMain.removeListener(CH.send, onSend)
  })
}
