import type { DomContext } from '@shared/types'
import type { CdpTransport } from './cdp'

/* eslint-disable @typescript-eslint/no-explicit-any */

interface Interaction {
  eventType: string
  selector: string
  tag: string
  text?: string
  at: number
  id: number
}

/** How long after a click/submit a script-initiated request is still attributed to it. */
const WINDOW_MS = 1500
const BINDING = '__wirestoatInteraction'
/** Process-wide, so ids stay unique when a tab is re-attached (e.g. after switching identity). */
let interactionSeq = 0
const WORLD = 'wirestoat-interactions'

/**
 * Runs in an isolated JS world inside the page (like a content script): it can
 * see DOM events but page scripts cannot see, call or tamper with it. Payloads
 * coming back over the binding are still treated as untrusted data.
 */
const SOURCE = `(() => {
  if (window.__wirestoatInteractionInstalled) return
  window.__wirestoatInteractionInstalled = true
  const send = (o) => { try { window.${BINDING}(JSON.stringify(o)) } catch {} }
  const cssEscape = (s) => (window.CSS && CSS.escape ? CSS.escape(s) : String(s).replace(/[^a-zA-Z0-9_-]/g, '\\\\$&'))
  function selectorOf(el) {
    if (!(el instanceof Element)) return ''
    if (el.id) return '#' + cssEscape(el.id)
    const parts = []
    let cur = el
    while (cur && cur.nodeType === 1 && parts.length < 4) {
      let part = cur.tagName.toLowerCase()
      if (cur.id) { parts.unshift('#' + cssEscape(cur.id)); break }
      const cls = [...cur.classList].slice(0, 2).map((c) => '.' + cssEscape(c)).join('')
      part += cls
      const parent = cur.parentElement
      if (parent) {
        const same = [...parent.children].filter((c) => c.tagName === cur.tagName)
        if (same.length > 1) part += ':nth-of-type(' + (same.indexOf(cur) + 1) + ')'
      }
      parts.unshift(part)
      cur = parent
    }
    return parts.join(' > ')
  }
  const handler = (type) => (e) => {
    if (!e.isTrusted) return
    if (type === 'keydown' && e.key !== 'Enter') return
    const t = e.target instanceof Element ? (e.target.closest('button, a, input, select, textarea, form, [role=button], [onclick]') || e.target) : null
    if (!t) return
    const sensitive = t.matches('input, select, textarea, [contenteditable]') || !!t.closest('[contenteditable]')
    send({ eventType: type, selector: selectorOf(t), tag: t.tagName.toLowerCase(),
      text: (t.getAttribute('aria-label') || (sensitive ? '' : t.textContent) || '').trim().slice(0, 60) })
  }
  for (const type of ['click', 'submit', 'change', 'keydown']) window.addEventListener(type, handler(type), true)
})()`

export class InteractionTracker {
  private last: Interaction | null = null

  async install(cdp: CdpTransport): Promise<void> {
    await cdp.send('Page.enable')
    await cdp.send('Runtime.enable')
    await cdp.send('Runtime.addBinding', { name: BINDING, executionContextName: WORLD })
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: SOURCE, worldName: WORLD, runImmediately: true })
  }

  onBinding(params: any): void {
    if (params?.name !== BINDING || typeof params.payload !== 'string' || params.payload.length > 2000) return
    try {
      const p = JSON.parse(params.payload)
      if (typeof p.eventType !== 'string' || typeof p.selector !== 'string') return
      // keydown is only interesting for Enter (submit-like); typing must not steal attribution.
      this.last = {
        eventType: p.eventType.slice(0, 20),
        selector: p.selector.slice(0, 200),
        tag: String(p.tag ?? '').slice(0, 20),
        text: typeof p.text === 'string' ? p.text.slice(0, 60) : undefined,
        at: Date.now(),
        id: ++interactionSeq
      }
    } catch {
      /* ignore malformed payloads */
    }
  }

  correlate(wallMs: number): DomContext | undefined {
    const i = this.last
    if (!i) return undefined
    const delta = wallMs - i.at
    if (delta < -50 || delta > WINDOW_MS) return undefined
    return { eventType: i.eventType, selector: i.selector, tag: i.tag, text: i.text, deltaMs: Math.max(0, delta), interactionId: i.id }
  }
}
