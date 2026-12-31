import { app, BaseWindow, BrowserWindow, dialog, nativeTheme, screen, shell } from 'electron'
import { chmodSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { Controller } from './controller'
import { hardenDefaultSession, isAllowedShellRequestUrl, isHttpUrl, resolveDevRendererUrl } from './browser/security'
import { WirestoatDb } from './db/database'
import { registerIpc } from './ipc'
import { installMenu } from './menu'
import { loadWindowState, saveWindowState, type WindowBounds } from './windowState'

if (process.env.WIRESTOAT_USER_DATA) app.setPath('userData', process.env.WIRESTOAT_USER_DATA)
app.setName('Wirestoat')
if (process.platform === 'win32') app.setAppUserModelId('dev.wirestoat.app')

let controller: Controller | null = null
let mainWindow: BrowserWindow | null = null

// Enforce a single desktop instance per default profile so two windows never contend on SQLite or proxy ports.
// Isolated profiles launched via WIRESTOAT_USER_DATA (e.g. test harnesses) stay independent.
const hasLock = process.env.WIRESTOAT_USER_DATA ? true : app.requestSingleInstanceLock()
if (!hasLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show()
    mainWindow.focus()
  })
}

// Packaged builds get the icon from electron-builder; in dev, point at the source file.
const devIcon = app.isPackaged ? undefined : join(__dirname, '../../build/icon.png')

