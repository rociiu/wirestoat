import { describe, expect, it } from 'vitest'
import { buildInitiatorChain } from '@shared/initiator'
import { makeRequest } from './helpers'

describe('initiator chain', () => {
  it('builds dom → event → script → api → request', () => {
    const r = makeRequest({
      url: 'https://example.com/api/cart',
      method: 'POST',
      resourceType: 'Fetch',
      initiator: {
        type: 'script',
        stack: [{ functionName: 'addToCart', url: 'https://example.com/assets/cart.ts', lineNumber: 84, columnNumber: 3 }],
        dom: { eventType: 'click', selector: '#add-to-cart', tag: 'button', text: 'Add to cart', deltaMs: 4 }
      }
    })
    const chain = buildInitiatorChain(r)
    expect(chain.map((s) => s.kind)).toEqual(['dom', 'event', 'script', 'api', 'request'])
    expect(chain[0].detail).toBe('#add-to-cart')
    expect(chain[2].title).toBe('cart.ts:84')
    expect(chain[3].title).toBe('fetch("/api/cart")')
  })
  it('handles parser, redirect and missing stacks', () => {
    expect(buildInitiatorChain(makeRequest({ resourceType: 'Image', initiator: { type: 'parser', url: 'https://example.com/', lineNumber: 10 } })).map((s) => s.kind)).toEqual(['browser', 'api', 'request'])
    expect(buildInitiatorChain(makeRequest({ redirectedFrom: 'x', resourceType: 'Document', initiator: { type: 'other' } }))[0].kind).toBe('redirect')
    expect(buildInitiatorChain(makeRequest({ initiator: { type: 'script' } }))[0].detail).toMatch(/No stack/)
  })
})
