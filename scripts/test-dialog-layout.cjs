// Runs in test-ux's isolated profile after importing the offline guide sample.
const assert = require('node:assert/strict')
const { setTimeout: delay } = require('node:timers/promises')

module.exports = async function checkDialogLayout({ win, wc, run, wait, click, key }) {
  const check = async selector => {
    await wait(`!!q('${selector}')`)
    const issues = await run(`{
      const root = q('${selector}')
      const rect = root.getBoundingClientRect()
      const errors = []
      if (rect.left < 0 || rect.top < 0 || rect.right > innerWidth || rect.bottom > innerHeight) errors.push('outside window')
      for (const el of [root, ...root.querySelectorAll('*')]) {
        if (!(el instanceof HTMLElement) || el.matches('input') || !el.clientWidth) continue
        if (el.scrollWidth > el.clientWidth + 1) errors.push(el.className || el.tagName)
      }
      return errors
    }`)
    assert.deepEqual(issues, [], selector + ' layout: ' + issues.join(', '))
  }
  const resize = async (w, h) => {
    win.setSize(w, h)
    await delay(220)
  }
  const choose = async (selector, label) => {
    const item = `Array.from(document.querySelectorAll('${selector}')).find(b => b.textContent.includes('${label}'))`
    await wait('!!' + item)
    await run(item + '.click()')
  }
  const openMenu = async () => {
    await choose('.sb-item', 'HTTP History')
    await wait("!!q('.req-row[aria-description$=\"/draft\"]')")
    await run(`q('.req-row[aria-description$="/draft"]').dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true, clientX: innerWidth - 2, clientY: innerHeight - 2
    }))`)
    await wait("!!q('.menu')")
  }

  await resize(1440, 960)
  await openMenu()
  // Stress the shortcut column independently of the command text.
  await run("q('.menu .hint').textContent = 'Observatory'.repeat(12)")
  await resize(960, 600)
  await check('.menu')
  assert.ok(await run(`{
    const hint = q('.menu .hint')
    return hint.previousElementSibling.getBoundingClientRect().right <= hint.getBoundingClientRect().left
  }`), 'Wrapped hints should leave space for the command')
  await choose('.menu button', 'Compare With')
  await check('.compare-picker')
  await key('Escape')

  const title = 'MoonriseSchedule'.repeat(10)
  await openMenu()
  await choose('.menu button', 'Add to Finding')
  await wait("active.matches('.save-evidence .input')")
  await run('active.select()')
  await wc.insertText(title)
  assert.ok(await run('active.scrollHeight <= active.clientHeight + 1'), 'Long titles should wrap in the editor')
  await key('Enter')
  await wait("!q('.save-evidence')")
  await choose('.sb-item', 'Findings')
  await click('[title="View saved snapshot"]')
  await check('.evidence-preview')
  await key('Escape')
  await click('.nb-foot .primary')
  await check('.report-preview')
  assert.ok(await run("q('.report-preview pre').clientHeight > 100"))
  await key('Escape')
  await resize(1440, 960)
  await click('.nb-list-head [title^="Export all"]')
  await check('.report-preview')
  await key('Escape')
  await openMenu()
  await choose('.menu button', 'Add to Finding')
  await wait(`q('.se-list')?.textContent.includes('${title}')`)
  await check('.save-evidence')
  await key('Escape')
  await click('.tb-search')
  await wait("active.matches('.pal-input input')")
  await wc.insertText('MoonriseSchedule')
  await wait(`q('.pal-list')?.textContent.includes('${title}')`)
  await check('.palette')
  await key('Escape')
  console.log('PASS resizing a corner menu, comparison, long finding titles, evidence, reports and palette')
}
