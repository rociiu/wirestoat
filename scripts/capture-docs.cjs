// Runs only in the temporary Electron profile created by test-ux.cjs.
const { dialog } = require('electron')
const { mkdirSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const assert = require('node:assert/strict')

module.exports = async function captureDocs({ win, wc, run, wait, click, key, appearance }) {
  const docs = join(__dirname, '..', 'docs')
  const sample = join(docs, 'samples', 'moonrise.har')
  const images = new Map()
  // Keep the sample note date and evidence timestamps identical across runs.
  const now = Date.parse('2026-01-10T14:05:00Z')
  Date.now = () => now
  await run(`{ Date.now = () => ${now} }`)
  win.setContentSize(1220, 860)
  await wait('innerWidth === 1220 && innerHeight === 860')
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [sample] })

  async function shot(name) {
    await wait("!q('.toast') && q('.local-storage').textContent.includes('Stored locally')")
    await run('active.blur()')
    await run('document.fonts.ready.then(() => true)')
    await delay(450) // Let the dialog transition and native compositor finish.
    const image = await wc.capturePage()
    assert.ok(!image.isEmpty(), name)
    images.set(name, image.toPNG())
    console.log('Captured', name)
  }

  async function choose(selector, label) {
    const find = `Array.from(document.querySelectorAll('${selector}')).find(b => b.textContent.includes('${label}'))`
    await wait('!!' + find)
    await run(find + '.click()')
  }

  async function requestAction(row, label) {
    await choose('.sb-item', 'HTTP History')
    const selector = `.req-row[aria-description$="/${row}"]`
    await wait(`!!q('${selector}')`)
    await run(`q('${selector}').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }))`)
    await choose('.menu button', label)
  }

  async function saveAs(title) {
    await wait("active.matches('.save-evidence .input')")
    await run('active.select()')
    await wc.insertText(title)
    await click('.save-evidence .primary')
    await wait("!q('.save-evidence')")
  }

  await click('.st-project')
  await click('#project-name')
  await run('active.select()')
  await wc.insertText('Moonrise')
  await key('Enter')
  await wait("q('.ps-name').textContent === 'Moonrise'")
  await key('Escape')
  await choose('.sb-item', 'HTTP History')
  await click('[title="Import HTTP Archive (.har) into this project"]')
  await wait("document.querySelectorAll('.req-row').length === 2")
  await click('.net-toolbar input')
  await wc.insertText('source:import')
  await run(`q('.req-row[aria-description$="/final"]').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))`)
  await wait("q('.net-view').textContent.includes('19:30')")
  await shot('history')

  await requestAction('draft', 'Compare With')
  await click('.picker-item')
  await wait("q('.json-changes')?.textContent.includes('doors')")
  await shot('comparer')

  await requestAction('draft', 'Add to Note')
  await saveAs('Box office handoff')
  await click('.note-text')
  await wc.insertText(`Moonrise · Dome

Doors open at 19:30
Show starts at 20:00

The draft listed admission at 19:00. The final schedule moves it back 30 minutes.

Next step — confirm the time on the printed tickets.`)
  await requestAction('final', 'Add to Note')
  await click('.se-list label:last-child input')
  await click('.save-evidence .primary')
  await wait("document.querySelectorAll('.nlk-open').length === 2")
  await shot('notes')

  await requestAction('final', 'Add to Finding')
  await saveAs('Moonrise doors now open at 19:30')
  await choose('.sb-item', 'Findings')
  await wait("!!q('[aria-label=Status]')")
  await run(`{
    const status = q('[aria-label=Status]')
    status.value = 'Informational'
    status.dispatchEvent(new Event('change', { bubbles: true }))
  }`)
  await click('.nb-notes')
  await wc.insertText(`The final schedule moves admission from 19:00 to 19:30.
The Dome show still begins at 20:00.
Update the admission time on printed tickets and keep the show listing.`)
  await wait("q('.local-storage').textContent.includes('Stored locally')")
  await click('.nb-foot .primary')
  await wait("q('.dialog pre')?.textContent.includes('20:00')")
  await shot('report')
  await key('Escape')

  await choose('.sb-item', 'Dashboard')
  await wait("!!q('.dash-hero')")
  await shot('dashboard')
  await click('.st-project')
  await shot('backup')
  await key('Escape')
  await appearance()
  await click('.theme-option:has(.light)')
  await shot('appearance')
  await key('Escape')

  // Never replace the checked-in examples halfway through a failed walkthrough.
  mkdirSync(join(docs, 'screenshots'), { recursive: true })
  for (const [name, png] of images) writeFileSync(join(docs, 'screenshots', name + '.png'), png)
}
