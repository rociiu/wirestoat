import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DEFAULT_WINDOW_STATE, loadWindowState, normalizeWindowState, saveWindowState } from '../src/main/windowState'

const primaryDisplay = [{ x: 0, y: 0, width: 1920, height: 1080 }]

describe('Desktop window state persistence', () => {
  it('returns defaults for missing or malformed input', () => {
    expect(normalizeWindowState(null, primaryDisplay)).toEqual(DEFAULT_WINDOW_STATE)
    expect(normalizeWindowState('bad', primaryDisplay)).toEqual(DEFAULT_WINDOW_STATE)
    expect(normalizeWindowState({ width: NaN, height: -5 }, primaryDisplay)).toEqual(DEFAULT_WINDOW_STATE)
  })

  it('enforces minimum dimensions and preserves visible coordinates', () => {
    expect(normalizeWindowState({ x: 120, y: 80, width: 400, height: 300, maximized: true }, primaryDisplay)).toEqual({
      x: 120,
      y: 80,
      width: 960,
      height: 600,
      maximized: true
    })
  })

  it('drops off-screen coordinates when an external monitor is disconnected', () => {
    const offscreen = normalizeWindowState({ x: 3000, y: 200, width: 1400, height: 850, maximized: false }, primaryDisplay)
    expect(offscreen).toEqual({ width: 1400, height: 850, maximized: false })
    expect(offscreen.x).toBeUndefined()
    expect(offscreen.y).toBeUndefined()

    // Titlebar above the top edge or below the reachable bottom strip must also recenter.
    const aboveTop = normalizeWindowState({ x: 100, y: -200, width: 1200, height: 800, maximized: false }, primaryDisplay)
    expect(aboveTop.x).toBeUndefined()
    expect(aboveTop.y).toBeUndefined()
    const belowBottom = normalizeWindowState({ x: 100, y: 1060, width: 1200, height: 800, maximized: false }, primaryDisplay)
    expect(belowBottom.x).toBeUndefined()
    expect(belowBottom.y).toBeUndefined()
  })

  it('round-trips window state cleanly through disk and tolerates corrupt JSON', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wirestoat-winstate-'))
    const file = join(dir, 'window-state.json')
    try {
      expect(loadWindowState(file, primaryDisplay)).toEqual(DEFAULT_WINDOW_STATE)

      saveWindowState(file, { x: 100, y: 120, width: 1280, height: 800, maximized: false })
      expect(loadWindowState(file, primaryDisplay)).toEqual({ x: 100, y: 120, width: 1280, height: 800, maximized: false })

      await writeFile(file, '{not-json', 'utf8')
      expect(loadWindowState(file, primaryDisplay)).toEqual(DEFAULT_WINDOW_STATE)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
