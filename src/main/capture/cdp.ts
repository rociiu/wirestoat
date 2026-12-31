import type { WebContents } from 'electron'

/**
 * Minimal Chrome DevTools Protocol transport. Capture code depends only on
 * this interface, so the Electron debugger can be swapped (or faked in tests).
 */
export interface CdpTransport {
  attach(): void
  detach(): void
  /** `sessionId` targets a child session (out-of-process iframe, worker). */
  send<T = any>(method: string, params?: object, sessionId?: string): Promise<T> // eslint-disable-line @typescript-eslint/no-explicit-any
  onEvent(cb: (method: string, params: any, sessionId?: string) => void): void // eslint-disable-line @typescript-eslint/no-explicit-any
}

export class ElectronCdp implements CdpTransport {
  private listener?: (...args: any[]) => void // eslint-disable-line @typescript-eslint/no-explicit-any
  private cb?: (method: string, params: any, sessionId?: string) => void // eslint-disable-line @typescript-eslint/no-explicit-any
  private detached?: (_event: unknown, reason: string) => void

  constructor(private wc: WebContents) {}

  attach(): void {
    if (this.wc.isDestroyed()) throw new Error('WebContents destroyed')
    const dbg = this.wc.debugger
    if (this.listener) dbg.removeListener('message', this.listener)
    if (this.detached) dbg.removeListener('detach', this.detached)
    if (!dbg.isAttached()) dbg.attach('1.3')
    this.listener = (_e: unknown, method: string, params: unknown, sessionId?: string) => this.cb?.(method, params, sessionId || undefined)
    dbg.on('message', this.listener)
    this.detached = (_event, reason) => this.cb?.('Wirestoat.detached', { reason })
    dbg.on('detach', this.detached)
  }

  detach(): void {
    if (this.wc.isDestroyed()) return
    const dbg = this.wc.debugger
    if (this.listener) {
      dbg.removeListener('message', this.listener)
      this.listener = undefined
    }
    if (this.detached) {
      dbg.removeListener('detach', this.detached)
      this.detached = undefined
    }
    try {
      if (dbg.isAttached()) dbg.detach()
    } catch {
      /* already gone */
    }
  }

  send<T>(method: string, params?: object, sessionId?: string): Promise<T> {
    if (this.wc.isDestroyed()) return Promise.reject(new Error('WebContents destroyed'))
    return this.wc.debugger.sendCommand(method, params, sessionId) as Promise<T>
  }

  onEvent(cb: (method: string, params: any, sessionId?: string) => void): void { // eslint-disable-line @typescript-eslint/no-explicit-any
    this.cb = cb
  }
}