function createWindow(): void {
  const isMac = process.platform === 'darwin'
  const userDataDir = app.getPath('userData')
  if (process.platform !== 'win32') {
    try {
      mkdirSync(userDataDir, { recursive: true, mode: 0o700 })
      chmodSync(userDataDir, 0o700)
    } catch {
      /* best-effort on filesystems without POSIX permissions */
    }
  }
  const statePath = join(userDataDir, 'window-state.json')
  const displays = screen.getAllDisplays().map((d) => d.workArea)
  const initial = loadWindowState(statePath, displays)

  const ui = new BrowserWindow({
    x: initial.x,
    y: initial.y,
    width: initial.width,
    height: initial.height,
    minWidth: 960,
    minHeight: 600,
    show: false,
    title: 'Wirestoat',
    icon: devIcon,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0f1115' : '#f4f6f9',
    ...(isMac ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 14, y: 14 } } : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false
    }
  })
  mainWindow = ui

  let revealed = false
  const reveal = () => {
    if (revealed || ui.isDestroyed()) return
    revealed = true
    if (initial.maximized) ui.maximize()
    ui.show()
  }
  ui.once('ready-to-show', reveal)

  // Persist normal (non-maximized) bounds so the desktop window reopens where the user left it.
  let lastNormalBounds: WindowBounds = { ...initial }
  let saveTimer: NodeJS.Timeout | null = null
  const captureBounds = () => {
    if (ui.isDestroyed() || ui.isMinimized()) return
    if (!ui.isMaximized() && !ui.isFullScreen()) {
      const b = ui.getBounds()
      lastNormalBounds = { x: b.x, y: b.y, width: b.width, height: b.height, maximized: false }
    } else {
      lastNormalBounds = { ...lastNormalBounds, maximized: ui.isMaximized() }
    }
  }
  const scheduleSave = () => {
    captureBounds()
    if (saveTimer) clearTimeout(saveTimer)
    saveTimer = setTimeout(() => {
      saveTimer = null
      saveWindowState(statePath, lastNormalBounds)
    }, 300)
  }
  ui.on('resize', scheduleSave)
  ui.on('move', scheduleSave)
  ui.on('maximize', scheduleSave)
  ui.on('unmaximize', scheduleSave)
  ui.on('close', () => {
    if (saveTimer) {
      clearTimeout(saveTimer)
      saveTimer = null
    }
    captureBounds()
    saveWindowState(statePath, lastNormalBounds)
  })

  const devRendererUrl = resolveDevRendererUrl(app.isPackaged, process.env.ELECTRON_RENDERER_URL)
  hardenDefaultSession()

  // The privileged UI never navigates, never opens windows, and never makes outbound network requests.
  ui.webContents.on('will-navigate', (e, url) => {
    if (url !== ui.webContents.getURL()) e.preventDefault()
  })
  ui.webContents.on('will-frame-navigate', (details) => {
    if (details.url !== 'about:blank' && details.url !== 'about:srcdoc' && details.url !== ui.webContents.getURL()) {
      details.preventDefault()
    }
  })
  ui.webContents.on('will-redirect', (details) => {
    details.preventDefault()
  })
  ui.webContents.setWindowOpenHandler(({ url }) => {
    if (isHttpUrl(url)) void shell.openExternal(url).catch(() => {})
    return { action: 'deny' }
  })
  ui.webContents.session.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: !isAllowedShellRequestUrl(details.url, devRendererUrl) })
  })
  if (devRendererUrl) {
    const devOrigin = new URL(devRendererUrl).origin
    ui.webContents.session.webRequest.onHeadersReceived((details, callback) => {
      const headers = { ...(details.responseHeaders ?? {}) }
      if (details.url.startsWith(devOrigin)) {
        headers['Content-Security-Policy'] = [
          "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self' ws://localhost:* ws://127.0.0.1:*; frame-src 'none'; base-uri 'none'; form-action 'none'"
        ]
      }
      callback({ responseHeaders: headers })
    })
  }

  const db = new WirestoatDb(join(userDataDir, 'wirestoat.db'))
  controller = new Controller(db, ui, undefined, join(userDataDir, 'ca'))
  registerIpc(ui, controller)
  const c = controller
  installMenu({
    newTab: () => c.newTab(),
    closeTab: () => {
      const focused = BaseWindow.getFocusedWindow()
      if (focused && focused !== ui && !focused.isDestroyed()) {
        focused.close()
        return
      }
      c.closeActiveTab()
    },
    reload: () => c.tabs.activeTabId && c.tabs.reload(c.tabs.activeTabId),
    hardReload: () => c.tabs.activeTabId && c.tabs.hardReload(c.tabs.activeTabId),
    back: () => c.tabs.active() && c.tabs.back(c.tabs.activeTabId!),
    forward: () => c.tabs.active() && c.tabs.forward(c.tabs.activeTabId!),
    newProject: () => c.shortcut('newProject'),
    openSettings: () => c.shortcut('openSettings'),
    togglePageDevTools: () => c.tabs.activeTabId && c.tabs.toggleDevTools(c.tabs.activeTabId),
    toggleShellDevTools: () => ui.webContents.toggleDevTools(),
    showAbout: () => {
      void dialog.showMessageBox(ui, {
        type: 'info',
        title: 'About Wirestoat',
        message: `Wirestoat ${app.getVersion()}`,
        detail: [
          'A local-first web application & API security testing workbench with an embedded Chromium browser.',
          '',
          `Electron: ${process.versions.electron}`,
          `Chromium: ${process.versions.chrome}`,
          `Node.js: ${process.versions.node}`,
          'License: MIT'
        ].join('\n'),
        buttons: ['OK']
      }).catch(() => {})
    },
    shortcut: (name) => c.shortcut(name)
  })

  ui.webContents.once('did-finish-load', () => {
    reveal()
    c.ensureTab()
    if (process.env.WIRESTOAT_START_URL && c.tabs.activeTabId) c.tabs.navigate(c.tabs.activeTabId, process.env.WIRESTOAT_START_URL)
  })

  const loadShell = () => (devRendererUrl ? ui.loadURL(devRendererUrl) : ui.loadFile(join(__dirname, '../renderer/index.html')))

  ui.webContents.on('render-process-gone', () => {
    if (ui.isDestroyed()) return
    c.setRendererUnavailable(true)
    ui.webContents.once('did-finish-load', () => c.setRendererUnavailable(false))
    c.tabs.setVisible(false)
    void dialog.showMessageBox(ui, {
      type: 'error',
      message: 'Wirestoat’s interface stopped unexpectedly.',
      detail: 'Reopen the interface to recover saved work. Unsaved changes may be lost.',
      buttons: ['Reopen interface', 'Quit'],
      cancelId: 1
    }).then(({ response }) => {
      if (ui.isDestroyed()) return
      if (response === 0) return loadShell()
      app.quit()
    }).catch(error => {
      if (ui.isDestroyed()) return
      console.error('Unable to reopen interface', error)
      dialog.showErrorBox('Unable to reopen Wirestoat', 'Quit and reopen Wirestoat to recover saved work.')
    })
  })
  void loadShell().catch((error) => {
    if (ui.isDestroyed()) return
    console.error('Unable to load interface', error)
    dialog.showErrorBox('Unable to load Wirestoat', 'Wirestoat could not load its user interface. Try restarting the application.')
  })

  ui.on('closed', () => {
    if (mainWindow === ui) mainWindow = null
    controller?.dispose()
    controller = null
  })
}

if (hasLock) {
  app.on('web-contents-created', (_event, contents) => {
    contents.on('will-attach-webview', (event) => {
      event.preventDefault()
    })
  })
  app.whenReady().then(() => {
    if (process.platform === 'darwin') {
      if (devIcon) app.dock?.setIcon(devIcon)
      app.setAboutPanelOptions({
        applicationName: 'Wirestoat',
        applicationVersion: app.getVersion(),
        copyright: 'Copyright © 2026 Wirestoat contributors',
        website: 'https://github.com/rociiu/wirestoat'
      })
    }
    createWindow()
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })
}

app.on('window-all-closed', () => {
  app.quit()
})
