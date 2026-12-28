import { randomUUID } from 'node:crypto'
import type { DomEventKind, DomMonitorEvent } from '@shared/types'
import type { CdpTransport } from './cdp'

const BINDING = '__wirestoatDomMonitor'
const MAX_EVENTS = 300
const MAX_BINDING_PAYLOAD_CHARS = 8192
const NOTIFY_THROTTLE_MS = 50

/**
 * Opt-in passive page script that logs:
 *  1) `window.addEventListener('message', ...)` registrations (checking whether the handler references `.origin`)
 *  2) incoming `message` events (origin + truncated data preview)
 *  3) DOM sink writes (`innerHTML`, `outerHTML`, `document.write`) that contain values from URL query/hash, `window.name`, or `document.referrer`
 *
 * Strictly observational — never injects or alters application data.
 */
const MONITOR_SCRIPT = `(() => {
  if (window.__wirestoatDomMonInstalled) { window.__wirestoatDomMonActive = true; return; }
  window.__wirestoatDomMonInstalled = true;
  window.__wirestoatDomMonActive = true;
  const send = (kind, subject, detail, flag, stack) => {
    if (!window.__wirestoatDomMonActive || typeof window.${BINDING} !== 'function') return;
    try {
      window.${BINDING}(JSON.stringify({ kind, subject, detail: String(detail ?? '').slice(0, 600), flag: flag || '', stack: String(stack ?? '').slice(0, 600) }));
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
    if (!window.__wirestoatDomMonActive || typeof val !== 'string' || val.length < 4) return;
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
    if (window.__wirestoatDomMonActive && type === 'message' && typeof listener === 'function') {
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
    if (!window.__wirestoatDomMonActive) return;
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

/**
 * Per-tab opt-in DOM & postMessage passive inspector. Disabled by default so
 * target pages run completely untouched unless the user explicitly opts in.
 */
export class DomMonitor {
  enabled = false
  events: DomMonitorEvent[] = []
  private scriptId: string | null = null
  private bindingInstalled = false
  private notifyTimer: NodeJS.Timeout | null = null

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
    if (this.notifyTimer) {
      clearTimeout(this.notifyTimer)
      this.notifyTimer = null
    }
  }

  async setEnabled(cdp: CdpTransport, on: boolean): Promise<void> {
    if (on === this.enabled) return
    this.enabled = on
    if (on) {
      if (!this.bindingInstalled) {
        await cdp.send('Runtime.enable').catch(() => {})
        await cdp.send('Page.enable').catch(() => {})
        await cdp.send('Runtime.addBinding', { name: BINDING }).catch(() => {})
        this.bindingInstalled = true
      }
      const added = await cdp.send<{ identifier: string }>('Page.addScriptToEvaluateOnNewDocument', { source: MONITOR_SCRIPT }).catch(() => null)
      this.scriptId = added?.identifier ?? null
      await cdp.send('Runtime.evaluate', { expression: MONITOR_SCRIPT, silent: true }).catch(() => {})
    } else {
      if (this.scriptId) {
        await cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: this.scriptId }).catch(() => {})
        this.scriptId = null
      }
      await cdp.send('Runtime.evaluate', { expression: 'window.__wirestoatDomMonActive = false;', silent: true }).catch(() => {})
    }
    this.flushNotify()
  }

  onBinding(params: { name?: string; payload?: string }): boolean {
    if (params.name !== BINDING || !this.enabled || typeof params.payload !== 'string') return false
    if (params.payload.length > MAX_BINDING_PAYLOAD_CHARS) return true
    try {
      const p = JSON.parse(params.payload) as { kind?: DomEventKind; subject?: string; detail?: string; flag?: string; stack?: string }
      const kind: DomEventKind =
        p.kind === 'postMessage-listener' || p.kind === 'postMessage-event' || p.kind === 'dom-sink' ? p.kind : 'dom-sink'
      const ev: DomMonitorEvent = {
        id: randomUUID(),
        tabId: this.tabId,
        kind,
        timestamp: Date.now(),
        subject: String(p.subject ?? '').slice(0, 200),
        detail: String(p.detail ?? '').slice(0, 600),
        ...(p.flag ? { flag: String(p.flag).slice(0, 200) } : {}),
        ...(p.stack ? { stack: String(p.stack).slice(0, 600) } : {})
      }
      this.events = [ev, ...this.events].slice(0, MAX_EVENTS)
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
