import { app, BrowserWindow } from 'electron'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { Controller } from '../../src/main/controller'
import { WirestoatDb } from '../../src/main/db/database'
import { registerIpc } from '../../src/main/ipc'
import { partitionFor } from '../../src/main/browser/security'
import { session } from 'electron'
import { CH } from '../../src/shared/ipc'
import { evidenceSnapshotText } from '../../src/shared/evidence'

const directory = process.env.WIRESTOAT_TEST_DIRECTORY!
const root = process.env.WIRESTOAT_TEST_ROOT!
app.setPath('userData', join(directory, 'profile'))
app.commandLine.appendSwitch('disable-background-networking')

const waitFor = async (predicate: () => unknown, label: string, timeout = 8000): Promise<void> => {
  const deadline = Date.now() + timeout
  while (!await predicate()) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${label}`)
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

void app.whenReady().then(async () => {
  let controller: Controller | undefined
  let window: BrowserWindow | undefined
  const received: Array<{ path: string; headers: http.IncomingHttpHeaders }> = []
  const server = http.createServer((req, res) => {
    const url = new URL(req.url!, 'http://localhost')
    received.push({ path: url.pathname, headers: req.headers })
    if (url.pathname === '/hang') return
    if (url.pathname === '/worker.js') {
      res.setHeader('Content-Type', 'application/javascript')
      return res.end('fetch("/worker-hit").then(r=>r.text()).then(x=>postMessage(x))')
    }
    if (url.pathname === '/iframe') return res.end('<script>fetch("/iframe-hit")</script>')
    if (url.pathname === '/redirect') { res.writeHead(302, { Location: '/echo' }); return res.end() }
    if (url.pathname === '/login') {
      const who = url.searchParams.get('who') === 'bob' ? 'bob' : 'alice'
      res.setHeader('Set-Cookie', `sid=${who}; Path=/; HttpOnly; SameSite=Lax`)
      res.setHeader('Content-Type', 'text/html')
      return res.end(`<input id="password" type="password"><script>fetch('/echo',{headers:{Authorization:'Bearer ${who}'}});</script>`)
    }
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ cookie: req.headers.cookie ?? '', auth: req.headers.authorization ?? '', rule: req.headers['x-live-rule'] ?? '', path: url.pathname }))
  })
  try {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const dbPath = join(directory, 'test.db')
    const db = new WirestoatDb(dbPath)
    window = new BrowserWindow({ show: false, webPreferences: { preload: join(root, 'out/preload/index.js'), contextIsolation: true, nodeIntegration: false, sandbox: true } })
    controller = new Controller(db, window)
    const c = controller
    registerIpc(window, c)
    c.addScope(new URL(base).host, 'include')
    const alice = c.workspace.defaultSession()
    const bob = c.createSession('Bob', false)
    const aliceTab = c.newTab(alice.id, `${base}/login?who=alice`)
    await window.loadFile(join(root, 'out/renderer/index.html'))
    await waitFor(() => window!.webContents.executeJavaScript('!!document.querySelector(".app .statusbar")'), 'renderer shell mounted')
    // A store snapshot loop can briefly mount the shell before React tears it down.
    await new Promise((resolve) => setTimeout(resolve, 250))
    assert.equal(await window.webContents.executeJavaScript('!!document.querySelector(".app .statusbar")'), true)
    console.log('PASS renderer shell stays mounted after startup')
    await waitFor(() => c.traffic.all().some((r) => r.path === '/echo' && r.sessionId === alice.id && r.finished), 'Alice browser capture')
    const bobTab = c.newTab(bob.id, `${base}/login?who=bob`)
    await waitFor(() => c.traffic.all().some((r) => r.path === '/echo' && r.sessionId === bob.id && r.finished), 'Bob browser capture')
    const aliceJar = await session.fromPartition(partitionFor(alice)).cookies.get({ url: base })
    const bobJar = await session.fromPartition(partitionFor(bob)).cookies.get({ url: base })
    assert.equal(aliceJar.find((cookie) => cookie.name === 'sid')?.value, 'alice')
    assert.equal(bobJar.find((cookie) => cookie.name === 'sid')?.value, 'bob')
    console.log('PASS Chromium capture and isolated cookie jars')

    const captured = c.traffic.all().find((r) => r.path === '/echo' && r.sessionId === alice.id)!
    const replay = await c.createReplay({ fromRequestId: captured.id })
    const attempts = await c.replayAs(replay.id, replay.request, [alice.id, bob.id, null])
    assert.deepEqual(attempts.map((a) => JSON.parse(a.response!.body).auth), ['Bearer alice', 'Bearer bob', ''])
    assert.deepEqual(attempts.map((a) => JSON.parse(a.response!.body).cookie), ['sid=alice', 'sid=bob', ''])
    console.log('PASS Replay As identities and anonymous credentials')

    const wc = c.tabs.get(bobTab)!.view.webContents
    await wc.executeJavaScript('document.querySelector("#password").value="must-not-be-captured";document.querySelector("#password").dispatchEvent(new Event("change",{bubbles:true}));fetch("/password-check")')
    await waitFor(() => c.traffic.all().some((r) => r.path === '/password-check' && r.finished), 'password attribution')
    assert.ok(!JSON.stringify(c.traffic.all().filter((r) => r.path === '/password-check')).includes('must-not-be-captured'))
    console.log('PASS sensitive input attribution redaction')

    db.setRules(c.workspace.project.id, [{ id: 'live', name: 'test', enabled: true, live: true, match: { host: '', pathContains: '', methods: [] }, actions: [{ type: 'setHeader', name: 'X-Live-Rule', value: 'yes' }] }])
    await c.setIntercept({ enabled: true })
    const before = received.length
    const pausedFetch = wc.executeJavaScript('fetch("/held").then(r=>r.json())')
    await waitFor(() => c.interceptState().queue.some((q) => q.request.url.endsWith('/held')), 'request interception')
    assert.ok(!received.slice(before).some((r) => r.path === '/held'))
    const held = c.interceptState().queue.find((q) => q.request.url.endsWith('/held'))!
    await assert.rejects(c.forwardIntercepted(held.id, { ...held.request, url: 'file:///invalid' }))
    assert.ok(c.interceptState().queue.some((q) => q.id === held.id))
    await c.forwardIntercepted(held.id)
    assert.equal((await pausedFetch).rule, 'yes')
    console.log('PASS native interception, failed-edit recovery and live rules')

    const worker = wc.executeJavaScript('new Promise(resolve=>{const w=new Worker("/worker.js");w.onmessage=e=>{w.terminate();resolve(e.data)}})')
    await waitFor(() => c.interceptState().queue.some((q) => /\/(worker\.js|worker-hit)$/.test(q.request.url)), 'worker bootstrap interception')
    const bootstrap = c.interceptState().queue.find((q) => q.request.url.endsWith('/worker.js'))
    if (bootstrap) await c.forwardIntercepted(bootstrap.id)
    await waitFor(() => c.interceptState().queue.some((q) => q.request.url.endsWith('/worker-hit')), 'first worker request interception')
    await c.forwardAll()
    await worker
    console.log('PASS first worker request captured and intercepted before sending')

    await c.setIntercept({ enabled: false })
    await wc.executeJavaScript('fetch("/redirect").then(r=>r.text())')
    await waitFor(() => c.traffic.all().some((r) => r.redirectedFrom && r.finished), 'redirect capture')
    const redirect = c.traffic.all().find((r) => r.path === '/redirect')!
    const final = c.traffic.all().find((r) => r.redirectedFrom === redirect.id)!
    assert.equal(redirect.response?.status, 302)
    assert.equal(final.response?.status, 200)
    console.log('PASS native redirect hop capture')

    // Phase 6: verify disk-backed response body persistence from Chromium capture.
    await waitFor(() => !!db.getResponseBody(c.workspace.project.id, captured.id), 'disk response body persisted')
    assert.ok(db.getResponseBody(c.workspace.project.id, captured.id)!.body.includes('sid=alice'))
    console.log('PASS disk-backed response body persistence from Chromium capture')

    // Phase 2: verify CDP response-stage interception + response body rewrite.
    await c.setIntercept({ enabled: true, stage: 'response' })
    const respIntercepted = wc.executeJavaScript('fetch("/echo").then(r=>r.json())')
    await waitFor(() => c.interceptState().queue.some((q) => q.stage === 'response' && q.request.url.endsWith('/echo')), 'response-stage interception')
    const heldResp = c.interceptState().queue.find((q) => q.stage === 'response' && q.request.url.endsWith('/echo'))!
    await c.forwardIntercepted(heldResp.id, undefined, {
      status: 200,
      statusText: 'OK',
      headers: [['content-type', 'application/json']],
      body: JSON.stringify({ rewritten: true })
    })
    assert.equal((await respIntercepted).rewritten, true)
    await c.setIntercept({ enabled: false, stage: 'request' })
    console.log('PASS native CDP response-stage interception and rewrite')

    const finding = await c.createFinding('Saved proof', [{ kind: 'request', requestId: captured.id, url: captured.url, summary: 'Alice response' }])
    c.clearTraffic()
    const imported = db.importProject(db.exportProject(c.workspace.project.id))
    assert.ok(db.listFindings(imported.id)[0].evidence[0].snapshot?.responseBody)
    const saved = finding.evidence[0].snapshot!
    assert.ok(evidenceSnapshotText(saved).includes('sid=alice'))
    console.log('PASS evidence after Clear Traffic and export/import')

    // Phase 5/6: verify optional local HTTP proxy captures external requests + persists disk body.
    const probe = http.createServer()
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve))
    const proxyPort = (probe.address() as AddressInfo).port
    await new Promise<void>((resolve) => probe.close(() => resolve()))
    const proxyState = await c.setProxyConfig({ enabled: true, host: '127.0.0.1', port: proxyPort, mitmTls: false })
    assert.equal(proxyState.running, true)
    const proxiedBody = await new Promise<string>((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port: proxyPort, method: 'GET', path: `${base}/echo?via=proxy`, headers: { Host: new URL(base).host } }, (res) => {
        const chunks: Buffer[] = []
        res.on('data', (ch) => chunks.push(ch))
        res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
      })
      req.on('error', reject)
      req.end()
    })
    assert.ok(proxiedBody.includes('/echo'))
    await waitFor(() => c.traffic.all().some((r) => r.source === 'proxy' && r.path === '/echo'), 'local proxy traffic capture')
    const proxiedReq = c.traffic.all().find((r) => r.source === 'proxy' && r.path === '/echo')!
    assert.ok(db.getResponseBody(c.workspace.project.id, proxiedReq.id)?.body.includes('/echo'))
    await c.setProxyConfig({ enabled: false })
    console.log('PASS local HTTP proxy capture and disk body persistence')

    const seq = db.createSequence(c.workspace.project.id, 'Stop test')
    db.updateSequence(seq.id, { steps: [{ id: 'hang', name: 'hang', request: { method: 'GET', url: `${base}/hang`, headers: [], body: '' }, extractions: [] }] })
    let sequenceDone = false
    const send = c.send.bind(c)
    c.send = (channel, payload) => { if (channel === CH.sequence && (payload as { done?: boolean }).done) sequenceDone = true; send(channel, payload) }
    const runId = c.runSequence(seq.id)
    await waitFor(() => received.some((r) => r.path === '/hang'), 'sequence request started')
    const stoppedAt = Date.now()
    c.stopSequence(runId)
    await waitFor(() => sequenceDone, 'sequence Stop')
    assert.ok(Date.now() - stoppedAt < 2000)
    console.log('PASS sequence Stop aborts native HTTP request promptly')

    const originalProject = c.workspace.project.id
    const second = db.createProject('Other')
    c.switchProject(() => c.workspace.open(second.id))
    assert.equal(c.workspace.project.id, second.id)
    assert.equal(c.traffic.size, 0)
    assert.ok(!c.tabs.list().some((t) => t.id === aliceTab || t.id === bobTab))
    console.log('PASS native project switch closes old captures')

    c.dispose()
    controller = undefined
    window.destroy()
    window = undefined
    const reopened = new WirestoatDb(dbPath)
    assert.ok(reopened.listFindings(originalProject)[0].evidence[0].snapshot?.responseBody)
    assert.ok(reopened.getResponseBody(originalProject, proxiedReq.id)?.body.includes('/echo'))
    reopened.close()
    console.log('PASS saved evidence and disk response bodies survive reopening SQLite')
    app.exit(0)
  } catch (error) {
    console.error(error)
    app.exit(1)
  } finally {
    controller?.dispose()
    window?.destroy()
    server.closeAllConnections()
    server.close()
  }
})
