import { existsSync, readFileSync, writeFileSync } from 'node:fs'

export interface WindowBounds {
  x?: number
  y?: number
  width: number
  height: number
  maximized?: boolean
}

export interface DisplayWorkArea {
  x: number
  y: number
  width: number
  height: number
}

export const DEFAULT_WINDOW_STATE: WindowBounds = {
  width: 1440,
  height: 900,
  maximized: false
}

const MIN_WIDTH = 960
const MIN_HEIGHT = 600

function intersects(a: Required<Pick<WindowBounds, 'x' | 'y' | 'width' | 'height'>>, b: DisplayWorkArea): boolean {
  const overlapX = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
  const overlapY = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
  const titlebarReachable = a.y >= b.y && a.y <= b.y + b.height - 40
  return overlapX >= 80 && overlapY >= 60 && titlebarReachable
}

/**
 * Clamp and validate a persisted window rectangle against currently connected display work areas.
 * If the saved position is off-screen (e.g. an external monitor was unplugged), drops x/y so Electron
 * centers the window on the primary display instead.
 */
export function normalizeWindowState(raw: unknown, workAreas: DisplayWorkArea[]): WindowBounds {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_WINDOW_STATE }
  const r = raw as Record<string, unknown>
  const width = typeof r.width === 'number' && Number.isFinite(r.width) && r.width > 0 ? Math.max(MIN_WIDTH, Math.round(r.width)) : DEFAULT_WINDOW_STATE.width
  const height = typeof r.height === 'number' && Number.isFinite(r.height) && r.height > 0 ? Math.max(MIN_HEIGHT, Math.round(r.height)) : DEFAULT_WINDOW_STATE.height
  const maximized = r.maximized === true
  const hasPos = typeof r.x === 'number' && Number.isFinite(r.x) && typeof r.y === 'number' && Number.isFinite(r.y)
  if (!hasPos) return { width, height, maximized }

  const x = Math.round(r.x as number)
  const y = Math.round(r.y as number)
  if (!workAreas.length || workAreas.some((area) => intersects({ x, y, width, height }, area))) {
    return { x, y, width, height, maximized }
  }
  // Saved coordinates are no longer visible on any connected monitor; recenter while preserving size.
  return { width, height, maximized }
}

/** Load persisted main-window bounds from disk, falling back cleanly to defaults. */
export function loadWindowState(filePath: string, workAreas: DisplayWorkArea[]): WindowBounds {
  try {
    if (!existsSync(filePath)) return { ...DEFAULT_WINDOW_STATE }
    return normalizeWindowState(JSON.parse(readFileSync(filePath, 'utf8')), workAreas)
  } catch {
    return { ...DEFAULT_WINDOW_STATE }
  }
}

/** Persist main-window bounds to disk (best-effort; never throws during close/resize). */
export function saveWindowState(filePath: string, state: WindowBounds): void {
  try {
    writeFileSync(
      filePath,
      JSON.stringify({
        x: state.x,
        y: state.y,
        width: Math.max(MIN_WIDTH, Math.round(state.width)),
        height: Math.max(MIN_HEIGHT, Math.round(state.height)),
        maximized: state.maximized === true
      }),
      'utf8'
    )
  } catch {
    /* ignore disk write errors during shutdown */
  }
}
