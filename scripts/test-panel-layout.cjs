// Uses the offline sample and the long finding created by the dialog checks.
const { dialog } = require('electron')
const { readFileSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const assert = require('node:assert/strict')
const { setTimeout: delay } = require('node:timers/promises')

module.exports = async function checkPanelLayout({ win, wc, run, wait, click, key, clickControl }) {
  const choose = async (label, selector = '.sb-item') => {
    const item = `Array.from(document.querySelectorAll('${selector}')).find(b => b.textContent.trim().startsWith('${label}'))`
    await wait('!!' + item)
    await run(item + '.click()')
  }
  const check = async (view, selectors) => {
    await wait(`!!q('${selectors[0]}')`)
    const issues = await run(`{
      const problems = []
      const ctx = document.createElement('canvas').getContext('2d')
      for (const selector of ${JSON.stringify(['.tool-pane', '.topbar', '.statusbar', ...selectors])}) {
        const matches = document.querySelectorAll(selector)
        if (!matches.length) problems.push(selector + ' missing')
        for (const el of matches) {
          if (!el.clientWidth || el.scrollWidth > el.clientWidth + 1) problems.push(selector + ' needs ' + el.scrollWidth + 'px, has ' + el.clientWidth + 'px')
          if (el.matches('input:placeholder-shown')) {
            const style = getComputedStyle(el)
            ctx.font = style.font
            const width = ctx.measureText(el.placeholder).width + parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)
            if (width > el.clientWidth + 1) problems.push(selector + ' placeholder clipped')
          }
          if (!['flex', 'inline-flex', 'grid'].includes(getComputedStyle(el).display)) continue
          const boxes = Array.from(el.children)
            .filter(c => c.clientWidth && getComputedStyle(c).position !== 'absolute')
            .map(c => c.getBoundingClientRect())
          boxes.forEach((a, i) => {
            for (const b of boxes.slice(i + 1)) {
              if (Math.min(a.bottom,b.bottom) > Math.max(a.top,b.top) + 1 &&
                  Math.min(a.right,b.right) > Math.max(a.left,b.left) + 1) problems.push(selector + ' overlap')
            }
          })
        }
      }
      return problems
    }`)
    assert.deepEqual(issues, [], view + ' at ' + win.getSize().join('×') + ': ' + issues.join(', '))
  }

  // Stress the labels without starting services or causing a failed save.
  const checkIndicators = async () => {
    const issues = await run(`{
      const errors = []
      const name = 'MoonriseObservatory'.repeat(5)
      const status = q('.statusbar')
      const copy = status.cloneNode(true)
      copy.querySelector('.st-project span').textContent = name
      copy.querySelector('.st-name').textContent = name
      copy.querySelector('.local-storage').innerHTML =
        '<button class="st-item warn">Save failed · Retry</button><button class="st-item">Discard</button>'
      copy.querySelector('.st-context').insertAdjacentHTML('afterend',
        '<button class="st-item warn">12345 rules active</button><button class="st-item ok"><span class="dot live"></span>Proxy :12345</button>')
      status.replaceWith(copy)
      const pill = q('.de-id-pill')
      const extra = pill.cloneNode(true)
      extra.append(name)
      pill.after(extra)
      const filter = q('.topbar .tb-select').cloneNode(true)
      filter.classList.add('active')
      filter.append(name + name)
      q('.topbar').prepend(filter)
      try {
        for (const el of [copy, ...copy.querySelectorAll('*'), extra, filter, ...document.querySelectorAll('.dash-badge, .sb-item .count')]) {
          if (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1)
            errors.push([el.className, el.clientWidth, el.scrollWidth, el.clientHeight, el.scrollHeight])
        }
        for (const group of [copy, copy.querySelector('.st-context'), copy.querySelector('.local-storage'), pill.parentElement, filter.parentElement]) {
          const boxes = Array.from(group.children, c => c.getBoundingClientRect())
          if (boxes.some((a, i) => boxes.slice(i+1).some(b => Math.min(a.right,b.right) > Math.max(a.left,b.left) + 1 &&
            Math.min(a.bottom,b.bottom) > Math.max(a.top,b.top) + 1))) errors.push(group.className + ' overlap')
        }
      } finally {
        copy.replaceWith(status)
        extra.remove()
        filter.remove()
      }
      return errors
    }`)
    assert.deepEqual(issues, [], 'Status indicators at ' + win.getSize().join('×'))
  }

  // Import extra rows in the disposable profile without contacting a server.
  const folder = process.env.WIRESTOAT_USER_DATA
  const sample = JSON.parse(readFileSync(join(folder, 'moonrise.har'), 'utf8'))
  const fixture = join(folder, 'long-rows.har')
  for (const [i, entry] of sample.log.entries.entries()) {
    entry.request.url = 'https://summer-open-day.calendar.observatory.invalid/' + 'programme'.repeat(12) + '?day=' + i
  }
  writeFileSync(fixture, JSON.stringify(sample))
  await choose('HTTP History')
  const original = dialog.showOpenDialog
  try {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [fixture] })
    await click('[title="Import HTTP Archive (.har) into this project"]')
    await wait("document.querySelectorAll('.req-row').length === 4")
  } finally {
    dialog.showOpenDialog = original
  }

  for (const [width, height, dock] of [[1440, 960, false], [1440, 960, true], [960, 600, true]]) {
    win.setSize(width, height)
    await wait(`innerWidth === ${width}`)
    if (dock) await click('[aria-label="Browser on the right"]')
    await delay(150)
    await choose('Dashboard')
    await check('Dashboard', ['.dash-hero h1', '.dash-scroll', '.sb-brand', '.project-switcher',
      '.ps-name', '.ps-meta', '.sb-item', '.sb-item .label', '.tb-browser-cluster'])
    await checkIndicators()
    if (dock) {
      await clickControl('.tab.active .tab-select')
      await check('Browser', ['.tabstrip', '.tabstrip-actions', '.toolbar', '.address', '.address input'])
      assert.ok(await run(`Array.from(document.querySelectorAll('.bl-chips .btn'))
        .every(el => el.scrollHeight <= el.clientHeight + 1)`), 'Wrapped launcher labels should fit their buttons')
    }
    await choose('Findings')
    await check('Findings', ['.nb-title', '.nb-item-title', '.nb-head', '.nb-detail', '.nb-foot'])
    await choose('HTTP History')
    await click('.net-toolbar button[title^="Search across"]')
    await check('History', ['.deep-search-bar', '.deep-search-bar input', '.net-toolbar', '.net-toolbar input',
      '.net-filters', '.chips', '.tool-pane .seg', '.req-row .c-path', '.req-row'])
    const result = await run(`{
      const rows = Array.from(document.querySelectorAll('.req-row'))
      const header = Array.from(q('.req-head').children, el => el.getBoundingClientRect())
      const errors = []
      rows.forEach((row, i) => {
        const r = row.getBoundingClientRect()
        if (i && rows[i-1].getBoundingClientRect().bottom > r.top + 1) errors.push('overlap')
        Array.from(row.children).forEach((cell, j) => {
          const c = cell.getBoundingClientRect()
          if (Math.abs(c.left - header[j].left) > 1 || Math.abs(c.width - header[j].width) > 1) errors.push('alignment')
          if (cell.scrollWidth > cell.clientWidth + 1 || cell.scrollHeight > cell.clientHeight + 1) errors.push(cell.className)
        })
      })
      return { errors, wrapped: rows.some(row => row.querySelector('.c-path').clientHeight > 30) }
    }`)
    assert.deepEqual(result.errors, [], 'History table at ' + width + 'px: ' + result.errors.join(', '))
    assert.ok(result.wrapped, 'Long request paths should occupy multiple lines')
    await clickControl('.net-toolbar .seg button:nth-child(2)', '.tool-pane .seg button:nth-child(2).on')
    await choose('WebSockets', '.tool-pane .seg button')
    await choose('WS Client', '.tool-pane .seg button')
    await check('WebSocket form', ['.ws-connect-bar', '.ws-connect-bar input'])
    await choose('Comparer')
    await wait("!!q('select.cmp-source')")
    await run(`{
      const select = q('select.cmp-source')
      select.selectedIndex = Array.from(select.options).findIndex(o => o.label.includes('programmeprogramme'))
      select.dispatchEvent(new Event('change', { bubbles: true }))
      select.focus()
    }`)
    await wait("q('.cmp-source').selectedOptions[0].textContent.includes('programmeprogramme')")
    await check('Comparison fields', ['.cmp-pick', '.cmp-source'])
    await wc.executeJavaScript('document.activeElement.showPicker()', true)
    await wait("!!q('.cmp-source:open')")
    assert.ok(await run(`{
      const option = q('.cmp-source').selectedOptions[0]
      const r = option.getBoundingClientRect()
      return r.height > 30 && r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight &&
        option.scrollWidth <= option.clientWidth + 1
    }`), 'Selected option should wrap inside the window at ' + width)
    await key('Escape')
    await wait("!q('select:open') && active.matches('.cmp-source')")
    await key('Tab')
    await wait("active.matches('.cmp-pick button[title=\"Swap A and B\"]')")
    await key('Tab')
    await wait("active.matches('select.cmp-source') && active.getAttribute('aria-label') === 'Response B'")
    await choose('Page Inspector')
    await choose('Storage', '.tool-pane .seg button')
    await check('Storage', ['.storage-head', '.tool-pane .seg'])
    if (width === 1440) {
      await choose('Sites')
      await check('Sites', ['.sites-view .table-wrap', '.view-head', '.site-triage', '.sites-view td.mono'])
    }
  }
  await click('.sb-collapse')
  await check('Collapsed sidebar', ['.sb-expand-btn', '.sidebar', '.sb-item'])
  await click('.sb-expand-btn')
  for (let i = 0; i < 4; i++) await click('[aria-label="New tab"]')
  const visible = `(() => {
    const tab = q('.tab.active').getBoundingClientRect()
    const strip = q('.tabs').getBoundingClientRect()
    return tab.width > 0 && tab.left >= strip.left - 1 && tab.right <= strip.right + 1
  })()`
  for (const key of ['Home', 'End']) {
    await run(`q('.tab.active [role=tab]').dispatchEvent(new KeyboardEvent('keydown', { key: '${key}', bubbles: true }))`)
    await wait(`!!q('.tab.active:${key === 'Home' ? 'first' : 'last'}-child') && ${visible}`)
  }
  // Exercise long labels and simultaneous badges without navigating or changing identities.
  const restore = await run(`{
    const title = q('.tab.active .title')
    const identity = q('.identity-chip span:not(.dot)')
    const original = [title.textContent, identity.textContent]
    title.textContent = 'Moonrise Observatory — Programme of talks and workshops for the summer open day'
    identity.textContent = 'Moonrise Observatory Summer Events Coordinator'
    for (const label of ['Check connection', 'OUT OF SCOPE']) {
      const el = document.createElement('button')
      el.className = 'badge scope-badge layout-fixture'
      el.textContent = label
      q('.address').append(el)
    }
    return original
  }`)
  for (const [width, height] of [[960, 600], [1440, 960]]) {
    win.setSize(width, height)
    await wait(`innerWidth === ${width}`)
    await check('Docked tabs and toolbar', ['.tabstrip', '.tab.active', '.tab.active .title', '.tabstrip-actions',
      '.toolbar', '.identity-chip', '.identity-chip span:not(.dot)', '.address', '.address input'])
    await wait(visible)
    assert.ok(await run(`Array.from(document.querySelectorAll('.tab.active .title, .identity-chip span:not(.dot)'))
      .every(el => el.scrollHeight <= el.clientHeight + 1)`), 'Tab and identity labels should wrap')
  }
  await run(`{
    q('.tab.active .title').textContent = ${JSON.stringify(restore[0])}
    q('.identity-chip span:not(.dot)').textContent = ${JSON.stringify(restore[1])}
    document.querySelectorAll('.layout-fixture').forEach(el => el.remove())
  }`)
  for (let i = 0; i < 4; i++) await click('.tab.active .close')
  console.log('PASS sidebar collapse, active tab visibility, long titles and toolbar badges')
  await click('.tb-browser-cluster .tb-toggle')
  await wait("!!q('.workspace.browser-hidden')")
  console.log('PASS workspace headings, search hints and control spacing with the browser hidden and docked')
}
