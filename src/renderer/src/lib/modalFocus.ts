const inertRefs = new WeakMap<HTMLElement, number>()

// Stable React ref callback. Nested sheets ref-count siblings they disable so closing
// an inner overlay never re-enables background DOM still owned by an outer modal.
export function modalFocus(dialog: HTMLElement | null) {
  if (!dialog) return
  const opener = document.activeElement
  const background: HTMLElement[] = []
  for (let node = dialog.parentElement; node && node.id !== 'root' && node !== document.body; node = node.parentElement) {
    for (const sibling of Array.from(node.parentElement?.children ?? [])) {
      if (sibling instanceof HTMLElement && sibling !== node) {
        const count = inertRefs.get(sibling) ?? 0
        // Leave elements made inert by non-modalFocus callers (e.g. BusyOverlay) untouched.
        if (!sibling.inert || count > 0) {
          inertRefs.set(sibling, count + 1)
          sibling.inert = true
          background.push(sibling)
        }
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
    background.forEach((el) => {
      const next = (inertRefs.get(el) ?? 1) - 1
      if (next <= 0) {
        inertRefs.delete(el)
        el.inert = false
      } else {
        inertRefs.set(el, next)
      }
    })
    if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true })
  }
}
