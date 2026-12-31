import { randomBytes, randomUUID } from 'node:crypto'
import type { DomEventKind, DomMonitorEvent } from '@shared/types'
import type { CdpTransport } from './cdp'

const DEFAULT_BINDING = '__wirestoatDomMonitor'
const MAX_EVENTS = 300
const MAX_BINDING_PAYLOAD_CHARS = 8192
const MAX_EVENTS_PER_SEC = 100
const NOTIFY_THROTTLE_MS = 50

/**
 * Build an opt-in passive page script that logs:
 *  1) `window.addEventListener('message', ...)` registrations (checking whether the handler references `.origin`)
 *  2) incoming `message` events (origin + truncated data preview)
 *  3) DOM sink writes (`innerHTML`, `outerHTML`, `document.write`) that contain values from URL query/hash, `window.name`, or `document.referrer`
 *
 * Captures the randomized CDP binding into a local closure and immediately deletes it from `window`
 * so page scripts cannot easily fingerprint, disable, or flood the bridge.
 */
function buildMonitorScript(bindingName: string, token: string): string {
  const bLit = JSON.stringify(bindingName)
  const tokLit = JSON.stringify(token)
  return `(() => {
  const emitFn = typeof window[${bLit}] === 'function' ? window[${bLit}] : null;
  if (!emitFn) return;
  try { delete window[${bLit}]; } catch {}
  const activeKey = Symbol.for('wirestoat.dm.' + ${tokLit});
  if (window[activeKey]) return;
  Object.defineProperty(window, activeKey, { value: true, configurable: true, enumerable: false, writable: false });
  const send = (kind, subject, detail, flag, stack) => {
    if (!window[activeKey]) return;
    try {
      emitFn(JSON.stringify({ kind, subject, detail: String(detail ?? '').slice(0, 600), flag: flag || '', stack: String(stack ?? '').slice(0, 600) }));
    } catch {}
  };
  const cleanStack = () => {
    try {
      return (new Error().stack || '').split('\\n').slice(2, 6).join('\\n');
    } catch { return ''; }
  };
  const collectSources = () => {
    const out = [];
    try {
      const p = new URLSearchParams(location.search);
      for (const [k, v] of p.entries()) if (v && v.length >= 4) out.push(['location.search:' + k, v]);
    } catch {}
    try {
      const h = decodeURIComponent((location.hash || '').replace(/^#/, ''));
      if (h.length >= 4) out.push(['location.hash', h]);
    } catch {}
    try {
      if (window.name && window.name.length >= 4) out.push(['window.name', window.name]);
    } catch {}
    try {
      if (document.referrer && document.referrer.length >= 12) out.push(['document.referrer', document.referrer]);
    } catch {}
    return out;
  };
  const checkSink = (sinkName, val) => {
    if (!window[activeKey] || typeof val !== 'string' || val.length < 4) return;
    const sources = collectSources();
    for (const [src, needle] of sources) {
      if (val.includes(needle)) {
        send('dom-sink', sinkName, val.slice(0, 300), 'Matched ' + src, cleanStack());
        return;
      }
    }
  };

  // 1. Observe message listener registrations
  const origAdd = EventTarget.prototype.addEventListener;
  EventTarget.prototype.addEventListener = function(type, listener, options) {
    if (window[activeKey] && type === 'message' && typeof listener === 'function') {
      const src = Function.prototype.toString.call(listener);
      const hasOriginCheck = /\\.origin\\b/.test(src);
      send(
        'postMessage-listener',
        listener.name || '(anonymous message listener)',
        src.slice(0, 300),
        hasOriginCheck ? 'Checks event.origin' : 'No .origin check detected in handler',
        cleanStack()
      );
    }
    return origAdd.call(this, type, listener, options);
  };

  // 2. Observe incoming postMessage events
  origAdd.call(window, 'message', (ev) => {
    if (!window[activeKey]) return;
    let preview = '';
    try { preview = typeof ev.data === 'string' ? ev.data : JSON.stringify(ev.data); } catch { preview = String(ev.data); }
    send('postMessage-event', ev.origin || '(empty origin)', preview, ev.source === window ? 'same-window' : 'cross-window', '');
  }, true);

  // 3. Observe innerHTML / outerHTML / document.write sinks
  for (const prop of ['innerHTML', 'outerHTML']) {
    const desc = Object.getOwnPropertyDescriptor(Element.prototype, prop);
    if (desc && desc.set) {
      Object.defineProperty(Element.prototype, prop, {
        configurable: true,
        enumerable: desc.enumerable,
        get: desc.get,
        set: function(v) {
          checkSink('Element.' + prop, String(v ?? ''));
          return desc.set.call(this, v);
        }
      });
    }
  }
  const origWrite = Document.prototype.write;
  Document.prototype.write = function(...args) {
    checkSink('document.write', args.join(''));
    return origWrite.apply(this, args);
  };
})();`
}

/**
 * Per-tab opt-in DOM & postMessage passive inspector. Disabled by default so
 * target pages run completely untouched unless the user explicitly opts in.
 */
