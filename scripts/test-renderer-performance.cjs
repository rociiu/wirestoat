// Run via npm run test:performance. The UX harness supplies a fresh, disposable profile.
// Report elapsed times for comparisons on the same machine. Assert work counts and behavior.
const assert = require('node:assert/strict')
const { once } = require('node:events')
const { setTimeout: delay } = require('node:timers/promises')
const { join } = require('node:path')
const { DatabaseSync } = require('node:sqlite')

module.exports = async function checkPerformance({ wc, run, wait, click, key }) {
  const count = 2500
  const db = new DatabaseSync(join(process.env.WIRESTOAT_USER_DATA, 'wirestoat.db'))
  try {
    const { id } = db.prepare('SELECT id FROM projects').get()
    const insert = db.prepare('INSERT INTO notes (id,project_id,title,body,created_at,updated_at) VALUES (?,?,?,?,?,?)')
    db.exec('BEGIN')
    for (let i = 0; i < count; i++) {
      insert.run(String(i), id, 'Entry ' + i, 'Sample paragraph. '.repeat(50) + 'line-' + i, i, i)
    }
    db.exec('COMMIT')
  } finally {
    db.close()
  }
  const loaded = once(wc, 'did-finish-load')
  wc.reload()
  await loaded
  await wait("!!q('.project-switcher')")
  const metrics = await run(`(async () => {
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve))
    await frame()
    await frame()
    const firstContentfulPaintMs = performance.getEntriesByName('first-contentful-paint')[0]?.startTime
    const start = performance.now()
    q('[aria-description="Linked investigation notes"]').click()
    await Promise.resolve()
    const rows = document.querySelectorAll('.nl-item').length
    void q('.nl-scroll').scrollHeight
    const openMs = performance.now() - start
    const edit = async () => {
      const input = q('.note-title')
      input.focus()
      const samples = []
      for (let i = 0; i < 20; i++) {
        await frame()
        const before = performance.now()
        document.execCommand('insertText', false, 'x')
        await Promise.resolve()
        void input.offsetHeight
        samples.push(performance.now() - before)
      }
      samples.sort((a, b) => a - b)
      return { medianMs: (samples[9] + samples[10]) / 2, p95Ms: samples[18] }
    }
    const editing = await edit()
    q('.nl-head input').focus()
    document.execCommand('insertText', false, 'Sample paragraph')
    await frame()
    const editingWithFilter = await edit()
    return { firstContentfulPaintMs, rows, openMs, editing, editingWithFilter }
  })()`)
  console.log('Notes (' + count + ' records, times in ms)', metrics)
  assert.ok(metrics.rows > 0 && metrics.rows < 100, 'Only the viewport and overscan should be mounted')
  assert.ok(await run("q('.nl-title').textContent.endsWith('x'.repeat(40))"))
  await click('.nl-head input')
  await run("active.select()")
  await wc.insertText('LINE-1234')
  await wait("q('.nl-title')?.textContent === 'Entry 1234'")
  await click('.nl-item')
  await click('.nl-head input')
  await key('Escape')
  await wait("q('.nl-item.on')?.innerText.includes('Entry 1234')")
  assert.ok(await run(`{
    const row = q('.nl-item.on').getBoundingClientRect(), box = q('.nl-scroll').getBoundingClientRect()
    return row.top >= box.top - 1 && row.bottom <= box.bottom + 1
  }`), 'Selected note should be visible after clearing filter')

  await click('.note-text')
  await wc.insertText('Edited')
  await wait("q('.nl-item:first-child.on .nl-title')?.textContent === 'Entry 1234' && q('.nl-scroll').scrollTop === 0")
  await run("q('.nl-scroll').scrollTop = q('.nl-scroll').scrollHeight")
  await wait("q('.nl-item:last-child .nl-title')?.textContent === 'Entry 0'")
  await click('.nl-item:last-child')
  await wait("q('.note-title').value === 'Entry 0'")
  await click('.nl-head input')
  await wc.insertText('line-0')
  await wait("q('.nl-item.on .nl-title')?.textContent === 'Entry 0'")
  await click('.note-text')
  await run('active.select()')
  await wc.insertText('Revised')
  await wait("!!q('.notes-no-match')")
  await wc.insertText(' line-0')
  await wait("q('.nl-item.on .nl-title')?.textContent === 'Entry 0'")
  console.log('PASS filter, selection, save reordering, end of list and live edits')

  await run(`{
    const original = Storage.prototype.setItem
    Storage.prototype.setItem = function(k, v) {
      if (k === 'wirestoat.layout.v2') window.layoutWrites++
      return original.call(this, k, v)
    }
  }`)
  for (const dock of ['right', 'left', 'top']) {
    const vertical = dock === 'top'
    await click('[aria-label="Browser on ' + (vertical ? '' : 'the ') + dock + '"]')
    const { x, y } = await run(`{
      window.layoutWrites = 0
      const r = q('.workspace > .resizer').getBoundingClientRect()
      return { x: Math.floor(r.left + r.width / 2), y: Math.floor(r.top + r.height / 2) }
    }`)
    const point = delta => vertical ? { x, y: y + delta } : { x: x + delta, y }
    wc.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 })
    await wait("!!q('.resizer.dragging')")
    for (let i = 1; i <= 24; i++) {
      wc.sendInputEvent({ type: 'mouseMove', ...point(4 * i), modifiers: ['leftButtonDown'] })
      await delay(8)
    }
    await wait(`Math.abs(q('.workspace > .resizer').getBoundingClientRect().${vertical ? 'top' : 'left'} - ${vertical ? y : x}) > 10`)
    assert.equal(await run('window.layoutWrites'), 0, 'Drag previews should not touch storage')
    // Deliberately release beyond the last move.
    wc.sendInputEvent({ type: 'mouseUp', ...point(100), button: 'left', clickCount: 1 })
    await wait("!q('.resizer.dragging')")
    const drag = await run(`{
      const pane = q('.browser-pane').getBoundingClientRect()
      const workspace = q('.workspace').getBoundingClientRect()
      const r = q('.workspace > .resizer').getBoundingClientRect()
      const axis = ${vertical} ? 'height' : 'width'
      return { writes: window.layoutWrites, fraction: pane[axis] / workspace[axis],
        delta: ${vertical} ? r.top + r.height / 2 - ${y} : r.left + r.width / 2 - ${x},
        saved: JSON.parse(localStorage.getItem('wirestoat.layout.v2')).browserFraction }
    }`)
    assert.equal(drag.writes, 1)
    assert.ok(Math.abs(drag.delta - 100) <= 1 && Math.abs(drag.fraction - drag.saved) < 0.001, JSON.stringify(drag))
    console.log('PASS ' + dock + ' divider, 24 moves, one write at release')
  }

  const height = await run("q('.browser-pane').offsetHeight")
  await click('.tb-toggle')
  await wait("!q('.page-area') && !!q('.tab.active')")
  await click('.tb-toggle')
  await wait("!!q('.page-area') && q('.browser-pane').offsetHeight === " + height)
  const reload = once(wc, 'did-finish-load')
  wc.reload()
  await reload
  await wait("!!q('.dock-top .page-area') && q('.browser-pane').offsetHeight === " + height)
  await click('[aria-description="Linked investigation notes"]')
  await wait("q('.note-title')?.value === 'Entry 0' && q('.note-text').value === 'Revised line-0'")
  console.log('PASS hide, show, and restore layout and edits after reload')
}
