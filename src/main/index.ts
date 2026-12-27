import { app, BrowserWindow, shell } from 'electron'
import { join } from 'node:path'
import { Controller } from './controller'
import { TracebitDb } from './db/database'
import { registerIpc } from './ipc'
import { installMenu } from './menu'

if (process.env.TRACEBIT_USER_DATA) app.setPath('userData', process.env.TRACEBIT_USER_DATA)
app.setName('Tracebit')

let controller: Controller | null = null

// Packaged builds get the icon from electron-builder; in dev, point at the source file.
const devIcon = app.isPackaged ? undefined : join(__dirname, '../../build/icon.png')

function createWindow(): void {
  const ui = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    title: 'Tracebit',
    icon: devIcon,
    backgroundColor: '#0f1115',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 14, y: 14 },
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false
    }
  })

  // The privileged UI never navigates and never opens windows.
  ui.webContents.on('will-navigate', (e, url) => {
    if (url !== ui.webContents.getURL()) e.preventDefault()
  })
  ui.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })

  const db = new TracebitDb(join(app.getPath('userData'), 'tracebit.db'))
  controller = new Controller(db, ui, undefined, join(app.getPath('userData'), 'ca'))
  registerIpc(ui, controller)
  const c = controller
  installMenu({
    newTab: () => c.newTab(),
    closeTab: () => c.closeActiveTab(),
    reload: () => c.tabs.active() && c.tabs.reload(c.tabs.activeTabId!),
    hardReload: () => c.tabs.active()?.view.webContents.reloadIgnoringCache(),
    back: () => c.tabs.active() && c.tabs.back(c.tabs.activeTabId!),
    forward: () => c.tabs.active() && c.tabs.forward(c.tabs.activeTabId!),
    newProject: () => c.shortcut('newProject'),
    shortcut: (name) => c.shortcut(name)
  })

  ui.webContents.once('did-finish-load', () => {
    c.ensureTab()
    if (process.env.TRACEBIT_START_URL && c.tabs.activeTabId) c.tabs.navigate(c.tabs.activeTabId, process.env.TRACEBIT_START_URL)
  })

  if (process.env['ELECTRON_RENDERER_URL']) void ui.loadURL(process.env['ELECTRON_RENDERER_URL'])
  else void ui.loadFile(join(__dirname, '../renderer/index.html'))

  ui.on('closed', () => {
    controller?.dispose()
    controller = null
  })
}

app.whenReady().then(() => {
  if (devIcon && process.platform === 'darwin') app.dock?.setIcon(devIcon)
  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  app.quit()
})
