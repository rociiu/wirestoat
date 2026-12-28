// Exercise the actual .app through a private child-process pipe. No listening port or test code in the bundle.
const { spawn, execFileSync } = require('node:child_process')
const { existsSync, mkdtempSync, realpathSync, rmSync } = require('node:fs')
const { join, resolve } = require('node:path')
const { tmpdir } = require('node:os')
const { once } = require('node:events')
const { setTimeout: delay } = require('node:timers/promises')
const assert = require('node:assert/strict')
const { pathToFileURL } = require('node:url')

const seconds = Number(process.env.WIRESTOAT_SOAK_SECONDS ?? 300)
assert.ok(Number.isFinite(seconds) && seconds >= 0)
const bundle = realpathSync(resolve(__dirname, '../dist', process.arch === 'arm64' ? 'mac-arm64' : 'mac', 'Wirestoat.app'))
const binary = join(bundle, 'Contents/MacOS/Wirestoat')
const shell = pathToFileURL(join(bundle, 'Contents/Resources/app.asar/out/renderer/index.html')).href
execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle])
const profile = mkdtempSync(join(realpathSync(tmpdir()), 'wirestoat-packaged-'))
const env = { ...process.env, WIRESTOAT_USER_DATA: profile }
for (const key of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'WIRESTOAT_START_URL']) delete env[key]

async function launch(test) {
  const child = spawn(binary, ['--remote-debugging-pipe'], { env, cwd: profile, stdio: ['ignore', 'inherit', 'inherit', 'pipe', 'pipe'] })
  const exited = once(child, 'exit')
  const pending = new Map()
  let sequence = 0, buffer = ''
  child.stdio[4].setEncoding('utf8').on('data', chunk => {
    const frames = (buffer + chunk).split('\0')
    buffer = frames.pop()
    for (const frame of frames) {
      const message = JSON.parse(frame)
      pending.get(message.id)?.(message)
    }
  })
  function send(method, params = {}, sessionId) {
    const id = ++sequence
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(Error('No response to ' + method)), 10000)
      pending.set(id, message => {
        clearTimeout(timeout)
        pending.delete(id)
        if (message.error) reject(Error(message.error.message))
        else resolve(message.result)
      })
      child.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0')
    })
  }
  try {
    let target
    for (let i = 0; i < 150 && !target; i++) {
      target = (await send('Target.getTargets')).targetInfos.find(t => t.url === shell)
      if (!target) await delay(100)
    }
    assert.ok(target, 'Packaged interface did not load from app.asar')
    const { sessionId } = await send('Target.attachToTarget', { targetId: target.targetId, flatten: true })
    async function evaluate(expression) {
      const reply = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId)
      if (reply.exceptionDetails) throw Error(reply.exceptionDetails.exception?.description || reply.exceptionDetails.text)
      return reply.result.value
    }
    async function wait(condition) {
      for (let i = 0; i < 150; i++) {
        if (await evaluate('Boolean(' + condition + ')')) return
        await delay(50)
      }
      throw Error('Timed out waiting for ' + condition)
    }
    await wait("document.querySelector('.tab.active')")
    assert.ok(existsSync(join(profile, 'wirestoat.db')), 'Temporary profile was not initialized')
    console.log('PASS loaded packaged app.asar')
    await test({ evaluate, wait, pid: child.pid })
    await evaluate('setTimeout(() => window.close(), 0)')
    const timer = setTimeout(() => child.kill('SIGKILL'), 12000)
    const [code, signal] = await exited
    clearTimeout(timer)
    assert.equal(code, 0, 'Unexpected exit ' + (signal || code))
  } finally {
    if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL')
    await exited
  }
}

const notes = "[...document.querySelectorAll('.sb-item')].find(b => b.querySelector('.label').textContent === 'Notes').click()"
const edit = value => `(() => {
  const field = document.querySelector('.note-text')
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(field, ${JSON.stringify(value)})
  field.dispatchEvent(new Event('input', { bubbles: true }))
})()`

function sample(pid) {
  const rows = execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,rss='], { encoding: 'utf8' })
    .trim().split('\n').map(row => row.trim().split(/\s+/).map(Number))
  const family = new Set([pid])
  for (const parent of family) {
    for (const [id, ppid] of rows) if (ppid === parent) family.add(id)
  }
  const rss = rows.reduce((sum, [id, , size]) => family.has(id) ? sum + size : sum, 0)
  return { processes: family.size, rssMiB: Math.round(rss / 1024) }
}

