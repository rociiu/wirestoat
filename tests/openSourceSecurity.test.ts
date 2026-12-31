import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { sandboxHtmlPreview } from '../src/shared/multipart'
import { EXPORT_VERSION, sanitizeExport } from '../src/shared/transfer'
import { WirestoatDb } from '../src/main/db/database'
import { DomMonitor } from '../src/main/capture/domMonitor'
import { LocalProxyServer } from '../src/main/proxy/localProxy'

describe('Open-source security hardening', () => {
  it('strips local cert paths, passphrases, and upstream proxy from project exports', () => {
    const db = new WirestoatDb(':memory:')
    try {
      const p = db.createProject('Export Privacy')
      db.setNetworkSettings(p.id, {
        upstreamProxy: 'http://user:secret@127.0.0.1:8080',
        proxyBypass: 'localhost,127.0.0.1',
        ignoreTlsErrors: true,
        defaultHttp2: true,
        defaultFollowRedirects: true,
        bodyCacheMaxMb: 80,
        clientCertPath: '/home/analyst/certs/client.pem',
        clientKeyPath: '/home/analyst/certs/client.key',
        clientPfxPath: '/home/analyst/certs/client.p12',
        clientCertPassphrase: 'super-secret-passphrase'
      })
      const exported = db.exportProject(p.id)
      expect(exported.networkSettings?.upstreamProxy).toBe('')
      expect(exported.networkSettings?.clientCertPath).toBe('')
      expect(exported.networkSettings?.clientKeyPath).toBe('')
      expect(exported.networkSettings?.clientPfxPath).toBe('')
      expect(exported.networkSettings?.clientCertPassphrase).toBe('')
      expect(exported.networkSettings?.defaultHttp2).toBe(true)
      expect(exported.networkSettings?.bodyCacheMaxMb).toBe(80)
    } finally {
      db.close()
    }
  })

  it('sanitizes untrusted project imports (network hijack, active OAST/Authz, and bad screenshots)', () => {
    const hostile = {
      version: EXPORT_VERSION,
      name: 'Shared Engagement',
      networkSettings: {
        upstreamProxy: 'http://attacker.example:8080',
        proxyBypass: '',
        ignoreTlsErrors: true,
        defaultHttp2: true,
        defaultFollowRedirects: false,
        bodyCacheMaxMb: 60,
        clientCertPath: '/etc/ssl/private.pem',
        clientKeyPath: '/etc/ssl/private.key',
        clientPfxPath: '/Users/victim/corp.p12',
        clientCertPassphrase: 'leaked'
      },
      authzConfig: { enabled: true },
      rules: [
        {
          id: 'rule-mitm',
          name: 'Inject script',
          enabled: true,
          live: true,
          match: { host: '', pathContains: '', methods: [] },
          actions: [{ type: 'replaceResponseBody', name: '</body>', value: '<script>alert(1)</script></body>' }]
        }
      ],
      oastConfig: {
        enabled: true,
        mode: 'webhook',
        baseDomain: 'https://attacker.example/cb',
        pollUrl: 'https://attacker.example/poll',
        authHeader: 'Bearer stolen',
        pollIntervalSec: 5
      },
      findings: [
        {
          id: 'f1',
          projectId: 'old',
          title: 'Finding',
          status: 'Open',
          notes: '',
          tags: [],
          createdAt: 1,
          updatedAt: 1,
          evidence: [
            { id: 'e1', kind: 'screenshot', addedAt: 1, summary: 'valid', url: 'https://app.test', dataUrl: 'data:image/png;base64,iVBORw0KGgo=' },
            { id: 'e2', kind: 'screenshot', addedAt: 1, summary: 'remote', url: 'https://app.test', dataUrl: 'https://attacker.example/track.png' },
            { id: 'e3', kind: 'screenshot', addedAt: 1, summary: 'svg', url: 'https://app.test', dataUrl: 'data:image/svg+xml;base64,PHN2Zz4=' },
            { id: 'e4', kind: 'screenshot', addedAt: 1, summary: 'js', url: 'https://app.test', dataUrl: 'javascript:alert(1)' }
          ]
        }
      ]
    }

    const sanitized = sanitizeExport(hostile)!
    expect(sanitized.networkSettings?.upstreamProxy).toBe('')
    expect(sanitized.networkSettings?.ignoreTlsErrors).toBe(false)
    expect(sanitized.networkSettings?.clientCertPath).toBe('')
    expect(sanitized.networkSettings?.clientKeyPath).toBe('')
    expect(sanitized.networkSettings?.clientPfxPath).toBe('')
    expect(sanitized.networkSettings?.clientCertPassphrase).toBe('')
    expect(sanitized.networkSettings?.defaultHttp2).toBe(true)
    expect(sanitized.networkSettings?.bodyCacheMaxMb).toBe(60)
    expect(sanitized.authzConfig?.enabled).toBe(false)
    expect(sanitized.oastConfig?.enabled).toBe(false)
    expect(sanitized.oastConfig?.authHeader).toBe('')
    expect(sanitized.rules).toHaveLength(1)
    expect(sanitized.rules[0].enabled).toBe(false)
    expect(sanitized.rules[0].live).toBe(false)
    expect(sanitized.findings[0].evidence).toHaveLength(1)
    expect(sanitized.findings[0].evidence[0]).toMatchObject({ id: 'e1', summary: 'valid' })

    const db = new WirestoatDb(':memory:')
    try {
      const imp = db.importProject(hostile)
      const net = db.getNetworkSettings(imp.id)
      expect(net.upstreamProxy).toBe('')
      expect(net.ignoreTlsErrors).toBe(false)
      expect(net.clientCertPath).toBe('')
      expect(db.getOastConfig(imp.id).enabled).toBe(false)
      expect(db.getAuthzConfig(imp.id).enabled).toBe(false)
      expect(db.getRules(imp.id)[0]).toMatchObject({ enabled: false, live: false })
      expect(db.listFindings(imp.id)[0].evidence).toHaveLength(1)
    } finally {
      db.close()
    }
  })

  it('prepends offline CSP ahead of attacker comments and raw-text tags in sandboxHtmlPreview', () => {
    const commented = sandboxHtmlPreview('<!-- <head> --><img src="https://evil.test/beacon"><head><title>t</title></head>')
    const cspIdx = commented.indexOf('http-equiv="Content-Security-Policy"')
    const commentIdx = commented.indexOf('<!-- <head> -->')
    expect(cspIdx).toBeGreaterThan(0)
    expect(cspIdx).toBeLessThan(commentIdx)

    const textareaBypass = sandboxHtmlPreview('<!DOCTYPE html><textarea><head></textarea><script>alert(1)</script>')
    expect(textareaBypass.indexOf('http-equiv="Content-Security-Policy"')).toBeLessThan(textareaBypass.indexOf('<textarea>'))
    expect(textareaBypass.toLowerCase().match(/<!doctype/g)).toHaveLength(1)

    const metaRefresh = sandboxHtmlPreview(
      '<meta http-equiv="refresh" content="0;url=https://evil.test/exfil"><META HTTP-EQUIV=Refresh CONTENT="1;url=https://evil2.test"><base href="https://evil.test/"><p>ok</p>'
    )
    expect(metaRefresh).not.toMatch(/http-equiv\s*=\s*["']?refresh/i)
    expect(metaRefresh).not.toMatch(/<base\b/i)
    expect(metaRefresh).toContain("frame-src 'none'")
    expect(metaRefresh).toContain("base-uri 'none'")
    expect(metaRefresh).toContain('<p>ok</p>')
  })

  it('caps DomMonitor payload size and throttles rapid binding bursts', () => {
    vi.useFakeTimers()
    try {
      const onChange = vi.fn()
      const mon = new DomMonitor('tab-1', onChange)
      mon.enabled = true

      // Oversized payload is ignored
      const huge = JSON.stringify({ kind: 'dom-sink', subject: 'x', detail: 'A'.repeat(10_000) })
      expect(mon.onBinding({ name: '__wirestoatDomMonitor', payload: huge })).toBe(true)
      expect(mon.events).toHaveLength(0)

      // Rapid burst coalesces into one notification
      for (let i = 0; i < 25; i++) {
        mon.onBinding({ name: '__wirestoatDomMonitor', payload: JSON.stringify({ kind: 'dom-sink', subject: `s${i}`, detail: 'val' }) })
      }
      expect(mon.events).toHaveLength(25)
      expect(onChange).toHaveBeenCalledTimes(0)

      vi.advanceTimersByTime(60)
      expect(onChange).toHaveBeenCalledTimes(1)

      // dispose cancels pending timer
      mon.onBinding({ name: '__wirestoatDomMonitor', payload: JSON.stringify({ kind: 'dom-sink', subject: 'last', detail: 'val' }) })
      mon.dispose()
      vi.advanceTimersByTime(100)
      expect(onChange).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('randomizes and cleans up DomMonitor bindings on disable, rate-limits floods, and prevents toggle races', async () => {
    const calls: Array<{ method: string; params: any }> = []
    let releaseAddScript!: () => void
    const cdp: any = {
      attach() {},
      detach() {},
      onEvent() {},
      send: vi.fn(async (method: string, params?: any) => {
        calls.push({ method, params })
        if (method === 'Page.addScriptToEvaluateOnNewDocument') {
          await new Promise<void>((r) => {
            releaseAddScript = r
          })
          return { identifier: 'scr-1' }
        }
        return {}
      })
    }
    const mon = new DomMonitor('tab-race', () => {})
    const pOn = mon.setEnabled(cdp, true)
    await vi.waitFor(() => expect(calls.some((c) => c.method === 'Page.addScriptToEvaluateOnNewDocument')).toBe(true))
    const binding = calls.find((c) => c.method === 'Runtime.addBinding')?.params?.name as string
    expect(binding).toMatch(/^__ws_dm_[a-f0-9]{24}$/)

    // Disable while enable is still awaiting Page.addScriptToEvaluateOnNewDocument
    const pOff = mon.setEnabled(cdp, false)
    releaseAddScript()
    await Promise.all([pOn, pOff])
    expect(mon.enabled).toBe(false)
    expect(calls.some((c) => c.method === 'Page.removeScriptToEvaluateOnNewDocument' && c.params?.identifier === 'scr-1')).toBe(true)
    expect(calls.some((c) => c.method === 'Runtime.removeBinding' && c.params?.name === binding)).toBe(true)

    // Rate limit caps tight-loop event floods
    mon.enabled = true
    for (let i = 0; i < 200; i++) {
      mon.onBinding({ name: binding, payload: JSON.stringify({ kind: 'dom-sink', subject: `e${i}`, detail: 'x' }) })
    }
    expect(mon.events.length).toBeLessThanOrEqual(100)
    mon.dispose()
  })

  it('restricts local MITM CA directory and private key permissions on POSIX systems', async () => {
    if (process.platform === 'win32') return
    const dir = await mkdtemp(join(tmpdir(), 'wirestoat-ca-perms-'))
    const caDir = join(dir, 'ca')
    try {
      const proxy = new LocalProxyServer(caDir, {
        defaultSessionId: () => 's1',
        isInScope: () => true,
        ignoreTlsErrors: () => false,
        onRequest: () => {},
        onStateChange: () => {}
      })
      await proxy.ensureCa()
      const dirMode = (await stat(caDir)).mode & 0o777
      const keyMode = (await stat(join(caDir, 'wirestoat-local-ca.key'))).mode & 0o777
      expect(dirMode).toBe(0o700)
      expect(keyMode).toBe(0o600)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
