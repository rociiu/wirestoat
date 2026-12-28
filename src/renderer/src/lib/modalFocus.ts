// Stable React ref callback. Nested sheets only restore siblings they disabled.
export function modalFocus(dialog: HTMLElement | null) {
  if (!dialog) return
  const opener = document.activeElement
  const background: HTMLElement[] = []
  for (let node = dialog.parentElement; node && node.id !== 'root' && node !== document.body; node = node.parentElement) {
    for (const sibling of node.parentElement?.children ?? []) {
      if (sibling instanceof HTMLElement && sibling !== node && !sibling.inert) {
        sibling.inert = true
        background.push(sibling)
      }
    }
  }
  const controls = () => Array.from(dialog.querySelectorAll<HTMLElement>(
    'button, input, select, textarea, a[href], [tabindex], [contenteditable=true]'
  )).filter(el => el.tabIndex >= 0 && !el.matches(':disabled') && !el.closest('[inert]') && el.getClientRects().length)
  dialog.tabIndex = -1
  const active = dialog.querySelector<HTMLElement>('.set-nav-item.on')
  active?.scrollIntoView({ block: 'nearest' })
  const initial = dialog.querySelector<HTMLElement>('[data-initial-focus]') ?? active ?? controls()[0] ?? dialog
  initial.focus()
  const trap = (event: KeyboardEvent) => {
    if (event.key !== 'Tab' || event.defaultPrevented) return
    const items = controls()
    if (event.target === dialog || event.target === (event.shiftKey ? items[0] : items.at(-1))) {
      event.preventDefault()
      const next = event.shiftKey ? items.at(-1) : items[0]
      ;(next ?? dialog).focus()
    }
  }
  dialog.addEventListener('keydown', trap)
  return () => {
    dialog.removeEventListener('keydown', trap)
    background.forEach(el => { el.inert = false })
    if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true })
  }
}