async function exercise({ evaluate, wait, pid }) {
  await evaluate(notes)
  await wait("document.querySelector('[aria-label=\"New note\"]')")
  await evaluate("document.querySelector('[aria-label=\"New note\"]').click()")
  await wait("document.querySelector('.note-text')")
  const original = await evaluate("document.querySelector('.ps-name').textContent")
  async function choose(name) {
    await evaluate("document.querySelector('.project-switcher').click()")
    await wait("document.querySelector('.menu .item')")
    await evaluate(`[...document.querySelectorAll('.menu .item')].find(item => item.firstChild.textContent.trim() === ${JSON.stringify(name)}).click()`)
  }
  await choose('New Project…')
  await wait("document.querySelector('.dialog [type=submit]')")
  await evaluate("document.querySelector('.dialog [type=submit]').click()")
  await wait(`document.querySelector('.ps-name').textContent !== ${JSON.stringify(original)}`)
  const other = await evaluate("document.querySelector('.ps-name').textContent")
  await choose(original)
  await wait("document.querySelector('.note-text')")
  const start = performance.now()
  let cycles = 0, switches = 0, next = 0, longest = 0
  const elapsed = () => (performance.now() - start) / 1000
  do {
    const began = performance.now()
    const value = 'Packaged ' + ++cycles + ' · ' + '✎'.repeat(2048)
    await evaluate(edit(value))
    if (cycles % 5 === 0) {
      await choose(other)
      await wait(`document.querySelector('.ps-name').textContent === ${JSON.stringify(other)}`)
      assert.equal(await evaluate("document.querySelectorAll('.nl-item').length"), 0)
      await choose(original)
      await wait("document.querySelector('.note-text')")
      switches += 2
    } else {
      const url = 'data:text/plain,offline-' + cycles
      const id = await evaluate(`window.wirestoat.tab.create({url:${JSON.stringify(url)}})`)
      if (cycles % 2) {
        await wait(`document.querySelector('.tab.active')?.title.includes('${url}') && document.querySelector('[aria-label=Reload]:enabled')`)
        await evaluate("document.querySelector('.tab.active .close').click()")
      } else await evaluate(`window.wirestoat.tab.close(${JSON.stringify(id)})`)
      await wait("document.querySelectorAll('.tab').length === 1")
    }
    await wait("document.querySelector('.local-storage')?.textContent === 'Stored locally'")
    assert.equal(await evaluate("document.querySelector('.note-text').value"), value)
    assert.equal(await evaluate("window.wirestoat.notes.list().then(rows => rows[0].body)"), value)
    assert.equal(await evaluate("document.querySelectorAll('[role=alert]').length"), 0)
    longest = Math.max(longest, Math.round(performance.now() - began))
    if (elapsed() >= next || elapsed() >= seconds) {
      console.log(JSON.stringify({ seconds: Math.round(elapsed()), cycles, switches, longestMs: longest, ...sample(pid) }))
      next += 60
    }
    if (elapsed() >= seconds) break
    await delay(Math.max(0, 1500 - (performance.now() - began)))
  } while (true)
  // Regress shutdown while the secondary browser window owns a live page.
  await evaluate("window.wirestoat.tab.create({url:'data:text/plain,detached-page'})")
  await wait("document.querySelector('.tab.active')?.title.includes('detached-page') && document.querySelector('[aria-label=Reload]:enabled')")
  await evaluate(`document.querySelector('[aria-label="Detach browser"]').click()`)
  await wait("document.querySelector('.page-detached')")
  await evaluate(edit('saved on close'))
}

async function main() {
  await launch(exercise)
  const rows = execFileSync('/usr/bin/sqlite3', ['-bail', join(profile, 'wirestoat.db'),
    "PRAGMA integrity_check; SELECT body FROM notes;"], { encoding: 'utf8' })
  assert.equal(rows.trim(), 'ok\nsaved on close')
  await launch(async ({ evaluate, wait }) => {
    await evaluate(notes)
    await wait("document.querySelector('.note-text')?.value === 'saved on close'")
  })
  console.log('PASS packaged shutdown, SQLite integrity and cold relaunch')
}
main().catch(error => {
  console.error(error)
  process.exitCode = 1
}).finally(() => rmSync(profile, { recursive: true, force: true }))
