// Run against the built desktop app with an isolated, empty profile.
const { app, nativeTheme } = require('electron')
const assert = require('node:assert/strict')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { once } = require('node:events')
const { setTimeout: delay } = require('node:timers/promises')

if (!process.versions.electron) {
  const { spawnSync } = require('node:child_process')
  const profile = mkdtempSync(join(tmpdir(), 'wirestoat-ux-'))
  try {
    const env = { ...process.env, WIRESTOAT_USER_DATA: profile }
    delete env.ELECTRON_RUN_AS_NODE
    delete env.ELECTRON_RENDERER_URL
    delete env.WIRESTOAT_START_URL
    const child = spawnSync(require('electron'), [__filename, profile, ...process.argv.slice(2)], { env, stdio: 'inherit', timeout: 50000 })
    if (child.error) throw child.error
    process.exitCode = child.status ?? 1
  } finally {
    rmSync(profile, { recursive: true, force: true })
  }
  return
}
assert.ok(process.env.WIRESTOAT_USER_DATA && process.env.WIRESTOAT_USER_DATA === process.argv[2])
const timeout = setTimeout(() => { console.error('UI check timed out'); app.exit(1) }, 45000)
app.once('browser-window-created', (_, win) => {
  check(win).then(() => {
    clearTimeout(timeout)
    app.quit()
  }).catch(error => { console.error(error); app.exit(1) })
})
require('../out/main/index.js')

