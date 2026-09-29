import type { ReplayRequestSnapshot } from '@shared/types'
import { sendRequest, type SendOptions, type SendResult } from './httpClient'

/**
 * The seam between Replay and whatever actually puts bytes on the wire.
 * The MVP uses Node's http/https (`NodeHttpEngine`). A Go networking engine
 * (HTTP/2, raw request smuggling-safe writers, custom TLS…) can be added later
 * by implementing this interface; nothing else in the app needs to change.
 */
export interface HttpEngine {
  readonly name: string
  send(request: ReplayRequestSnapshot, options?: SendOptions): Promise<SendResult>
}

export class NodeHttpEngine implements HttpEngine {
  readonly name = 'node-http/1.1'
  send(request: ReplayRequestSnapshot, options?: SendOptions): Promise<SendResult> {
    return sendRequest(request, options)
  }
}
