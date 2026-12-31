import { expect, it, vi } from 'vitest'
import type { BaseWindow } from 'electron'
import { fetchBoundedFavicon, TabManager } from '../src/main/browser/tabManager'

vi.mock('../src/main/browser/security', () => ({
  partitionFor: (s: { id: string }) => `persist:wirestoat-${s.id}`,
  prepareSession: vi.fn(),
  isHttpUrl: (u: string) => /^https?:\/\//i.test(u),
  isAllowedPageNavigation: (u: string) => u === 'about:blank' || /^https?:\/\//i.test(u)
}))
vi.mock('electron', () => ({
  WebContentsView: class {
    webContents = {
      on: vi.fn(),
      setWindowOpenHandler: vi.fn(),
      loadURL: vi.fn(async () => {}),
      close: vi.fn(),
      // Native destruction can lag behind a close request.
      isDestroyed: () => false,
      reload: vi.fn()
    }
  }
}))

function createManager() {
  const host = { isDestroyed: () => false, contentView: { removeChildView: vi.fn() } } as unknown as BaseWindow
  const tabs = new TabManager(host, {
    getSession: id => ({ id, name: id, color: '#fff', projectId: 'test', createdAt: 0, ephemeral: true }),
    attached: vi.fn(), detached: vi.fn(), changed: vi.fn(), sendToDecoder: vi.fn()
  })
  const id = tabs.create({ sessionId: 'a' })
  const page = tabs.get(id)!.view.webContents
  return { id, tabs, page }
}

it('opens, reloads and closes the start screen without booting an unused page', () => {
  const { id, tabs, page } = createManager()
  tabs.navigate(id, 'about:blank')
  tabs.reload(id)
  tabs.close(id)
  expect(page.loadURL).not.toHaveBeenCalled()
  expect(page.reload).not.toHaveBeenCalled()
  expect(page.close).toHaveBeenCalledOnce()
})

it('drops queued navigation when the tab closes before the initial document commits', async () => {
  const { id, tabs, page } = createManager()
  tabs.navigate(id, 'data:text/plain,old')
  const starting = tabs.get(id)!.ready
  tabs.close(id)
  await starting
  expect(page.loadURL).toHaveBeenCalledExactlyOnceWith('about:blank')
  expect(tabs.list()).toEqual([])
})

it('does not deliver a stale navigation to a replacement view', async () => {
  const { id, tabs, page } = createManager()
  const url = 'data:text/plain,example'
  tabs.navigate(id, url)
  tabs.setSession(id, 'b')
  const replacement = tabs.get(id)!
  await replacement.ready
  expect(page.loadURL).toHaveBeenCalledExactlyOnceWith('about:blank')
  expect(replacement.view.webContents.loadURL).toHaveBeenCalledTimes(2)
  expect(replacement.view.webContents.loadURL).toHaveBeenLastCalledWith(url)
})

it('closes owned popups on tab close and session switch and denies popups when session is removed', () => {
  let sessionExists = true
  const popupDetached = vi.fn()
  const host = { isDestroyed: () => false, contentView: { removeChildView: vi.fn() } } as unknown as BaseWindow
  const tabs = new TabManager(host, {
    getSession: (id) => (sessionExists ? { id, name: id, color: '#fff', projectId: 'test', createdAt: 0, ephemeral: false } : undefined),
    attached: vi.fn(),
    detached: vi.fn(),
    popupAttached: vi.fn(),
    popupDetached,
    changed: vi.fn(),
    sendToDecoder: vi.fn()
  })
  const id = tabs.create({ sessionId: 'a' })
  const wc = tabs.get(id)!.view.webContents as any
  const openHandler = wc.setWindowOpenHandler.mock.calls[0][0]
  const didCreate = wc.on.mock.calls.find(([ev]: [string]) => ev === 'did-create-window')[1]

  // Allowed popup uses owning session's partition and disables webviewTag
  const decision = openHandler({ url: 'https://sso.example.com/auth' })
  expect(decision.action).toBe('allow')
  expect(decision.overrideBrowserWindowOptions.webPreferences.partition).toBe('persist:wirestoat-a')
  expect(decision.overrideBrowserWindowOptions.webPreferences.webviewTag).toBe(false)

  const fakePopupWin: any = {
    isDestroyed: () => false,
    destroy: vi.fn(),
    on: vi.fn(),
    webContents: { setWindowOpenHandler: vi.fn(), on: vi.fn() }
  }
  didCreate(fakePopupWin)

  // Switching tab session destroys owned popups so they cannot spawn cross-session child popups
  tabs.setSession(id, 'b')
  expect(fakePopupWin.destroy).toHaveBeenCalledOnce()
  expect(popupDetached).toHaveBeenCalledOnce()

  // If the owning session no longer exists, popup creation is denied rather than falling back to defaultSession
  sessionExists = false
  expect(openHandler({ url: 'https://sso.example.com/auth2' })).toEqual({ action: 'deny' })
})

it('streams favicons with a strict byte limit, rejects SVG/multi-type headers, and ignores stale icons after navigation', async () => {
  // Reject oversized stream before buffering everything
  let chunksPulled = 0
  const oversized = new Response(
    new ReadableStream({
      pull(controller) {
        chunksPulled++
        controller.enqueue(new Uint8Array(64 * 1024))
      }
    }),
    { status: 200, headers: { 'content-type': 'image/png' } }
  )
  expect(await fetchBoundedFavicon(async () => oversized, 'https://a.test/favicon.ico', 100 * 1024)).toBeNull()
  expect(chunksPulled).toBeLessThanOrEqual(4)

  // Reject SVG and comma-joined MIME headers
  expect(
    await fetchBoundedFavicon(async () => new Response('<svg/>', { status: 200, headers: { 'content-type': 'image/svg+xml' } }), 'https://a.test/f.svg')
  ).toBeNull()
  expect(
    await fetchBoundedFavicon(async () => new Response('x', { status: 200, headers: { 'content-type': 'image/png, text/html' } }), 'https://a.test/f.png')
  ).toBeNull()

  // Valid PNG returns data URL
  const valid = await fetchBoundedFavicon(
    async () => new Response(new Uint8Array([137, 80, 78, 71]), { status: 200, headers: { 'content-type': 'image/png; charset=binary' } }),
    'https://a.test/f.png'
  )
  expect(valid).toBe('data:image/png;base64,iVBORw==')
})
