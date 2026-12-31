import { describe, expect, it, vi } from 'vitest'
import { modalFocus } from '../src/renderer/src/lib/modalFocus'

describe('modalFocus ref-counted inert handling (M-17)', () => {
  it('keeps shared background inert until all stacked modals close and leaves external inert untouched', () => {
    class FakeElement {
      id = ''
      inert = false
      tabIndex = 0
      isConnected = true
      parentElement: FakeElement | null = null
      children: FakeElement[] = []
      focused = false
      append(...kids: FakeElement[]) {
        for (const k of kids) {
          k.parentElement = this
          this.children.push(k)
        }
      }
      querySelector() { return null }
      querySelectorAll() { return [] }
      addEventListener() {}
      removeEventListener() {}
      focus() { this.focused = true }
    }

    const origHTMLElement = (globalThis as any).HTMLElement
    const origDocument = (globalThis as any).document
    ;(globalThis as any).HTMLElement = FakeElement
    const opener = new FakeElement()
    const body = new FakeElement()
    const root = new FakeElement()
    root.id = 'root'
    const app = new FakeElement()
    const sidebar = new FakeElement()
    const externalInert = new FakeElement()
    externalInert.inert = true
    const backdrop1 = new FakeElement()
    const dialog1 = new FakeElement()
    backdrop1.append(dialog1)
    const backdrop2 = new FakeElement()
    const dialog2 = new FakeElement()
    backdrop2.append(dialog2)
    app.append(sidebar, externalInert, backdrop1, backdrop2)
    root.append(app)
    body.append(root)
    ;(globalThis as any).document = { activeElement: opener, body }

    try {
      const cleanup1 = modalFocus(dialog1 as unknown as HTMLElement)!
      expect(sidebar.inert).toBe(true)
      expect(externalInert.inert).toBe(true)
      expect(backdrop2.inert).toBe(true)

      // Stack a second modal (e.g. Palette over Settings)
      backdrop2.inert = false // visible overlay
      const cleanup2 = modalFocus(dialog2 as unknown as HTMLElement)!
      expect(sidebar.inert).toBe(true)
      expect(backdrop1.inert).toBe(true)

      // Closing the inner modal restores backdrop1, but sidebar stays inert for outer modal
      cleanup2()
      expect(backdrop1.inert).toBe(false)
      expect(sidebar.inert).toBe(true)
      expect(externalInert.inert).toBe(true)

      // Closing the outer modal restores sidebar, while externalInert remains inert
      cleanup1()
      expect(sidebar.inert).toBe(false)
      expect(externalInert.inert).toBe(true)
      expect(opener.focused).toBe(true)
    } finally {
      ;(globalThis as any).HTMLElement = origHTMLElement
      ;(globalThis as any).document = origDocument
    }
  })
})
