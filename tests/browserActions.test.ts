import { describe, expect, it } from 'vitest'
import { buildActions, FOLLOW_MS } from '@shared/browserActions'
import { makeRequest } from './helpers'

const dom = (interactionId: number, deltaMs = 5) => ({ eventType: 'click', selector: '#save', tag: 'button', text: 'Save profile', deltaMs, interactionId })

describe('buildActions', () => {
  it('groups by page load, interaction, follow-ups and background', () => {
    const t = 10_000
    const page = makeRequest({ url: 'https://shop.test/account', resourceType: 'Document', initiator: { type: 'other' }, timestamp: t, status: 200 })
    const css = makeRequest({ url: 'https://shop.test/app.css', resourceType: 'Stylesheet', initiator: { type: 'parser' }, timestamp: t + 50 })
    const me = makeRequest({ url: 'https://shop.test/api/me', resourceType: 'Fetch', timestamp: t + 300, status: 200 })
    const save = makeRequest({ url: 'https://shop.test/api/profile', method: 'PATCH', timestamp: t + 10_000, status: 403, initiator: { type: 'script', dom: dom(7) } })
    const reload = makeRequest({ url: 'https://shop.test/api/profile', timestamp: t + 10_200, status: 200, initiator: { type: 'script', dom: dom(7, 205) } })
    const followUp = makeRequest({ url: 'https://shop.test/analytics', method: 'POST', timestamp: t + 10_500, status: 204 })
    const poll = makeRequest({ url: 'https://shop.test/api/notifications', timestamp: t + 60_000, status: 200 })
    const actions = buildActions([poll, followUp, reload, save, me, css, page])

    expect(actions.map((a) => a.kind)).toEqual(['navigate', 'click', 'background'])
    expect(actions[0]).toMatchObject({ label: 'Loaded shop.test/account', requestIds: [page.id, css.id, me.id], apiCount: 1 })
    expect(actions[1]).toMatchObject({ label: 'Clicked button “Save profile”', detail: '#save', at: t + 10_000 - 5, worstStatus: 403 })
    expect(actions[1].requestIds).toEqual([save.id, reload.id, followUp.id])
    expect(actions[2].requestIds).toEqual([poll.id])
    expect(poll.timestamp - actions[1].at).toBeGreaterThan(FOLLOW_MS)
  })

  it('keeps tabs apart', () => {
    const a = makeRequest({ tabId: 'a', resourceType: 'Document', initiator: { type: 'other' }, timestamp: 1 })
    const b = makeRequest({ tabId: 'b', resourceType: 'Fetch', timestamp: 2 })
    const actions = buildActions([a, b])
    expect(actions.map((x) => [x.tabId, x.kind])).toEqual([['a', 'navigate'], ['b', 'background']])
  })
})