async function check(win) {
  const wc = win.webContents
  const run = expression => wc.executeJavaScript(`((q, active) => ${expression})(s => document.querySelector(s), document.activeElement)`)
  const wait = async expression => {
    for (let i = 0; i < 100; i++) {
      if (await run(expression)) return
      await delay(50)
    }
    throw new Error('Timed out waiting for ' + expression + ' | active: ' + await run('active.outerHTML.slice(0,120)'))
  }
  const click = async selector => {
    await wait(`!!q(${JSON.stringify(selector)})`)
    await run(`{ const el=q(${JSON.stringify(selector)}); el.focus(); el.click() }`)
    await delay(60)
  }
  const key = async (keyCode, modifiers = []) => {
    wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers })
    if (keyCode === 'Enter') wc.sendInputEvent({ type: 'char', keyCode: '\r', modifiers })
    wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers })
    await delay(80)
  }
  const search = '.tb-search'
  const appearance = async () => {
    await click(search)
    await wait("active.matches('.pal-input input')")
    await wc.insertText('Appearance')
    await wait("q('.pal-item.on')?.textContent.includes('Appearance')")
    await key('Enter')
    await wait("active.matches('.set-nav-item.on') && !!q('.theme-options')")
  }
  await once(wc, 'did-finish-load')
  win.focus()
  wc.focus()
  await wait("!!q('.project-switcher')")
  if (process.argv.includes('--performance')) {
    return require('./test-renderer-performance.cjs')({ wc, run, wait, click, key })
  }
  await click('.project-switcher')
  await wait("active.matches('[role=menuitem]')")
  await key('End')
  await wait("active.matches('.menu button:last-child')")
  await key('Down')
  await wait("active === q('.menu button')")
  await key('Escape')
  await wait("active.matches('.project-switcher')")
  console.log('PASS project menu navigation and focus restoration')

  await appearance()
  await click('.theme-option:has(.system)')
  for (const mode of ['light', 'dark']) {
    nativeTheme.themeSource = mode
    await wait(`document.documentElement.dataset.theme === '${mode}'`)
  }
  await click('.theme-option:has(.light)')
  await click('.density-option:has(.comfortable)')
  await key('Tab')
  await wait("active === q('.set-nav-item')")
  await key('Tab', ['shift'])
  await wait("active.matches('.density-option[aria-pressed=true]')")
  await key('Escape')
  await wait("active.matches('.tb-search') && !q('.main').inert")
  console.log('PASS palette, system theme, keyboard boundary and Escape')

  const loaded = once(wc, 'did-finish-load')
  wc.reload()
  await loaded
  await wait("!!q('.project-switcher')")
  assert.deepEqual(await run('[document.documentElement.dataset.theme,document.documentElement.dataset.density]'), ['light','comfortable'])
  console.log('PASS light theme and comfortable density after reload')
  win.setSize(960,600)
  await delay(350)
  await appearance()
  await delay(250)
  if (process.env.UX_PREVIEW) {
    const bounds = await run(`{ const {x,y,width,height}=q('.dialog').getBoundingClientRect();return {x,y,width,height} }`)
    require('node:fs').writeFileSync(process.env.UX_PREVIEW, (await wc.capturePage(bounds)).toPNG())
  }
  for (const selector of ['.set-body', '.set-nav', '.theme-options', '.density-options', '.statusbar', '.topbar']) {
    const [width, content] = await run(`[q('${selector}').clientWidth,q('${selector}').scrollWidth]`)
    assert.ok(content <= width + 1, `${selector} needs ${content}px but has ${width}px`)
  }
  assert.ok(await run("q('.set-nav').scrollHeight <= q('.set-nav').clientHeight"), 'Settings navigation should fit at 960x600')
  await click('[aria-label="Close settings"]')
  await wait("active.matches('.tb-search')")
  console.log('PASS minimum window layout and close button focus')

  await click('.project-switcher')
  await key('End')
  await key('Up')
  await wait("active.textContent.includes('New Project')")
  await key('Enter')
  await wait("active.matches('#prompt-value')")
  await wc.insertText('Layout sample')
  await key('Enter')
  await wait("q('.ps-name')?.textContent === 'Layout sample' && !!q('.toast.success')")
  await wait("!q('.toast.success')")
  await click('.statusbar .st-item')
  await click('.set-danger button:enabled')
  await wait("active.textContent === 'Cancel' && !!q('.actions .danger')")
  await key('Tab', ['shift'])
  await wait("active.matches('.actions .danger')")
  await key('Tab')
  await wait("active.textContent === 'Cancel'")
  await key('Escape')
  await wait("!q('.dialog') && q('.ps-name').textContent === 'Layout sample'")
  console.log('PASS new project prompt, success notification and cancellation of deletion')

  const longName = 'DesignWorkspace'.repeat(10)
  await click('.statusbar .st-project')
  await click('#project-name')
  await run('active.select()')
  await wc.insertText(longName)
  await key('Enter')
  await wait(`q('.ps-name').textContent === '${longName}' && !!q('.settings .toast.success')`)
  assert.ok(await run("q('.set-danger').getBoundingClientRect().bottom <= q('.settings .toast').getBoundingClientRect().top"))
  await key('Escape')
  for (const selector of ['.dash-scroll', '.dash-hero', '.statusbar']) {
    assert.ok(await run(`q('${selector}').scrollWidth <= q('${selector}').clientWidth + 1`), selector + ' overflow')
  }
  await click('.project-switcher')
  assert.ok(await run("q('.menu .hint').offsetHeight < 25"))
  await key('Escape')
  console.log('PASS long project name, status bar and menu layout')

  await click('[title="Linked investigation notes"]')
  await click('.notes-empty .btn')
  await wait("active.matches('.note-title') && active.selectionEnd === active.value.length")
  await wc.insertText('Design review')
  await wait("q('.nl-title').textContent === 'Design review'")
  await click('.nl-head input')
  await wc.insertText('unmatched')
  await click('.notes-no-match button')
  await wait("active.matches('.nl-head input') && !!q('.nl-item')")
  await click('[aria-label="Delete note"]')
  await wait("active.getAttribute('aria-label') === 'Cancel deletion'")
  await key('Escape')
  await wait("active.getAttribute('aria-label') === 'Delete note' && !!q('.nl-item')")
  await click('.nl-head input')
  await wc.insertText('Design')
  await click('[aria-label="Delete note"]')
  await click('[aria-label="Confirm deletion"]')
  await wait("!!q('.notes-empty') && q('.nl-head input').value === ''")
  console.log('PASS note creation, title selection, filter reset, cancellation and deletion')
}
