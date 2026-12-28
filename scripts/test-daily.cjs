// Run with Node after building. Uses a temporary profile and local, offline pages.
const electron = require('electron')
const { mkdtempSync, realpathSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { execFileSync, spawnSync } = require('node:child_process')
const { once } = require('node:events')
const assert = require('node:assert/strict')

const duration = Number(process.env.WIRESTOAT_SOAK_SECONDS ?? (process.argv.includes('--soak') ? 1800 : 0)) * 1000
assert.ok(Number.isFinite(duration) && duration >= 0)

// On macOS, launch services can reject sandbox extensions for aliased paths
// (for example /var/... instead of /private/var/...). Resolve before spawning.
const nativePath = path => process.platform === 'darwin' ? realpathSync.native(path) : path
const profilePrefix = join(nativePath(tmpdir()), 'wirestoat-daily-')
if (!process.versions.electron) {
  const profile = mkdtempSync(profilePrefix)
  try {
    const env = { ...process.env, WIRESTOAT_USER_DATA: profile, WIRESTOAT_SOAK_SECONDS: String(duration / 1000) }
    delete env.ELECTRON_RUN_AS_NODE
    const child = spawnSync(nativePath(electron), [nativePath(__filename)], { env, stdio: 'inherit', timeout: duration + 90000 })
    if (child.error) throw child.error
    process.exitCode = child.status ?? 1
    if (child.status === 0) verifyClosedProfile(profile)
  } finally {
    rmSync(profile, { recursive: true, force: true })
  }
  return
}

// Check after the Electron process exits so early quits cannot pass silently.
function verifyClosedProfile(profile) {
  if (process.platform === 'darwin') {
    // macOS ships a stable SQLite CLI. Verify the file independently of Electron.
    const rows = execFileSync('/usr/bin/sqlite3', ['-bail', join(profile, 'wirestoat.db'), `
      PRAGMA integrity_check;
      SELECT count(*), sum(body='last edit'), sum(body='save before exporting') FROM notes;
    `], { encoding: 'utf8' })
    assert.equal(rows.trim(), 'ok\n2|1|1')
    console.log('PASS immediate close saved to SQLite')
    return
  }
  const { DatabaseSync } = require('node:sqlite')
  const db = new DatabaseSync(join(profile, 'wirestoat.db'), { readOnly: true })
  const row = db.prepare('SELECT body FROM notes WHERE body = ?').get('last edit')
  assert.ok(db.prepare('SELECT 1 FROM notes WHERE body = ?').get('save before exporting'))
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
  assert.equal(db.prepare('SELECT count(*) AS n FROM notes').get().n, 2)
  db.close()
  assert.equal(row?.body, 'last edit')
  console.log('PASS immediate close saved to SQLite')
}

const { app, dialog } = electron
const profile = process.env.WIRESTOAT_USER_DATA
assert.ok(profile && profile.startsWith(profilePrefix))
delete process.env.ELECTRON_RENDERER_URL
delete process.env.WIRESTOAT_START_URL
let recovered = false
dialog.showMessageBox = async (_window, options) => {
  assert.equal(options.buttons[0], 'Reopen interface')
  recovered = true
  // Model a user accepting the prompt after the failed renderer has exited.
  await new Promise(resolve => setTimeout(resolve, 250))
  return { response: 0 }
}

const fail = error => {
  console.error(error)
  app.exit(1)
}
process.once('uncaughtException', fail)
setTimeout(() => fail(new Error('Desktop checks timed out')), duration + 60000)
app.once('browser-window-created', (_, win) => run(win).catch(fail))

require('../out/main/index.js')

async function run(win) {
  const wc = win.webContents
  const evaluate = source => wc.executeJavaScript(source)
  const waitFor = async condition => {
    for (let i = 0; i < 200; i++) {
      if (await evaluate('Boolean(' + condition + ')')) return
      await new Promise(resolve => setTimeout(resolve, 30))
    }
    throw new Error('Timed out waiting for ' + condition)
  }
  await once(wc, 'did-finish-load')
  await waitFor("document.querySelector('.dash-view') && document.querySelector('.browser-hidden')")
  // Verify sidebar collapse rail and workbench-first Proxy views (Intercept, Match & Replace).
  await evaluate("document.querySelector('[aria-label=\"Collapse sidebar\"]').click()")
  await waitFor("document.querySelector('.app.sidebar-collapsed')")
  await evaluate("document.querySelector('[aria-label=\"Expand sidebar\"]').click()")
  await waitFor("!document.querySelector('.app.sidebar-collapsed')")
  await evaluate("[...document.querySelectorAll('.sb-item')].find(b => b.querySelector('.label')?.textContent === 'Intercept').click()")
  await waitFor("document.querySelector('.intercept-view')")
  await evaluate("[...document.querySelectorAll('.sb-item')].find(b => b.querySelector('.label')?.textContent === 'Match & Replace').click()")
  await waitFor("document.querySelector('.rules-view')")
  await evaluate("[...document.querySelectorAll('.sb-item')].find(b => b.querySelector('.label')?.textContent === 'Dashboard').click()")
  await waitFor("document.querySelector('.dash-view')")
  // Summon the Embedded Browser feature pane before exercising browser tabs and navigation.
  await evaluate("document.querySelector('.tb-toggle').click()")
  await waitFor("!document.querySelector('.browser-hidden') && document.querySelector('.tab.active')")
  console.log('PASS workbench-first dashboard, sidebar rail, Intercept, Match & Replace and browser toggle')
  win.setSize(960, 600)
  // Verify the first navigation of a previously blank tab still works.
  const page = 'data:text/plain,Wirestoat-local-page'
  const id = await evaluate('window.wirestoat.tab.create({})')
  await evaluate(`window.wirestoat.tab.navigate(${JSON.stringify(id)}, ${JSON.stringify(page)})`)
  const committed = () => electron.webContents.getAllWebContents().find(item => item.getURL() === page)
  for (let n = 0; n < 200 && !committed(); n++) await new Promise(resolve => setTimeout(resolve, 30))
  assert.ok(committed(), 'The blank tab did not navigate')
  assert.equal(await committed().executeJavaScript('document.body.innerText'), 'Wirestoat-local-page')
  await checkDesktop({ wc, evaluate, waitFor, page, id, committed })
  await evaluate(`window.wirestoat.tab.close(${JSON.stringify(id)})`)
  console.log('PASS first navigation from a blank tab')
  await evaluate(`(async () => {
    for (let i = 1; i < 20; i++) await window.wirestoat.tab.create({})
  })()`)
  const visible = `(() => {
    const active = document.querySelector('.tab.active')?.getBoundingClientRect()
    const strip = document.querySelector('.tabstrip .tabs').getBoundingClientRect()
    return active && active.width > 0 && active.left >= strip.left - 1 && active.right <= strip.right + 1
  })()`
  await waitFor("document.querySelectorAll('.tab').length === 20 && " + visible)
  for (const [key, position] of [['Home', 1], ['End', 20], ['ArrowLeft', 19], ['ArrowRight', 20]]) {
    await evaluate(`document.querySelector('.tab.active [role=tab]').dispatchEvent(new KeyboardEvent('keydown', {key:'${key}', bubbles:true}))`)
    await waitFor(`document.querySelector('.tab.active:nth-child(${position})') && ${visible}`)
  }
  await evaluate("document.querySelector('.tab.active .close').click()")
  await waitFor("document.querySelectorAll('.tab').length === 19 && " + visible)
  console.log('PASS overflow, keyboard navigation and close')
  const notes = "[...document.querySelectorAll('.sb-item')].find(b => b.querySelector('.label').textContent === 'Notes').click()"
  await evaluate(notes)
  await waitFor("document.querySelector('[aria-label=\"New note\"]')")
  await evaluate(`window.oldDate = Date.prototype.toLocaleDateString
    Date.prototype.toLocaleDateString = () => { throw new Error('Intentional render failure') }
    document.querySelector('[aria-label="New note"]').click()`)
  await waitFor("document.querySelector('.tool-pane [role=alert] button')")
  await evaluate(`Date.prototype.toLocaleDateString = window.oldDate
    document.querySelector('.tool-pane [role=alert] button').click()`)
  await waitFor("document.querySelector('.note-text')")
  console.log('PASS workspace reset')
  await evaluate(`Element.prototype.scrollIntoView = () => { throw new Error('Intentional shell failure') }
    window.wirestoat.tab.create({})`)
  await waitFor("document.querySelector('#root > [role=alert] button')")
  const reset = once(wc, 'did-finish-load')
  await evaluate("document.querySelector('#root > [role=alert] button').click()")
  await reset
  await waitFor("document.querySelector('.tab.active')")
  console.log('PASS shell reset')
  const reloaded = once(wc, 'did-finish-load')
  wc.forcefullyCrashRenderer()
  await reloaded
  assert.ok(recovered)
  await waitFor("document.querySelector('.sb-item')")
  await evaluate(notes)
  await waitFor("document.querySelector('.note-text')")
  console.log('PASS renderer recovery')
  const edit = value => evaluate(`(() => {
    const field = document.querySelector('.note-text')
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(field, ${JSON.stringify(value)})
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })()`)
  const original = await evaluate("document.querySelector('.ps-name').textContent")
  const choose = async name => {
    await evaluate("document.querySelector('.project-switcher').click()")
    await waitFor("document.querySelector('.menu .item')")
    await evaluate(`[...document.querySelectorAll('.menu .item')].find(item => item.firstChild.textContent.trim() === ${JSON.stringify(name)}).click()`)
  }
  // A search that matches nothing must not hide a newly created note.
  const clickNote = label => evaluate(`document.querySelector('[aria-label="${label}"]').click()`)
  await edit('original note')
  await waitFor("document.querySelector('.local-storage')?.textContent === 'Stored locally'")
  const filterNotes = () => evaluate(`(() => {
    const field = document.querySelector('.notes-list input')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, 'no matches')
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })()`)
  await filterNotes()
  await waitFor("!document.querySelector('.nl-item')")
  await clickNote('New note')
  await waitFor("document.querySelector('.note-text')?.value === ''")
  assert.equal(await evaluate("document.querySelectorAll('.nl-item').length"), 2, 'New note hidden by stale filter')
  await evaluate("document.querySelector('.nl-item:last-child').click()")
  await waitFor("document.querySelector('.note-text')?.value === 'original note'")
  await edit('edited older note')
  await waitFor("document.querySelector('.local-storage')?.textContent === 'Stored locally'")
  assert.ok(await evaluate("!!document.querySelector('.nl-item:first-child.on')"), 'Saved note should move to the top')
  await evaluate("document.querySelector('.nl-item:last-child').click()")
  await clickNote('Delete note')
  await clickNote('Cancel deletion')
  assert.equal(await evaluate("document.querySelectorAll('.nl-item').length"), 2)
  await clickNote('Delete note')
  await clickNote('Confirm deletion')
  await waitFor("document.querySelectorAll('.nl-item').length === 1 && document.querySelector('.note-text')?.value === 'edited older note'")
  console.log('PASS filtered note creation, save order, cancel and confirm deletion')
  await filterNotes()
  await edit('before switch')
  await choose('New Project…')
  await waitFor("document.querySelector('.dialog [type=submit]')")
  await evaluate("document.querySelector('.dialog [type=submit]').click()")
  await waitFor(`document.querySelector('.ps-name').textContent !== ${JSON.stringify(original)}`)
  assert.equal(await evaluate("document.querySelector('.notes-list input').value"), '', 'Search leaked across projects')
  await choose(original)
  await waitFor("document.querySelector('.note-text')?.value === 'before switch'")
  console.log('PASS immediate project change and reopen')
  if (duration) await soak({ win, evaluate, waitFor, edit, choose, original, notes })
  await checkTransfer({ evaluate, waitFor, edit })
  if (duration) {
    await evaluate("window.wirestoat.tab.create({ url: 'data:text/plain,closing-window' })")
    await waitFor("document.querySelector('.tab.active')?.title.includes('closing-window') && document.querySelector('[aria-label=Reload]:enabled')")
    await evaluate("document.querySelector('[aria-label=\"Detach browser\"]').click()")
    await waitFor("document.querySelector('.page-detached')")
  }
  await edit('last edit')
  if (duration) win.close()
  else app.quit()
}

async function soak({ win, evaluate, waitFor, edit, choose, original, notes }) {
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
  const start = performance.now()
  const elapsed = () => performance.now() - start
  let cycles = 0
  let switches = 0
  let blankCloses = 0
  let navigatingCloses = 0
  let earlyCloses = 0
  let longest = 0
  let nextSample = 0
  let lastSample = 0
  const initialCount = electron.webContents.getAllWebContents().length
  win.on('unresponsive', () => fail(new Error('Window stopped responding')))
  win.webContents.on('render-process-gone', () => fail(new Error('Unexpected renderer exit')))
  const sample = async () => {
    lastSample = elapsed()
    const metrics = app.getAppMetrics()
    const roundMiB = kb => Math.round(kb / 1024)
    const totalMiB = roundMiB(metrics.reduce((sum, item) => sum + item.memory.workingSetSize, 0))
    const heapMiB = await evaluate('Math.round(performance.memory.usedJSHeapSize / 1048576)')
    const views = electron.webContents.getAllWebContents().length
    console.log(JSON.stringify({ seconds: Math.round(elapsed()/1000), cycles, switches, blankCloses, navigatingCloses, earlyCloses, views,
      processes: metrics.length, totalMiB, heapMiB, longestMs: Math.round(longest) }))
    assert.equal(views, initialCount, 'WebContents count changed at rest')
  }
  const other = await evaluate(`window.wirestoat.app.snapshot().then(s => s.projects.find(p => p.id !== s.project.id).name)`)
  while (elapsed() < duration) {
    const started = elapsed()
    const value = 'cycle ' + ++cycles + ' – ' + '✎'.repeat(2048)
    await edit(value)
    if (cycles % 5 === 0) {
      await choose(other)
      await waitFor(`document.querySelector('.ps-name').textContent === ${JSON.stringify(other)}`)
      await choose(original)
      await waitFor(`document.querySelector('.ps-name').textContent === ${JSON.stringify(original)} && document.querySelector('.note-text')`)
      switches += 2
    } else {
      // Close on the creation acknowledgement, before any paint or load barrier.
      const url = cycles % 2 === 0 ? 'data:text/plain,closing' : undefined
      // Observe native destruction independently, without blocking the close.
      let loaded = false
      app.once('web-contents-created', (_, page) => {
        page.on('did-finish-load', () => {
          if (url && page.getURL() === url) loaded = true
        })
        page.once('destroyed', () => {
          if (!url) blankCloses++
          else {
            navigatingCloses++
            if (!loaded) earlyCloses++
          }
        })
      })
      await evaluate(`window.wirestoat.tab.create(${JSON.stringify({ url })}).then(id => window.wirestoat.tab.close(id))`)
      await waitFor("document.querySelectorAll('.tab').length === 1")
    }
    await waitFor("document.querySelector('.local-storage')?.textContent === 'Stored locally'")
    assert.equal(await evaluate('window.wirestoat.notes.list().then(records => records[0].body)'), value)
    if (cycles % 30 === 0) {
      const loaded = once(win.webContents, 'did-finish-load')
      win.webContents.reload()
      await loaded
      await waitFor("document.querySelector('.sb-item')")
      await evaluate(notes)
    }
    await waitFor("document.querySelector('.note-text')")
    assert.equal(await evaluate("document.querySelector('.note-text').value"), value)
    longest = Math.max(longest, elapsed() - started)
    assert.ok(longest < 15000, 'Cycle exceeded 15 seconds')
    await delay(Math.max(0, 3000 - (elapsed() - started)))
    if (elapsed() >= nextSample) {
      await sample()
      nextSample += 60000
    }
  }
  if (elapsed() - lastSample > 1000) await sample()
  assert.equal(blankCloses + navigatingCloses + switches / 2, cycles)
  if (navigatingCloses) assert.ok(earlyCloses > 0, 'Expected closes during first navigation')
  console.log('PASS sustained desktop session')
}

async function checkTransfer({ evaluate, waitFor, edit }) {
  const file = join(profile, 'round-trip.wirestoat.json')
  dialog.showSaveDialog = async () => ({ canceled: false, filePath: file })
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
  const click = text => evaluate(`[...document.querySelectorAll('.set-body button')].find(b => b.textContent.trim() === ${JSON.stringify(text)}).click()`)
  const before = await evaluate('window.wirestoat.app.snapshot().then(s => s.project.id)')
  await edit('save before exporting')
  await evaluate("document.querySelector('.statusbar [title^=Project]').click()")
  await waitFor("document.querySelector('.set-danger')")
  await click('Export…')
  await waitFor("document.querySelector('.toast.success > span')?.textContent.startsWith('Exported to ')")
  const exported = JSON.parse(require('node:fs').readFileSync(file, 'utf8'))
  assert.equal(exported.notes[0].body, 'save before exporting')
  await click('Import…')
  await waitFor("document.querySelector('.ps-name').textContent.endsWith('(imported)')")
  const imported = await evaluate('window.wirestoat.app.snapshot().then(s => ({project:s.project.id, note:s.notes[0]}))')
  assert.notEqual(imported.project, before)
  assert.notEqual(imported.note.id, exported.notes[0].id)
  assert.equal(imported.note.body, exported.notes[0].body)
  await evaluate("document.querySelector('[aria-label=\"Close settings\"]').click()")
  await waitFor("document.querySelector('.note-text')?.value === 'save before exporting'")
  console.log('PASS export and import through Settings')
}

async function checkDesktop({ wc, evaluate, waitFor, page, id, committed }) {
  const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`)
  const label = name => click(`[aria-label="${name}"]`)
  const input = (selector, value) => evaluate(`(() => {
    const field = document.querySelector(${JSON.stringify(selector)})
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, ${JSON.stringify(value)})
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })()`)
  const reload = async () => {
    const ready = once(wc, 'did-finish-load')
    wc.reload()
    await ready
    await waitFor("document.querySelector('.tab.active')")
  }

  await waitFor("document.querySelector('.tab.active').title.includes('Wirestoat-local-page')")
  await evaluate("document.querySelector('.address input').blur()")
  await waitFor(`document.querySelector('.address input').value === '${page}'`)
  const second = 'data:text/plain,Second-page'
  await input('.address input', second)
  await evaluate("document.querySelector('.address').requestSubmit()")
  await waitFor("document.querySelector('[aria-label=Back]:enabled') && document.querySelector('.tab.active').title.includes('Second-page')")
  await label('Back')
  await waitFor(`document.querySelector('.address input').value === '${page}' && document.querySelector('[aria-label=Forward]:enabled')`)
  await label('Forward')
  await waitFor(`document.querySelector('.address input').value === '${second}'`)
  await label('Back')
  await waitFor(`document.querySelector('.address input').value === '${page}'`)
  const originalPage = committed()
  const loaded = once(originalPage, 'did-finish-load')
  await waitFor("document.querySelector('[aria-label=Reload]:enabled')")
  await label('Reload')
  await loaded
  console.log('PASS address submission, back, forward and reload')

  await click('[title="Search and run any command"]')
  await waitFor("document.querySelector('.pal-input input')")
  await input('.pal-input input', 'Appearance')
  await waitFor("document.querySelector('.pal-item.on')?.textContent.includes('Appearance')")
  await click('.pal-item.on')
  await waitFor("document.querySelector('[aria-label=Theme]')")
  await click('[aria-label=Theme] button:has(.theme-preview.light)')
  await click('[aria-label="Interface density"] button:last-child')
  await label('Close settings')
  for (const dock of ['left', 'right', 'top']) {
    await label(dock === 'top' ? 'Browser on top' : 'Browser on the ' + dock)
    await waitFor(`document.querySelector('.workspace.dock-${dock}')`)
  }
  await click('.tb-toggle')
  await waitFor("document.querySelector('.browser-hidden')")
  await click('.tb-toggle')
  await waitFor("!document.querySelector('.browser-hidden')")
  await reload()
  assert.equal(await evaluate('document.documentElement.dataset.theme'), 'light')
  assert.equal(await evaluate('document.documentElement.dataset.density'), 'comfortable')
  console.log('PASS command palette, appearance persistence, docking and visibility')

  await click('.statusbar [title^="Project"]')
  await waitFor("document.querySelector('.set-danger button')")
  assert.ok(await evaluate("document.querySelector('.set-danger button').disabled"), 'Last project must be protected')
  await input('.set-add input', '  Desktop QA  ')
  await click('.set-add [type=submit]')
  await waitFor("document.querySelector('.ps-name').textContent === 'Desktop QA'")
  await label('Close settings')
  await reload()
  assert.equal(await evaluate("document.querySelector('.ps-name').textContent"), 'Desktop QA')
  console.log('PASS project rename persistence and last project protection')

  await evaluate("[...document.querySelectorAll('.sb-item')].find(b => b.querySelector('.label').textContent === 'Decoder').click()")
  await waitFor("document.querySelector('.dec-input textarea')")
  await evaluate(`(() => {
    const field = document.querySelector('.dec-input textarea')
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(field, 'SGVsbG8=')
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })()`)
  await waitFor("document.querySelector('.dec-final pre')?.textContent === 'Hello'")
  await evaluate(`(() => {
    const select = document.querySelector('.dec-steps-bar select')
    select.value = 'base64Encode'
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })()`)
  await waitFor("document.querySelector('.dec-final pre')?.textContent === 'SGVsbG8='")
  await click('.dec-input .pane-title > button')
  await waitFor("document.querySelector('.dec-input textarea').value === '' && !document.querySelector('.dec-final')")
  console.log('PASS Base64 text round trip and clear')

  await originalPage.executeJavaScript("document.body.dataset.marker = 'live'")
  await label('Detach browser')
  await waitFor("document.querySelector('.page-detached')")
  await reload()
  assert.ok(await evaluate("!!document.querySelector('.page-detached')"), 'Detached window lost after interface reload')
  await label('Re-dock browser')
  await waitFor("!document.querySelector('.page-detached')")
  assert.equal(await originalPage.executeJavaScript('document.body.dataset.marker'), 'live')
  console.log('PASS detached window recovery and page state')

  await evaluate("document.querySelector('.address input').focus()")
  await input('.address input', 'unfinished')
  const blank = await evaluate('window.wirestoat.tab.create({})')
  await waitFor("document.querySelector('.tab.active').title.includes('about:blank')")
  assert.equal(await evaluate("document.querySelector('.address input').value"), '', 'New tab inherited old address')
  await evaluate(`window.wirestoat.tab.close(${JSON.stringify(blank)})`)
  await waitFor(`document.querySelector('.address input').value === '${page}'`)
  assert.equal(await evaluate("window.wirestoat.app.snapshot().then(s => s.activeTabId)"), id)
  console.log('PASS address reset on tab changes')
}