export class DomMonitor {
  enabled = false
  events: DomMonitorEvent[] = []
  private bindingName = DEFAULT_BINDING
  private scriptToken = ''
  private scriptId: string | null = null
  private bindingInstalled = false
  private notifyTimer: NodeJS.Timeout | null = null
  private toggleGen = 0
  private rateWindowStart = 0
  private rateWindowCount = 0

  constructor(
    private tabId: string,
    private onChange: () => void
  ) {}

  private scheduleNotify(): void {
    if (this.notifyTimer) return
    this.notifyTimer = setTimeout(() => {
      this.notifyTimer = null
      this.onChange()
    }, NOTIFY_THROTTLE_MS)
  }

  private flushNotify(): void {
    if (this.notifyTimer) {
      clearTimeout(this.notifyTimer)
      this.notifyTimer = null
    }
    this.onChange()
  }

  dispose(): void {
    this.toggleGen++
    this.enabled = false
    if (this.notifyTimer) {
      clearTimeout(this.notifyTimer)
      this.notifyTimer = null
    }
  }

  async setEnabled(cdp: CdpTransport, on: boolean): Promise<void> {
    if (on === this.enabled) return
    const gen = ++this.toggleGen
    this.enabled = on
    if (on) {
      const nextBinding = `__ws_dm_${randomBytes(12).toString('hex')}`
      const nextToken = randomBytes(8).toString('hex')
      await cdp.send('Runtime.enable').catch(() => {})
      await cdp.send('Page.enable').catch(() => {})
      if (this.toggleGen !== gen) return
      let bindingOk = false
      try {
        await cdp.send('Runtime.addBinding', { name: nextBinding })
        bindingOk = true
      } catch {
        bindingOk = false
      }
      if (this.toggleGen !== gen) {
        if (bindingOk) await cdp.send('Runtime.removeBinding', { name: nextBinding }).catch(() => {})
        return
      }
      if (!bindingOk) {
        this.enabled = false
        this.flushNotify()
        return
      }
      this.bindingName = nextBinding
      this.scriptToken = nextToken
      this.bindingInstalled = true
      const script = buildMonitorScript(nextBinding, nextToken)
      const added = await cdp.send<{ identifier: string }>('Page.addScriptToEvaluateOnNewDocument', { source: script }).catch(() => null)
      if (this.toggleGen !== gen) {
        if (added?.identifier) await cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: added.identifier }).catch(() => {})
        await cdp.send('Runtime.removeBinding', { name: nextBinding }).catch(() => {})
        this.bindingInstalled = false
        return
      }
      this.scriptId = added?.identifier ?? null
      await cdp.send('Runtime.evaluate', { expression: script, silent: true }).catch(() => {})
    } else {
      const prevScript = this.scriptId
      const prevBinding = this.bindingName
      const prevToken = this.scriptToken
      const hadBinding = this.bindingInstalled
      this.scriptId = null
      this.bindingInstalled = false
      if (prevScript) {
        await cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: prevScript }).catch(() => {})
      }
      if (hadBinding) {
        await cdp.send('Runtime.removeBinding', { name: prevBinding }).catch(() => {})
      }
      if (prevToken) {
        const keyLit = JSON.stringify('wirestoat.dm.' + prevToken)
        await cdp.send('Runtime.evaluate', { expression: `try { delete window[Symbol.for(${keyLit})]; } catch {}`, silent: true }).catch(() => {})
      }
    }
    if (this.toggleGen === gen) this.flushNotify()
  }

  onBinding(params: { name?: string; payload?: string }): boolean {
    if (params.name !== this.bindingName || !this.enabled || typeof params.payload !== 'string') return false
    if (params.payload.length > MAX_BINDING_PAYLOAD_CHARS) return true
    const now = Date.now()
    if (now - this.rateWindowStart >= 1000) {
      this.rateWindowStart = now
      this.rateWindowCount = 0
    }
    if (++this.rateWindowCount > MAX_EVENTS_PER_SEC) return true
    try {
      const p = JSON.parse(params.payload) as { kind?: DomEventKind; subject?: string; detail?: string; flag?: string; stack?: string }
      const kind: DomEventKind =
        p.kind === 'postMessage-listener' || p.kind === 'postMessage-event' || p.kind === 'dom-sink' ? p.kind : 'dom-sink'
      const ev: DomMonitorEvent = {
        id: randomUUID(),
        tabId: this.tabId,
        kind,
        timestamp: now,
        subject: String(p.subject ?? '').slice(0, 200),
        detail: String(p.detail ?? '').slice(0, 600),
        ...(p.flag ? { flag: String(p.flag).slice(0, 200) } : {}),
        ...(p.stack ? { stack: String(p.stack).slice(0, 600) } : {})
      }
      this.events.unshift(ev)
      if (this.events.length > MAX_EVENTS) this.events.length = MAX_EVENTS
      this.scheduleNotify()
      return true
    } catch {
      return true
    }
  }

  clear(): void {
    this.events = []
    this.flushNotify()
  }
}
