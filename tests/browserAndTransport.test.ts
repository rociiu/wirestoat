import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir() },
  session: {},
  dialog: {},
  BaseWindow: class {},
  BrowserWindow: class {},
  WebContentsView: class {},
  Menu: {},
  clipboard: {}
}))

import { sanitizeNetworkSettings } from '../src/shared/importExport'
import { WirestoatDb } from '../src/main/db/database'
import { loadClientTlsFromSettings } from '../src/main/replay/httpClient'
import { stripPort, TabManager } from '../src/main/browser/tabManager'
import { hardenSessionPermissions, isAllowedPageNavigation, isAllowedShellRequestUrl, resolveDevRendererUrl, unprepareSession } from '../src/main/browser/security'
import { Controller, readBoundedFile, sanitizeDownloadFilename } from '../src/main/controller'
import { CH } from '../src/shared/ipc'

describe('Step 8: Browser usability, User-Agent override, and mTLS transport', () => {
  it('sanitizes User-Agent and mTLS settings and strips passphrase on project export', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wirestoat-step8-'))
    const db = new WirestoatDb(join(dir, 'test.db'))
    try {
      const p = db.createProject('mTLS Project')
      const saved = db.setNetworkSettings(p.id, {
        upstreamProxy: 'http://127.0.0.1:8080',
        proxyBypass: 'localhost',
        ignoreTlsErrors: true,
        defaultHttp2: false,
        defaultFollowRedirects: true,
        bodyCacheMaxMb: 50,
        userAgent: '  Mozilla/5.0 (CustomTester)  ',
        clientCertPath: '  /tmp/client.pem  ',
        clientKeyPath: '  /tmp/client.key  ',
        clientPfxPath: '',
        clientCertPassphrase: 'super-secret-passphrase'
      })
      expect(saved.userAgent).toBe('Mozilla/5.0 (CustomTester)')
      expect(saved.clientCertPath).toBe('/tmp/client.pem')
      expect(saved.clientKeyPath).toBe('/tmp/client.key')
      expect(saved.clientCertPassphrase).toBe('super-secret-passphrase')

      const exported = db.exportProject(p.id)
      expect(exported.networkSettings?.userAgent).toBe('Mozilla/5.0 (CustomTester)')
      expect(exported.networkSettings?.clientCertPassphrase).toBe('')

      expect(sanitizeNetworkSettings({}).userAgent).toBe('')
    } finally {
      db.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('loads PEM cert+key and PKCS#12 mTLS bundles and rejects partial PEM configs', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wirestoat-mtls-'))
    try {
      expect(loadClientTlsFromSettings({})).toBeUndefined()
      expect(() => loadClientTlsFromSettings({ clientCertPath: '/nonexistent.pem' })).toThrow(/both a client certificate path and a private key path/i)

      const certPath = join(dir, 'client.pem')
      const keyPath = join(dir, 'client.key')
      const pfxPath = join(dir, 'client.p12')
      writeFileSync(certPath, 'FAKE-CERT-PEM', 'utf8')
      writeFileSync(keyPath, 'FAKE-KEY-PEM', 'utf8')
      writeFileSync(pfxPath, Buffer.from([0x30, 0x82, 0x01, 0x02]))

      const pem = loadClientTlsFromSettings({ clientCertPath: certPath, clientKeyPath: keyPath, clientCertPassphrase: 'pw' })
      expect(pem?.cert?.toString()).toBe('FAKE-CERT-PEM')
      expect(pem?.key?.toString()).toBe('FAKE-KEY-PEM')
      expect(pem?.passphrase).toBe('pw')

      const pfx = loadClientTlsFromSettings({ clientPfxPath: pfxPath, clientCertPath: certPath, clientKeyPath: keyPath })
      expect(pfx?.pfx).toEqual(Buffer.from([0x30, 0x82, 0x01, 0x02]))
      expect(pfx?.cert).toBeUndefined()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('matches host:port and bare hostnames for subresource TLS cert trust', () => {
    const reloadCalls: string[] = []
    const mgr = new TabManager({ isDestroyed: () => false } as any, {
      getSession: () => undefined,
      attached: () => {},
      detached: () => {},
      changed: () => {},
      sendToDecoder: () => {}
    })
    const fakeTab = {
      id: 'tab-1',
      sessionId: 'sess-1',
      view: { webContents: { isDestroyed: () => false, reload: () => reloadCalls.push('tab-1') } },
      ready: Promise.resolve(),
      state: {
        id: 'tab-1',
        sessionId: 'sess-1',
        url: 'https://app.internal.local/',
        title: 'App',
        favicon: null,
        loading: false,
        canGoBack: false,
        canGoForward: false,
        secure: true,
        error: null,
        certError: null
      }
    }
    ;(mgr as any).tabs.set('tab-1', fakeTab)
    ;(mgr as any).activeId = 'tab-1'

    mgr.noteSubresourceCertError('sess-1', 'api.internal.local', 'net::ERR_CERT_AUTHORITY_INVALID')
    expect(fakeTab.state.certError).toEqual({
      host: 'api.internal.local',
      url: 'https://api.internal.local',
      error: 'net::ERR_CERT_AUTHORITY_INVALID'
    })
    expect(mgr.isCertHostAllowed('api.internal.local')).toBe(false)

    mgr.allowCertHost('api.internal.local:8443')
    expect(mgr.isCertHostAllowed('api.internal.local:8443', 'sess-1')).toBe(true)
    expect(mgr.isCertHostAllowed('api.internal.local:443', 'sess-1')).toBe(false)
    expect(mgr.isCertHostAllowed('api.internal.local:8443', 'sess-2')).toBe(false)
    expect(mgr.isCertHostAllowed('api.internal.local', 'sess-1')).toBe(true)
    expect(mgr.isCertHostAllowed('api.internal.local')).toBe(true)
    expect(fakeTab.state.certError).toBeNull()
    expect(reloadCalls).toEqual(['tab-1'])

    // Bare IPv6 literals are not truncated by stripPort
    expect(stripPort('::1')).toBe('::1')
    expect(stripPort('2001:db8::1')).toBe('2001:db8::1')
    expect(stripPort('[::1]:8443')).toBe('::1')
    expect(stripPort('staging.local:8443')).toBe('staging.local')

    // Allowing a cert host reloads matching open popups in the same session
    const popupReload = vi.fn()
    ;(mgr as any).popups.set('popup:1', {
      win: { isDestroyed: () => false, webContents: { reload: popupReload } },
      tabId: 'tab-1',
      sessionId: 'sess-1',
      certErrorHost: 'sso.internal.local:8443'
    })
    mgr.allowCertHost('sso.internal.local:8443', 'sess-1')
    expect(popupReload).toHaveBeenCalledTimes(1)
  })

  it('handles HTTP Basic/Digest auth prompts, submission, cancel, and tab cleanup', () => {
    const sent: Array<{ ch: string; payload: any }> = []
    const c: any = Object.assign(Object.create(Controller.prototype), {
      pendingAuth: new Map(),
      send: (ch: string, payload: any) => sent.push({ ch, payload })
    })

    const cb1 = vi.fn()
    c.onAuthRequired({ id: 't1' }, { url: 'https://staging.example.com/admin', host: 'staging.example.com', realm: 'Admin', scheme: 'basic', isProxy: false }, cb1)
    expect(sent).toHaveLength(1)
    expect(sent[0].ch).toBe(CH.authPrompt)
    expect(sent[0].payload.host).toBe('staging.example.com')

    c.respondAuth(sent[0].payload.id, 'alice', 'hunter2')
    expect(cb1).toHaveBeenCalledWith('alice', 'hunter2')

    // Popup auth prompt cancelled on popup detach, and auto-cancelled when rendererUnavailable is true
    const cbPopup = vi.fn()
    c.onAuthRequired(
      { id: 't1' },
      { url: 'https://sso.other.test/auth', host: 'sso.other.test', realm: 'SSO', scheme: 'basic', isProxy: false, isPopup: true, crossOrigin: true, pageOrigin: 'https://app.test' },
      cbPopup,
      'popup:1'
    )
    expect(sent[1].payload.crossOrigin).toBe(true)
    expect(sent[1].payload.isPopup).toBe(true)
    c.cancelPendingAuth('popup:1')
    expect(cbPopup).toHaveBeenCalledWith()

    const cbUnavail = vi.fn()
    c.rendererUnavailable = true
    c.onAuthRequired({ id: 't1' }, { url: 'https://staging.example.com/', host: 'staging.example.com', realm: '', scheme: 'basic', isProxy: false }, cbUnavail)
    expect(cbUnavail).toHaveBeenCalledWith()
    expect(sent).toHaveLength(2)
    expect(c.pendingAuth.size).toBe(0)

    const cb2 = vi.fn()
    c.onAuthRequired({ id: 't2' }, { url: 'https://staging.example.com/api', host: 'staging.example.com', realm: '', scheme: 'digest', isProxy: false }, cb2)
    c.respondAuth(sent[1].payload.id, null)
    expect(cb2).toHaveBeenCalledWith()

    const cb3 = vi.fn()
    c.onAuthRequired({ id: 't3' }, { url: 'https://staging.example.com/x', host: 'staging.example.com', realm: '', scheme: 'basic', isProxy: false }, cb3)
    c.cancelPendingAuth('t3')
    expect(cb3).toHaveBeenCalledWith()
    expect(c.pendingAuth.size).toBe(0)
  })

  it('auto-reattaches CDP capture when DevTools closes after debugger detach', async () => {
    const reattach = vi.fn().mockResolvedValue(undefined)
    const tab = {
      id: 'tab-1',
      state: { captureError: 'Capture detached: replaced_with_devtools' as string | null },
      view: { webContents: { isDestroyed: () => false, debugger: { isAttached: () => false } } }
    }
    const c: any = Object.assign(Object.create(Controller.prototype), {
      tabs: { get: (id: string) => (id === 'tab-1' ? tab : undefined) },
      reattachTabCapture: reattach
    })

    await c.onTabDevToolsClosed(tab)
    expect(reattach).toHaveBeenCalledWith('tab-1')

    reattach.mockClear()
    tab.state.captureError = null
    tab.view.webContents.debugger.isAttached = () => true
    await c.onTabDevToolsClosed(tab)
    expect(reattach).not.toHaveBeenCalled()
  })

  it('forwards custom User-Agent and loaded mTLS credentials into transportOptions', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wirestoat-topt-'))
    try {
      const certPath = join(dir, 'c.pem')
      const keyPath = join(dir, 'k.key')
      writeFileSync(certPath, 'CERT', 'utf8')
      writeFileSync(keyPath, 'KEY', 'utf8')
      const c: any = Object.assign(Object.create(Controller.prototype), {
        networkSettings: () => ({
          upstreamProxy: '',
          proxyBypass: '',
          ignoreTlsErrors: true,
          defaultHttp2: false,
          defaultFollowRedirects: false,
          bodyCacheMaxMb: 50,
          userAgent: 'WirestoatTestUA/1.0',
          clientCertPath: certPath,
          clientKeyPath: keyPath,
          clientPfxPath: '',
          clientCertPassphrase: ''
        }),
        identityConfig: () => ({ customAuthHeaders: [] })
      })
      const opts = c.transportOptions()
      expect(opts.defaultUserAgent).toBe('WirestoatTestUA/1.0')
      expect(opts.clientTls?.cert?.toString()).toBe('CERT')
      expect(opts.clientTls?.key?.toString()).toBe('KEY')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('ignores ELECTRON_RENDERER_URL in packaged builds and rejects non-loopback dev URLs', () => {
    expect(resolveDevRendererUrl(true, 'http://localhost:5173/')).toBeNull()
    expect(resolveDevRendererUrl(false, 'https://attacker.example/shell')).toBeNull()
    expect(resolveDevRendererUrl(false, 'file:///etc/passwd')).toBeNull()
    expect(resolveDevRendererUrl(false, 'http://localhost:5173')).toBe('http://localhost:5173/')
    expect(resolveDevRendererUrl(false, 'http://127.0.0.1:5173/index.html')).toBe('http://127.0.0.1:5173/index.html')

    // Navigation & shell request allow-lists
    expect(isAllowedPageNavigation('https://target.test/a')).toBe(true)
    expect(isAllowedPageNavigation('about:blank', { allowBlank: true })).toBe(true)
    expect(isAllowedPageNavigation('file:///etc/passwd')).toBe(false)
    expect(isAllowedPageNavigation('javascript:alert(1)')).toBe(false)
    expect(isAllowedPageNavigation('custom-scheme://launch')).toBe(false)
    expect(isAllowedPageNavigation('data:text/html,<h1>err</h1>', { allowErrorDataPage: false })).toBe(false)
    expect(isAllowedPageNavigation('data:text/html,<h1>err</h1>', { allowErrorDataPage: true })).toBe(true)

    expect(isAllowedShellRequestUrl('file:///app/out/renderer/index.html', null)).toBe(true)
    expect(isAllowedShellRequestUrl('https://attacker.example/beacon', null)).toBe(false)
    expect(isAllowedShellRequestUrl('https://attacker.example/beacon', 'http://localhost:5173/')).toBe(false)
    expect(isAllowedShellRequestUrl('http://localhost:5173/src/main.tsx', 'http://localhost:5173/')).toBe(true)
    expect(isAllowedShellRequestUrl('ws://localhost:5173/', 'http://localhost:5173/')).toBe(true)
  })

  it('denies device permissions and hardware choosers, and gates clipboard/fullscreen on focused main frames', () => {
    let reqHandler: any
    let checkHandler: any
    let deviceHandler: any
    const listeners = new Map<string, (...args: any[]) => void>()
    const fakeSession: any = {
      setPermissionRequestHandler: (fn: any) => { reqHandler = fn },
      setPermissionCheckHandler: (fn: any) => { checkHandler = fn },
      setDevicePermissionHandler: (fn: any) => { deviceHandler = fn },
      on: (ev: string, fn: any) => { listeners.set(ev, fn) }
    }
    hardenSessionPermissions(fakeSession)

    expect(deviceHandler()).toBe(false)
    for (const ev of ['select-usb-device', 'select-hid-device', 'select-serial-port', 'select-bluetooth-device']) {
      const preventDefault = vi.fn()
      const cb = vi.fn()
      listeners.get(ev)!({ preventDefault }, {}, cb)
      expect(preventDefault).toHaveBeenCalled()
      expect(cb).toHaveBeenCalledWith('')
    }

    const focusedWc = { isDestroyed: () => false, isFocused: () => true }
    const unfocusedWc = { isDestroyed: () => false, isFocused: () => false }
    const res: boolean[] = []
    reqHandler(focusedWc, 'clipboard-sanitized-write', (ok: boolean) => res.push(ok), { isMainFrame: true })
    reqHandler(unfocusedWc, 'clipboard-sanitized-write', (ok: boolean) => res.push(ok), { isMainFrame: true })
    reqHandler(focusedWc, 'clipboard-sanitized-write', (ok: boolean) => res.push(ok), { isMainFrame: false })
    reqHandler(focusedWc, 'geolocation', (ok: boolean) => res.push(ok), { isMainFrame: true })
    expect(res).toEqual([true, false, false, false])

    expect(checkHandler(focusedWc, 'fullscreen', 'https://a.test', { isMainFrame: true })).toBe(true)
    expect(checkHandler(unfocusedWc, 'fullscreen', 'https://a.test', { isMainFrame: true })).toBe(false)
    expect(checkHandler(focusedWc, 'fullscreen', 'https://a.test', { isMainFrame: false })).toBe(false)
    expect(() => unprepareSession('persist:wirestoat-test')).not.toThrow()
  })

  it('sanitizes dangerous download filenames against traversal and control characters', () => {
    expect(sanitizeDownloadFilename('..')).toBe('download')
    expect(sanitizeDownloadFilename('.')).toBe('download')
    expect(sanitizeDownloadFilename('../../../etc/passwd')).toBe('passwd')
    expect(sanitizeDownloadFilename('..\\..\\evil.exe')).toBe('evil.exe')
    expect(sanitizeDownloadFilename('report\x00\r\n.pdf')).toBe('report.pdf')
    expect(sanitizeDownloadFilename('...hidden')).toBe('hidden')
  })

  it('prevents boot-navigation races, supports hardReload on failedUrl, and clears notifyTimer on closeAll', async () => {
    const loads: string[] = []
    let releaseBoot!: () => void
    const bootPromise = new Promise<void>((r) => { releaseBoot = r })
    const reloadIgnoringCache = vi.fn()
    const changed = vi.fn()
    const mgr: any = new TabManager(
      { isDestroyed: () => false, contentView: { addChildView() {}, removeChildView() {} } } as any,
      {
        getSession: () => undefined,
        attached: () => {},
        detached: () => {},
        changed,
        sendToDecoder: () => {}
      }
    )
    const tab: any = {
      id: 't1',
      sessionId: 's1',
      view: {
        webContents: {
          isDestroyed: () => false,
          loadURL: (u: string) => { loads.push(u); return Promise.resolve() },
          reloadIgnoringCache,
          close: () => {}
        }
      },
      state: { id: 't1', sessionId: 's1', url: 'about:blank', title: '', favicon: null, loading: false, canGoBack: false, canGoForward: false, secure: false, error: null },
      ready: bootPromise
    }
    mgr.tabs.set('t1', tab)
    mgr.order = ['t1']
    mgr.navigate('t1', 'https://first.test')
    mgr.navigate('t1', 'https://second.test')
    releaseBoot()
    await new Promise((r) => setTimeout(r, 0))
    expect(loads).toEqual(['https://second.test'])

    // hardReload retries failedUrl via navigate rather than reloading data: error page
    tab.failedUrl = 'https://broken.test/'
    mgr.hardReload('t1')
    await new Promise((r) => setTimeout(r, 0))
    expect(loads).toEqual(['https://second.test', 'https://broken.test/'])
    expect(reloadIgnoringCache).not.toHaveBeenCalled()

    // hardReload calls reloadIgnoringCache when loaded normally
    tab.failedUrl = undefined
    mgr.hardReload('t1')
    expect(reloadIgnoringCache).toHaveBeenCalledTimes(1)

    // closeAll cancels pending notifyTimer
    mgr.notify()
    expect(mgr.notifyTimer).not.toBeNull()
    mgr.closeAll()
    expect(mgr.notifyTimer).toBeNull()
  })

  it('bounds file reads before loading, scopes OAST polls by project, caps Auto-Authz queue, and forwards mTLS/UA/auth to WS client', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'wirestoat-m8-'))
    try {
      const big = join(dir, 'big.bin')
      writeFileSync(big, Buffer.alloc(2048, 0x41))
      await expect(readBoundedFile(big, 1024, 'Test file')).rejects.toThrow(/exceeds/)
      await expect(readBoundedFile(dir, 1024, 'Test file')).rejects.toThrow(/regular file/)
      expect((await readBoundedFile(big, 4096, 'Test file')).length).toBe(2048)

      // OAST poll scoping by projectId
      let finishA!: () => void
      const pollCalls: string[] = []
      const c: any = Object.assign(Object.create(Controller.prototype), {
        workspace: { project: { id: 'proj-A' }, scope: [{ id: 's1', pattern: 'api.test', kind: 'include', enabled: true }], session: () => ({ id: 'sess-1' }) },
        oastPollInFlight: null,
        doPollOast() {
          const pid = this.workspace.project.id
          pollCalls.push(pid)
          if (pid === 'proj-A') {
            return new Promise((resolve) => {
              finishA = () => resolve({ config: {} as any, payloads: [], callbacks: [], polling: false })
            })
          }
          return Promise.resolve({ config: {} as any, payloads: [{ id: 'p-b' }], callbacks: [], polling: false })
        }
      })
      const pA1 = c.pollOast()
      const pA2 = c.pollOast()
      expect(pA1).toBe(pA2)
      c.workspace.project = { id: 'proj-B' }
      const pB = c.pollOast()
      expect(pB).not.toBe(pA1)
      expect((await pB).payloads).toEqual([{ id: 'p-b' }])
      finishA()
      await pA1
      expect(pollCalls).toEqual(['proj-A', 'proj-B'])

      // Auto-Authz skips postDataTruncated and caps queue at 200
      const authzCtrl: any = Object.assign(Object.create(Controller.prototype), {
        workspace: { project: { id: 'proj-1' }, scope: [{ id: 's1', pattern: 'api.test', kind: 'include', enabled: true }] },
        authzConfig: () => ({ enabled: true, deduplicate: false, skipStatic: false, onlyInScope: true, testTargets: [null] }),
        authzTriggeredIds: new Set<string>(),
        authzSeenKeys: new Set<string>(),
        authzQueue: Array.from({ length: 200 }, () => async () => {}),
        enqueueAuthz: vi.fn()
      })
      authzCtrl.maybeQueueAutoAuthz({
        id: 'r-trunc',
        sessionId: 's1',
        method: 'POST',
        url: 'https://api.test/items',
        host: 'api.test',
        path: '/items',
        headers: [],
        resourceType: 'Fetch',
        finished: true,
        inScope: true,
        postDataTruncated: true,
        response: { status: 200, statusText: 'OK', headers: [], mimeType: 'application/json', protocol: 'HTTP/1.1', fromCache: false }
      })
      expect(authzCtrl.enqueueAuthz).not.toHaveBeenCalled()
      authzCtrl.maybeQueueAutoAuthz({
        id: 'r-full-queue',
        sessionId: 's1',
        method: 'GET',
        url: 'https://api.test/items',
        host: 'api.test',
        path: '/items',
        headers: [],
        resourceType: 'Fetch',
        finished: true,
        inScope: true,
        response: { status: 200, statusText: 'OK', headers: [], mimeType: 'application/json', protocol: 'HTTP/1.1', fromCache: false }
      })
      expect(authzCtrl.enqueueAuthz).not.toHaveBeenCalled()

      // connectWsClient forwards clientTls, defaultUserAgent, and AuthTracker headers
      const certPath = join(dir, 'c.pem')
      const keyPath = join(dir, 'k.key')
      writeFileSync(certPath, 'CERT-WS', 'utf8')
      writeFileSync(keyPath, 'KEY-WS', 'utf8')
      const connectSpy = vi.fn().mockResolvedValue({ id: 'ws-1', url: 'wss://api.test/ws', status: 'open', createdAt: 1 })
      const wsCtrl: any = Object.assign(Object.create(Controller.prototype), {
        workspace: {
          scope: [{ id: 's1', pattern: 'api.test', kind: 'include', enabled: true }],
          session: (id: string) => (id === 'sess-1' ? { id: 'sess-1', name: 'Admin', persistent: false } : undefined)
        },
        auth: {
          records: () => [{ host: 'https://api.test', headers: [['authorization', 'Bearer ws-secret']], updatedAt: 1 }]
        },
        identityConfig: () => ({ customAuthHeaders: [], crossOriginMaps: [], bodyQueryRules: [] }),
        networkSettings: () => ({
          upstreamProxy: '',
          proxyBypass: '',
          ignoreTlsErrors: false,
          defaultHttp2: false,
          defaultFollowRedirects: false,
          bodyCacheMaxMb: 50,
          userAgent: 'WS-Agent/2.0',
          clientCertPath: certPath,
          clientKeyPath: keyPath,
          clientPfxPath: '',
          clientCertPassphrase: ''
        }),
        wsClient: { connect: connectSpy }
      })
      await wsCtrl.connectWsClient('wss://api.test/ws', { sessionId: 'sess-1', subprotocol: 'graphql-ws' })
      expect(connectSpy).toHaveBeenCalledWith(
        'wss://api.test/ws',
        expect.objectContaining({
          subprotocol: 'graphql-ws',
          defaultUserAgent: 'WS-Agent/2.0',
          extraHeaders: [['authorization', 'Bearer ws-secret']],
          clientTls: expect.objectContaining({ cert: Buffer.from('CERT-WS'), key: Buffer.from('KEY-WS') })
        })
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
