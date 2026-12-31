import { Menu, app, shell, type MenuItemConstructorOptions } from 'electron'
import type { ShortcutName } from '@shared/ipc'

export interface MenuActions {
  newTab(): void
  closeTab(): void
  reload(): void
  hardReload(): void
  back(): void
  forward(): void
  newProject(): void
  openSettings(): void
  togglePageDevTools(): void
  toggleShellDevTools?(): void
  showAbout?(): void
  shortcut(name: ShortcutName): void
}

/** Application menu. Accelerators here also work while the inspected page has focus. */
export function installMenu(a: MenuActions): void {
  const isMac = process.platform === 'darwin'
  const template: MenuItemConstructorOptions[] = [
    ...(isMac
      ? ([
          {
            label: app.name,
            submenu: [
              { role: 'about' },
              { type: 'separator' },
              { label: 'Settings…', accelerator: 'CmdOrCtrl+,', click: a.openSettings },
              { type: 'separator' },
              { role: 'hide' },
              { role: 'hideOthers' },
              { role: 'unhide' },
              { type: 'separator' },
              { role: 'quit' }
            ]
          }
        ] as MenuItemConstructorOptions[])
      : []),
    {
      label: 'File',
      submenu: [
        { label: 'New Tab', accelerator: 'CmdOrCtrl+T', click: a.newTab },
        { label: 'Close Tab', accelerator: 'CmdOrCtrl+W', click: a.closeTab },
        { label: 'New Project…', accelerator: 'CmdOrCtrl+Shift+N', click: a.newProject },
        { type: 'separator' },
        { label: 'Open Location', accelerator: 'CmdOrCtrl+L', click: () => a.shortcut('focusAddress') },
        ...(!isMac
          ? ([
              { type: 'separator' },
              { label: 'Settings…', accelerator: 'CmdOrCtrl+,', click: a.openSettings },
              { type: 'separator' },
              { role: 'quit' }
            ] as MenuItemConstructorOptions[])
          : [])
      ]
    },
    {
      label: 'Edit',
      submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }]
    },
    {
      label: 'View',
      submenu: [
        { label: 'Reload', accelerator: 'CmdOrCtrl+R', click: a.reload },
        { label: 'Hard Reload', accelerator: 'CmdOrCtrl+Alt+R', click: a.hardReload },
        { type: 'separator' },
        { label: 'Show / Hide Browser', accelerator: 'CmdOrCtrl+B', click: () => a.shortcut('toggleBrowser') },
        { label: 'Browser Only', accelerator: 'CmdOrCtrl+\\', click: () => a.shortcut('toggleTraffic') },
        { label: 'Tool Only (Focus)', accelerator: 'CmdOrCtrl+Shift+\\', click: () => a.shortcut('maximizePanel') },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        { type: 'separator' },
        { label: 'Inspect Page (DevTools)', accelerator: 'CmdOrCtrl+Alt+I', click: a.togglePageDevTools },
        ...(app.isPackaged
          ? []
          : ([{ label: 'Toggle App Shell DevTools', accelerator: 'CmdOrCtrl+Alt+Shift+I', click: () => a.toggleShellDevTools?.() }] as MenuItemConstructorOptions[]))
      ]
    },
    {
      label: 'History',
      submenu: [
        { label: 'Back', accelerator: 'CmdOrCtrl+[', click: a.back },
        { label: 'Forward', accelerator: 'CmdOrCtrl+]', click: a.forward }
      ]
    },
    {
      label: 'Security',
      submenu: [
        { label: 'Command Palette…', accelerator: 'CmdOrCtrl+K', click: () => a.shortcut('palette') },
        { label: 'Toggle Intercept', accelerator: 'CmdOrCtrl+I', click: () => a.shortcut('toggleIntercept') },
        { label: 'Filter Traffic', accelerator: 'CmdOrCtrl+F', click: () => a.shortcut('focusSearch') },
        { label: 'Send Selected Request to Repeater', accelerator: 'CmdOrCtrl+Shift+R', click: () => a.shortcut('sendToReplay') }
      ]
    },
    isMac ? { role: 'windowMenu' } : { label: 'Window', submenu: [{ role: 'minimize' }, { role: 'close' }] },
    {
      role: 'help',
      submenu: [
        { label: 'User Guide', accelerator: 'F1', click: () => a.shortcut('userGuide') },
        { type: 'separator' },
        { label: 'Wirestoat Documentation', click: () => void shell.openExternal('https://github.com/rociiu/wirestoat#readme').catch(() => {}) },
        { label: 'Report an Issue…', click: () => void shell.openExternal('https://github.com/rociiu/wirestoat/issues').catch(() => {}) },
        { label: 'Security Policy', click: () => void shell.openExternal('https://github.com/rociiu/wirestoat/security').catch(() => {}) },
        ...(!isMac && a.showAbout ? ([{ type: 'separator' }, { label: 'About Wirestoat', click: a.showAbout }] as MenuItemConstructorOptions[]) : [])
      ]
    }
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}
