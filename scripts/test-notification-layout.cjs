// Exercise the real notification channel with offline messages in test-ux's temporary profile.
const assert = require('node:assert/strict')
const { setTimeout: delay } = require('node:timers/promises')

module.exports = async function checkNotifications({ win, wc, run, wait, click, key }) {
  const path = '/Samples/' + 'Moonrise'.repeat(20) + '.json'
  const send = (tone, message) => wc.send('wirestoat:notice', { tone, message })
  const check = async (parent, previous) => {
    await wait(`!!q('${parent} > .notifications .toast.error')`)
    await delay(160)
    const issues = await run(`{
      const root = q('${parent} > .notifications')
      const bounds = root.getBoundingClientRect()
      const errors = []
      if (bounds.top < 0 || bounds.bottom > innerHeight || bounds.left < 0 || bounds.right > innerWidth) errors.push('window')
      if (q('${previous}').getBoundingClientRect().bottom > bounds.top + 1) errors.push('preceding controls')
      if (root.nextElementSibling && root.nextElementSibling.getBoundingClientRect().top < bounds.bottom - 1) errors.push('footer')
      for (const el of [root, ...root.querySelectorAll('.toast, .toast > span')]) {
        if (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1) errors.push([el.className || el.tagName, el.clientWidth, el.scrollWidth, el.clientHeight, el.scrollHeight])
      }
      const msg = root.querySelector('.error span')
      const dismiss = root.querySelector('.error button')
      if (msg.getBoundingClientRect().right > dismiss.getBoundingClientRect().left) errors.push('dismiss button')
      return errors
    }`)
    assert.deepEqual(issues, [], parent + ' notification layout')
  }

  win.setSize(1440, 960)
  await wait('innerWidth === 1440')
  send('error', 'Could not open\n' + path)
  send('error', 'Second message')
  send('success', 'Saved ' + path)
  await wait("!!q('.toast.success') && q('.toast.error strong')?.textContent.includes('1 of 2')")
  await check('.main', '.workspace')
  await click('[aria-label="Browser on the right"]')
  await wait("!!q('.workspace.dock-right:not(.browser-hidden)')")
  win.setSize(960, 600)
  await wait('innerWidth === 960')
  await check('.main', '.workspace')
  await click('.statusbar .st-project')
  await check('.settings', '.set-body')
  await key('Escape')
  await click('.tb-search')
  await check('.palette', '.pal-foot')
  await key('Escape')
  await click('.sb-item[aria-label="User Guide"]')
  await check('.guide', '.guide-foot')
  await key('Escape')
  await click('[aria-label="Dismiss error"]')
  await wait("q('.error.toast span')?.textContent === 'Second message'")
  send('error', path.repeat(30))
  await click('[aria-label="Dismiss error"]')
  await wait("q('.toast.error span').scrollHeight > q('.toast.error span').clientHeight")
  assert.ok(await run(`{
    const msg = q('.toast.error span')
    msg.scrollTop = msg.scrollHeight
    return msg.scrollTop > 0 && msg.scrollWidth <= msg.clientWidth + 1 &&
      q('.toast.error button').getBoundingClientRect().bottom <= q('.statusbar').getBoundingClientRect().top
  }`))
  await click('[aria-label="Dismiss error"]')
  await wait("!q('.toast.error')")
  console.log('PASS stacked toasts, queued errors, dialog controls, docking and long messages')
}
