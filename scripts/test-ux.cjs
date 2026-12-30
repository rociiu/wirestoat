// Run against the built desktop app with an isolated, empty profile.
const { app, nativeTheme, dialog, Menu } = require('electron')
const assert = require('node:assert/strict')
const { mkdtempSync, rmSync, readFileSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { once } = require('node:events')
const { setTimeout: delay } = require('node:timers/promises')
const capture = process.argv.includes('--screenshots')

if (!process.versions.electron) {
  const { spawnSync } = require('node:child_process')
  const profile = mkdtempSync(join(tmpdir(), 'wirestoat-ux-'))
  try {
    const env = { ...process.env, WIRESTOAT_USER_DATA: profile }
    delete env.ELECTRON_RUN_AS_NODE
    delete env.ELECTRON_RENDERER_URL
    delete env.WIRESTOAT_START_URL
    if (capture) env.TZ = 'UTC'
    const child = spawnSync(require('electron'), [__filename, profile, ...process.argv.slice(2)], { env, stdio: 'inherit', timeout: capture ? 125000 : 50000 })
    if (child.error) throw child.error
    process.exitCode = child.status ?? 1
  } finally {
    rmSync(profile, { recursive: true, force: true })
  }
  return
}
assert.ok(process.env.WIRESTOAT_USER_DATA && process.env.WIRESTOAT_USER_DATA === process.argv[2])
app.commandLine.appendSwitch("disable-backgrounding-occluded-windows")
if (capture) app.disableHardwareAcceleration()
const timeout = setTimeout(() => { console.error('UI check timed out'); app.exit(1) }, capture ? 120000 : 45000)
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
  // Use native pointer events so Chromium applies the real focus-visible heuristics.
  const clickControl = async (selector, selected = selector, expectedCursor = 'pointer') => {
    await wait(`!!q('${selector}')`)
    const cursor = await run(`getComputedStyle(q('${selector}')).cursor`)
    assert.equal(cursor, expectedCursor, selector)
    const point = await run(`{
      const r = q('${selector}').getBoundingClientRect()
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }
    }`)
    for (const type of ['mouseDown', 'mouseUp']) wc.sendInputEvent({ type, ...point, button: 'left', clickCount: 1 })
    await delay(160)
    await wait(`!!q('${selected}')`)
    assert.ok(await run(`{
      const css = getComputedStyle(q('${selected}'))
      const theme = getComputedStyle(document.documentElement)
      const accents = ['--accent', '--accent-strong'].map(name => {
        const c = document.createElement('span')
        c.style.color = theme.getPropertyValue(name)
        document.body.append(c)
        const rgb = getComputedStyle(c).color
        c.remove()
        return rgb
      })
      return css.outlineStyle === 'none' && css.boxShadow === 'none' && !['Top', 'Right', 'Bottom', 'Left'].some(side =>
        css['border' + side + 'Style'] !== 'none' && accents.includes(css['border' + side + 'Color']))
    }`), 'Unexpected click outline or accent border on ' + selected)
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
  if (capture) {
    return require('./capture-docs.cjs')({ win, wc, run, wait, click, key, appearance })
  }
  if (process.argv.includes('--performance')) {
    return require('./test-renderer-performance.cjs')({ wc, run, wait, click, key })
  }
  await clickControl('.project-switcher', '.menu button')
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
  await clickControl('.theme-option:has(.light)', '.theme-option:has(.light)[aria-pressed=true]')
  await clickControl('.density-option:has(.comfortable)', '.density-option:has(.comfortable)[aria-pressed=true]')
  await key('Tab')
  await wait("active === q('.set-nav-item')")
  await key('Tab', ['shift'])
  await wait("active.matches('.density-option[aria-pressed=true]') && getComputedStyle(active).outlineStyle === 'solid'")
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
  await checkSettingsLayout({ win, wc, run, wait, click, key })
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
  await clickControl('.statusbar .st-project', '.settings .set-nav-item.on')
  await clickControl('#project-name', '#project-name', 'text')
  await run('active.select()')
  await wc.insertText(longName)
  await checkField(run, '#project-name', longName)
  await key('Enter')
  await wait(`q('.ps-name').textContent === '${longName}' && !!q('.settings .toast.success')`)
  assert.ok(await run("q('.set-danger').getBoundingClientRect().bottom <= q('.settings .toast').getBoundingClientRect().top"))
  await key('Escape')
  for (const selector of ['.dash-scroll', '.dash-hero', '.statusbar']) {
    assert.ok(await run(`q('${selector}').scrollWidth <= q('${selector}').clientWidth + 1`), selector + ' overflow')
  }
  await run("q('.project-switcher').dispatchEvent(new PointerEvent('pointerover', { bubbles: true }))")
  await wait("!!q('.tooltip:popover-open')")
  assert.ok(await run(`{
    const tip = q('.tooltip')
    const r = tip.getBoundingClientRect()
    return tip.textContent.includes('${longName}') && tip.scrollWidth <= tip.clientWidth + 1 &&
      tip.scrollHeight <= tip.clientHeight + 1 && r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight
  }`), 'Long project tooltips should wrap inside the window')
  await run("q('.project-switcher').dispatchEvent(new PointerEvent('pointerout', { bubbles: true }))")
  await wait("!q('.tooltip:popover-open')")
  await click('.project-switcher')
  assert.ok(await run("q('.menu .hint').offsetHeight < 25"))
  assert.ok(await run("Array.from(document.querySelectorAll('.menu-label')).every(el => el.scrollWidth <= el.clientWidth + 1)"), 'Full project names must wrap')
  await key('Escape')
  console.log('PASS long project name, status bar and menu layout')

  await click('[aria-description="Linked investigation notes"]')
  await click('.notes-empty .btn')
  await wait("active.matches('.note-title') && active.selectionEnd === active.value.length")
  const noteTitle = 'Design review '.repeat(7).trim()
  await wc.insertText(noteTitle)
  await wait(`q('.nl-title').textContent === '${noteTitle}'`)
  for (const selector of ['.nl-title', '.note-title']) {
    await wait(`q('${selector}').clientHeight > 30`)
    const metrics = await run(`{
      const el = q('${selector}')
      return [el.clientWidth, el.scrollWidth, el.clientHeight, el.scrollHeight]
    }`)
    assert.ok(metrics[1] <= metrics[0] + 1 && metrics[3] <= metrics[2] + 1,
      selector + ' should wrap the long note title: ' + metrics.join(', '))
  }
  await run('active.select()')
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

  await click('.sb-item[aria-label="User Guide"]')
  await wait("active.matches('.guide-search input') && q('.main').inert")
  assert.ok(await run("q('.guide-example pre').textContent.includes('printed tickets')"))
  if (process.env.GUIDE_PREVIEW) {
    await wait("!q('.toast')")
    await delay(200)
    require('node:fs').writeFileSync(process.env.GUIDE_PREVIEW, (await wc.capturePage()).toPNG())
  }
  await wc.insertText('no such chapter')
  await wait("!!q('.guide-empty')")
  await key('Escape')
  await wc.insertText('100 MiB')
  await wait("q('.guide-page mark')?.textContent === '100 MiB'")
  await key('Enter')
  await wait("active.matches('.guide-page')")
  await key('Escape')
  await key('Escape')
  await wait("active.matches('.sb-item[aria-label=\"User Guide\"]') && !q('.main').inert")

  const menus = Menu.getApplicationMenu().items.flatMap(m => m.submenu?.items ?? [])
  const guide = menus.find(item => item.label === 'User Guide')
  assert.equal(guide.accelerator, 'F1')
  guide.click()
  await wait("q('#guide-title')?.textContent === 'Troubleshooting'")
  await click('.guide-foot button:first-child')
  await wait("active.matches('.guide-page') && q('#guide-title').textContent === 'Keyboard shortcuts'")
  menus.find(item => item.label === 'Filter Traffic').click()
  await wait("active.matches('.guide-search input')")
  await key('Escape')
  await click(search)
  await wc.insertText('User Guide')
  await wait("q('.pal-item.on')?.textContent.includes('User Guide')")
  await key('Enter')
  await wait("active.matches('.guide-search input')")
  const count = await run("document.querySelectorAll('.guide-nav button').length")
  for (let i = 1; i <= count; i++) {
    await click('.guide-nav button:nth-of-type(' + i + ')')
    await wait("Array.from(document.querySelectorAll('.guide-shot img')).every(img => img.naturalWidth > 0)")
    assert.ok(await run("q('.guide-page').scrollWidth <= q('.guide-page').clientWidth"))
    assert.doesNotMatch(await run("q('.guide-page').textContent"), /\*\*|```|###/)
  }
  await click('.guide-nav button:nth-of-type(2)')
  await click('.guide-shot > button')
  await wait("!!q('.guide-shot dialog[open]')")
  await key('Escape')
  await wait("!q('.guide-shot dialog[open]') && !!q('.guide-download')")
  console.log('PASS guide entry points, chapter navigation, search, layout and keyboard focus')

  const file = join(process.env.WIRESTOAT_USER_DATA, 'moonrise.har')
  const download = new Promise(resolve => wc.session.once('will-download', (_, item) => {
    item.setSavePath(file)
    item.once('done', (_, state) => resolve(state))
  }))
  await click('.guide-download')
  assert.equal(await download, 'completed')
  await key('Escape')
  // Exercise nested JSON in the disposable HAR without changing the guide sample.
  const har = JSON.parse(readFileSync(file, 'utf8'))
  const request = har.log.entries[0].request
  const xml = '<?xml version="1.0"?><root xmlns:x="urn:test"><group test="a > b"><!-- <skip/> --><x:name>Moon <b>rise</b> &amp; stars</x:name><empty/><data><![CDATA[<raw>]]></data></group></root>'
  request.headers.push({ name: 'Content-Type', value: 'application/xml' })
  request.postData = { mimeType: 'application/xml', text: xml }
  request.bodySize = Buffer.byteLength(xml)
  const content = har.log.entries[0].response.content
  const nested = '{"entries":[{"name":"Dome [}]","id":9007199254740993},null,[],{}]}'
  content.text = content.text.slice(0, -1) + ',"detail":' + nested + '}'
  content.size = Buffer.byteLength(content.text)
  writeFileSync(file, JSON.stringify(har))
  const open = dialog.showOpenDialog
  try {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
    await run("Array.from(document.querySelectorAll('.sb-item')).find(b => b.textContent.includes('HTTP History')).click()")
    await click('[title="Import HTTP Archive (.har) into this project"]')
    await wait("document.querySelectorAll('.req-row').length === 2")
    assert.equal(await run("getComputedStyle(q('.req-row')).cursor"), 'pointer')
    assert.ok(await run(`Array.from(document.querySelectorAll('button:disabled, select:disabled, input:disabled'))
      .every(el => getComputedStyle(el).cursor !== 'pointer')`))
    assert.equal(await run("getComputedStyle(q('.col-grip')).cursor"), 'col-resize')
    await run(`q('.req-row[aria-description$="/draft"]').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))`)
    await click('.inspector .insp-tabs button:first-child')
    await wait("document.querySelectorAll('.xml-view .tree-fold').length === 5")
    const expandedXml = await run("q('.xml-view').textContent")
    assert.equal(expandedXml.replace(/\n */g, ''), xml)
    await click('.tree-fold[aria-label="Collapse b"]')
    assert.match(await run("q('.xml-view').textContent"), /Moon <b>…<\/b> &amp; stars/)
    await click('.tree-fold[aria-label="Collapse group"]')
    assert.match(await run("q('.xml-view').textContent"), /<group test="a > b"> 3 items <\/group>/)
    await key('Enter')
    await wait("!!q('.tree-fold[aria-label=\"Expand b\"]')")
    await click('[aria-label="Find in body"]')
    await wc.insertText('rise')
    await wait("!!q('.body-view .find-hit.active')")
    await key('Escape')
    await click('.tree-fold[aria-label="Expand b"]')
    assert.equal(await run("q('.xml-view').textContent"), expandedXml)
    await click('.body-bar .seg button:nth-child(2)')
    assert.equal(await run("q('.body-view .code').textContent"), xml)
    await click('.body-bar .seg button:first-child')
    console.log('PASS nested XML folds, mixed text, namespaces, CDATA, search and raw body')
    await click('.inspector .insp-tabs button:nth-child(2)')
    await wait("document.querySelectorAll('.tree-fold').length === 4")
    const expanded = await run("q('.json-view').textContent")
    assert.equal(expanded.replace(/\s/g, ''), content.text.replace(/\s/g, ''))
    await click('.tree-fold[aria-label="Collapse item 1 object"]')
    assert.doesNotMatch(await run("q('.json-view').textContent"), /9007199254740993/)
    await click('.tree-fold[aria-label$=" array"]')
    assert.match(await run("q('.json-view').textContent"), /4 items/)
    await key('Enter')
    await wait("!!q('.tree-fold[aria-label=\"Expand item 1 object\"]')")
    await click('[aria-label="Find in body"]')
    await wc.insertText('9007199254740993')
    await wait("!!q('.body-view .find-hit.active')")
    await key('Escape')
    await wait("!!q('.tree-fold[aria-expanded=false]')")
    await click('.tree-fold[aria-expanded=false]')
    assert.equal(await run("q('.json-view').textContent"), expanded)
    await click('.body-bar .seg button:nth-child(2)')
    assert.equal(await run("q('.body-view .code').textContent"), content.text)
    await click('.body-bar .seg button:first-child')
    console.log('PASS nested JSON folds, keyboard, search, numeric precision and raw body')
    await run("q('.req-row[aria-description$=\"/draft\"]').dispatchEvent(new MouseEvent('contextmenu', {bubbles:true}))")
    await wait("!!q('.menu button')")
    await run("Array.from(document.querySelectorAll('.menu button')).find(b => b.textContent.includes('Compare With')).click()")
    await click('.picker-item')
    await wait("q('.json-changes')?.textContent.includes('doors')")
    assert.match(await run("q('.json-changes').textContent"), /19:00.*19:30/)
  } finally {
    dialog.showOpenDialog = open
  }
  console.log('PASS offline guide sample download, HAR import and schedule comparison')
  await require('./test-dialog-layout.cjs')({ win, wc, run, wait, click, key })
  await require('./test-panel-layout.cjs')({ win, wc, run, wait, click, key, clickControl })
  await checkBodyFormats({ win, wc, run, wait, click, key, clickControl })
  await require('./test-notification-layout.cjs')({ win, wc, run, wait, click, key })
}

// A visually wrapped value must remain one editable line in the saved data.
async function checkField(run, selector, expected) {
  const layout = await run(`{
    const el = q(${JSON.stringify(selector)})
    const r = el.getBoundingClientRect()
    const overlaps = Array.from(el.parentElement.children).some(other => {
      if (other === el || !other.clientWidth) return false
      const b = other.getBoundingClientRect()
      return Math.min(b.bottom, r.bottom) > Math.max(b.top, r.top) + 1 &&
        Math.min(b.right, r.right) > Math.max(b.left, r.left) + 1
    })
    return { value: el.value, overlaps, fits: el.clientWidth > 0 && el.scrollWidth <= el.clientWidth + 1 &&
      el.scrollHeight <= el.clientHeight + 1 }
  }`)
  assert.deepEqual(layout, { value: expected, overlaps: false, fits: true }, selector)
}

async function checkSettingsLayout({ win, wc, run, wait, click, key }) {
  const sections = await run("Array.from(document.querySelectorAll('.set-nav-item'), b => b.firstElementChild.textContent)")
  for (const [width, height] of [[1440, 960], [960, 600]]) {
    win.setSize(width, height)
    await delay(200)
    for (const [index, section] of sections.entries()) {
      await click('.set-nav-item:nth-of-type(' + (index + 1) + ')')
      await wait(`q('.set-head h2').textContent === ${JSON.stringify(section)} && !q('.set-body .muted.pad')?.textContent.startsWith('Loading')`)
      if (section === 'Scope') {
        await run("q('.set-add select').focus()")
        await wc.executeJavaScript('document.activeElement.showPicker()', true)
        await wait("!!q('.settings select:open')")
        await key('Escape')
        await wait("!q('select:open') && active.matches('.set-add select')")
      }
      if (section === 'Identities') {
        await click('.id-adv-toggle button')
        await click('.set-row .btn')
      }
      if (section === 'Environment') {
        await click('.env-actions button')
        for (const [label, value] of [['Variable name', 'summer_programme_'.repeat(4)],
          ['Variable value', 'https://observatory.invalid/' + 'programme'.repeat(10)]]) {
          const field = '.env-row [aria-label="' + label + '"]'
          await click(field)
          await wc.insertText(value)
          await checkField(run, field, value)
        }
      }
      const clipped = await run(`{
        const ctx = document.createElement('canvas').getContext('2d')
        const issues = []
        for (const el of q('.settings').querySelectorAll('*')) {
          if (!(el instanceof HTMLElement) || !el.clientWidth) continue
          if (el.scrollWidth > el.clientWidth + 1) issues.push(el.className || el.tagName)
          if (el.matches('textarea.input') && el.scrollHeight > el.clientHeight + 1) issues.push(el.placeholder || el.id)
          // Chromium doesn't include placeholder text in an empty input's scrollWidth.
          if (el.matches('input:placeholder-shown')) {
            const css = getComputedStyle(el)
            ctx.font = css.font
            const available = el.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight)
            if (ctx.measureText(el.placeholder).width > available + 1) issues.push(el.placeholder)
          }
        }
        return issues
      }`)
      assert.deepEqual(clipped, [], `${section} at ${width}×${height} clips ${clipped.join(', ')}`)
    }
  }
  console.log('PASS settings sections and placeholders at large and minimum window sizes')
}

async function checkBodyFormats({ win, wc, run, wait, click, key, clickControl }) {
  await run("Array.from(document.querySelectorAll('.sb-item')).find(b => b.textContent.includes('Repeater')).click()")
  await click('.replay-view .panel-empty button')
  await wait("!!q('.rp-body .rp-left') && !!q('.rp-body > .rp-pane')")
  for (const [w, h] of [[960, 600], [1120, 680]]) {
    win.setSize(w, h)
    await delay(150)
    const layout = await run(`(() => {
      const left = q('.rp-body .rp-left').getBoundingClientRect()
      const right = q('.rp-body > .rp-pane').getBoundingClientRect()
      const line = q('.rp-left .rp-line')
      const url = q('.rp-left .rp-target [aria-label="URL"]').getBoundingClientRect()
      const controls = Array.from(q('.rp-left').querySelectorAll('.pane-title button, .rp-line button, .rp-line input, .rp-line textarea')).map(el => {
        const r = el.getBoundingClientRect()
        return { text: el.textContent?.trim() || el.getAttribute('aria-label') || '', left: r.left, right: r.right, top: r.top, bottom: r.bottom }
      })
      const overflow = controls.filter(c => c.right > left.right + 1 || (right.left >= left.right - 1 && c.right > right.left + 1))
      return { leftRight: left.right, rightLeft: right.left, lineScroll: line.scrollWidth, lineClient: line.clientWidth, urlWidth: url.width, overflow }
    })()`)
    assert.ok(layout.lineScroll <= layout.lineClient + 1, `Repeater request bar overflows at ${w}x${h}: ${layout.lineScroll} > ${layout.lineClient}`)
    assert.deepEqual(layout.overflow, [], `Repeater left pane header overlaps right pane at ${w}x${h}`)
    assert.ok(layout.urlWidth >= 120, `Repeater URL input too narrow at ${w}x${h}: ${layout.urlWidth}px`)
  }
  console.log('PASS Repeater request/response header layout without pane overlap')
  win.setSize(960, 600)
  await delay(150)
  const tab = async name => {
    await wait("!!q('.rp-editor')")
    await run(`Array.from(document.querySelectorAll('[data-find-scope="editor"] .insp-tabs button')).find(b => b.textContent.startsWith('${name}')).click()`)
  }
  const editor = '.rp-editor textarea.textarea'
  const text = () => run(`q('${editor}').value`)
  const replace = async value => {
    await click(editor)
    await run('active.select()')
    await wc.insertText(value)
    await wait(`q('${editor}').value === ${JSON.stringify(value)}`)
  }
  const format = async name => {
    await run(`Array.from(document.querySelectorAll('.body-format button')).find(b => b.textContent === '${name}').click()`)
    await wait(`q('.body-format .on').textContent === '${name}' || !!q('.body-format [role="alert"]')`)
  }

  await clickControl('[data-find-scope="editor"] .insp-tabs button:first-child', '[data-find-scope="editor"] .insp-tabs button:first-child.on')
  await tab('Body')
  const json = '{"id":12345678901234567890,"id":"second"}'
  const pretty = '{\n  "id": 12345678901234567890,\n  "id": "second"\n}'
  await replace(json)
  await format('JSON')
  assert.equal(await text(), pretty)
  await click('[aria-label="Find in editor"]')
  await wait("active.matches('.find-bar input')")
  await wc.insertText('second')
  await key('Enter')
  assert.equal(await run('active.value.slice(active.selectionStart,active.selectionEnd)'), 'second')
  await click('[aria-label="Close find"]')
  await format('Raw')
  assert.equal(await text(), json)
  await format('JSON')
  await click('[aria-label="New replay tab"]')
  await wait("!!q('.rp-tab:not(.on) .rp-name')")
  await clickControl('.rp-tab:not(.on) .rp-name', '.rp-tab.on .rp-name')
  await wait("active.matches('.rp-tab.on .rp-name')")
  assert.equal(await run('getComputedStyle(active).cursor'), 'text')
  assert.equal(await run('getComputedStyle(active).outlineStyle'), 'none')
  wc.focus()
  await key('Tab')
  await wait("active.matches('.rp-tab.on [aria-label=\"Close replay tab\"]')")
  await key('Tab', ['shift'])
  await wait("active.matches('.rp-name') && getComputedStyle(active).outlineStyle === 'solid'")
  await click('.rp-tab:not(.on) .rp-name')
  console.log('PASS replay tab pointer and keyboard focus styles')
  await tab('Body')
  await wait("q('.rp-editor textarea')?.value === '' && q('.body-format .on')?.textContent === 'Raw'")
  await click('.rp-tab.on [aria-label="Close replay tab"]')
  await tab('Body')
  await wait(`q('.rp-editor textarea')?.value === ${JSON.stringify(json)}`)

  await tab('Raw')
  await wait("q('.rp-editor textarea').value.includes('HTTP/1.1')")
  const head = 'POST / HTTP/1.1\nHost: example.test\n\n'
  await replace(head + json)
  await format('JSON')
  assert.equal(await text(), head + pretty)
  const changed = head.replace('POST', 'PUT')
  await replace(changed + pretty)
  await format('Raw')
  assert.equal(await text(), changed + json)

  await tab('Body')
  const mixed = '<p title="a > b"> x <b/> &amp; <![CDATA[<c/>]]></p>'
  const xml = '<doc>' + mixed + '<item>42</item></doc>'
  await replace(xml)
  await format('XML')
  const indented = '<doc>\n  ' + mixed + '\n  <item>42</item>\n</doc>'
  assert.equal(await text(), indented)
  await replace(indented.replace('42', '43'))
  await format('Raw')
  assert.equal(await text(), indented.replace('42', '43'))
  for (const [name, invalid] of [['XML', '<doc>'], ['JSON', '{"a":']]) {
    await replace(invalid)
    await format(name)
    assert.ok(await run("!!q('.body-format [role=alert]')"))
    assert.equal(await text(), invalid)
    assert.ok(await run(`{
      const alert = q('.body-format [role=alert]')
      const original = alert.textContent
      alert.textContent = 'Invalid input at ' + 'Moonrise'.repeat(25)
      const fits = alert.scrollWidth <= alert.clientWidth + 1 && alert.scrollHeight <= alert.clientHeight + 1 &&
        alert.getBoundingClientRect().bottom <= q('.rp-editor textarea.textarea').getBoundingClientRect().top + 1
      alert.textContent = original
      return fits
    }`), 'Long inline errors should wrap above the editor')
  }
  await click('[title="Open multipart/form-data builder"]')
  await checkField(run, '.mp-part [aria-label="Filename"]', 'upload.txt')
  await checkField(run, '.mp-part [aria-label="Content type"]', 'text/plain')
  await replace(json)
  await format('JSON')
  assert.equal(await text(), pretty)
  console.log('PASS body formats, search, header-only edits, mixed XML, invalid input and multipart text')
  const urlField = '.rp-target [aria-label="URL"]'
  const longUrl = 'https://observatory.invalid/' + 'programme'.repeat(12)
  await click(urlField)
  await run('active.select()')
  await wc.insertText(longUrl)
  await checkField(run, urlField, longUrl)
  assert.ok(await run("q('.rp-editor').clientHeight >= 100"), 'Editor should stay usable under a long URL')
  console.log('PASS long form values, multipart fields and editor height')
}
