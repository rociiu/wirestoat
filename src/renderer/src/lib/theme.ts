export type ThemeMode = 'dark' | 'light' | 'system'

const THEME_KEY = 'wirestoat.theme'

export function loadTheme(): ThemeMode {
  try {
    const saved = localStorage.getItem(THEME_KEY)
    return saved === 'system' || saved === 'light' ? saved : 'dark'
  } catch {
    return 'dark'
  }
}

let stopFollowing: (() => void) | undefined

export function applyTheme(mode: ThemeMode): void {
  stopFollowing?.()
  stopFollowing = undefined
  if (mode === 'system') {
    const light = window.matchMedia('(prefers-color-scheme: light)')
    const sync = () => { document.documentElement.dataset.theme = light.matches ? 'light' : 'dark' }
    sync()
    light.addEventListener('change', sync)
    stopFollowing = () => light.removeEventListener('change', sync)
  } else {
    document.documentElement.dataset.theme = mode
  }
  try {
    localStorage.setItem(THEME_KEY, mode)
  } catch {
    /* ignore */
  }
  try {
    window.wirestoat?.app?.setTheme?.(mode)
  } catch {
    /* ignore in tests or headless environments */
  }
}

export const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent)

/** Format a macOS shortcut hint (`⌘K`, `⇧⌘R`) for the active OS (`Ctrl+K`, `Ctrl+Shift+R`). */
export function formatShortcut(macHint: string): string {
  if (isMac) return macHint
  return macHint.replace(/⇧/g, 'Shift+').replace(/⌘/g, 'Ctrl+').replace(/⌥/g, 'Alt+')
}

export type Density = 'compact' | 'comfortable'

export function loadDensity(): Density {
  try {
    return localStorage.getItem('wirestoat.density') === 'comfortable' ? 'comfortable' : 'compact'
  } catch {
    return 'compact'
  }
}

export function applyDensity(density: Density): void {
  document.documentElement.dataset.density = density
  try {
    localStorage.setItem('wirestoat.density', density)
  } catch {
    // The selection still applies to this window.
  }
}
