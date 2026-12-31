import { ipcMain, nativeTheme, type BrowserWindow, type IpcMainEvent, type IpcMainInvokeEvent, type Rectangle } from 'electron'
import { CH, INVOKE_METHODS, SEND_METHODS } from '@shared/ipc'
import type { ScopeRule } from '@shared/types'
import type { Controller } from './controller'

type Handler = (...args: any[]) => unknown // eslint-disable-line @typescript-eslint/no-explicit-any

function assertString(v: unknown, what: string): string {
  if (typeof v !== 'string') throw new Error(`${what} must be a string`)
  return v
}

function assertScopeRule(v: unknown): ScopeRule {
  if (!v || typeof v !== 'object') throw new Error('scope rule must be an object')
  const r = v as Record<string, unknown>
  return {
    id: assertString(r.id, 'id'),
    projectId: typeof r.projectId === 'string' ? r.projectId : '',
    pattern: assertString(r.pattern, 'pattern'),
    kind: r.kind === 'exclude' ? 'exclude' : 'include',
    enabled: !!r.enabled
  }
}

function parseBounds(v: unknown): Rectangle | null {
  if (!v || typeof v !== 'object') return null
  const b = v as Record<string, unknown>
  if (
    typeof b.x !== 'number' || !Number.isFinite(b.x) ||
    typeof b.y !== 'number' || !Number.isFinite(b.y) ||
    typeof b.width !== 'number' || !Number.isFinite(b.width) || b.width < 0 ||
    typeof b.height !== 'number' || !Number.isFinite(b.height) || b.height < 0
  ) {
    return null
  }
  return {
    x: Math.round(b.x),
    y: Math.round(b.y),
    width: Math.min(16_384, Math.round(b.width)),
    height: Math.min(16_384, Math.round(b.height))
  }
}

/**
 * The only bridge between the privileged UI and the main process. Calls are
 * dispatched by name through an allow-list; only the UI window's top frame
 * may call in (inspected pages have no preload and cannot reach this at all,
 * this is defence in depth).
 */
export function registerIpc(ui: BrowserWindow, c: Controller): void {
  const trusted = (e: IpcMainEvent | IpcMainInvokeEvent) =>
    !ui.isDestroyed() &&
    !!e.senderFrame &&
    e.sender === ui.webContents &&
    e.senderFrame === ui.webContents.mainFrame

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

    'session.create': async (name, ephemeral) => {
      const s = c.createSession(assertString(name, 'name'), !!ephemeral)
      await c.waitForSessionProxies()
      return s
    },
    'session.rename': (id, name) => c.renameSession(assertString(id, 'id'), assertString(name, 'name')),
    'session.clear': (id) => c.clearSession(assertString(id, 'id')),
    'session.remove': (id) => c.removeSession(assertString(id, 'id')),

    'scope.add': (pattern, kind) => c.addScope(assertString(pattern, 'pattern'), kind === 'exclude' ? 'exclude' : 'include'),
    'scope.update': (rule) => c.updateScope(assertScopeRule(rule)),
    'scope.remove': (id) => c.removeScope(assertString(id, 'id')),

    'tab.create': async (opts) => {
      if (opts !== undefined && opts !== null && typeof opts !== 'object') throw new Error('opts must be an object')
      const o = (opts ?? {}) as { sessionId?: unknown; url?: unknown }
      const sid = o.sessionId === undefined ? undefined : assertString(o.sessionId, 'sessionId')
      const url = o.url === undefined ? undefined : assertString(o.url, 'url')
      await c.waitForSessionProxies()
      return c.newTab(sid, url)
    },
    'tab.close': (id) => {
      c.tabs.close(assertString(id, 'id'))
      c.ensureTab()
    },
    'tab.activate': (id) => c.tabs.activate(assertString(id, 'id')),
    'tab.navigate': async (id, input) => {
      await c.waitForSessionProxies()
      c.tabs.navigate(assertString(id, 'id'), assertString(input, 'input'))
    },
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
    'layout.setPageBounds': (b) => {
      const rect = parseBounds(b)
      if (rect) c.tabs.setBounds(rect)
    },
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
    try {
      send[method](...args)
    } catch {
      /* ignore malformed fire-and-forget payloads */
    }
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
