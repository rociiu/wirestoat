export type ThemeMode = 'dark' | 'light'

const THEME_KEY = 'tracebit.theme'

export function loadTheme(): ThemeMode {
  try {
    return localStorage.getItem(THEME_KEY) === 'light' ? 'light' : 'dark'
  } catch {
    return 'dark'
  }
}

export function applyTheme(mode: ThemeMode): void {
  document.documentElement.dataset.theme = mode
  try {
    localStorage.setItem(THEME_KEY, mode)
  } catch {
    /* ignore */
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
    return localStorage.getItem('tracebit.density') === 'comfortable' ? 'comfortable' : 'compact'
  } catch {
    return 'compact'
  }
}

export function applyDensity(density: Density): void {
  document.documentElement.dataset.density = density
  try {
    localStorage.setItem('tracebit.density', density)
  } catch {
    // The selection still applies to this window.
  }
}
